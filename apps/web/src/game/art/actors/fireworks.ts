/**
 * Fireworks: deterministic seeded shows + single bursts, all on ONE GPU particle
 * pool (one draw call). Every star is spawned once with analytic motion (gravity +
 * linear drag) evaluated in the vertex shader, so a late joiner is fast-forwarded
 * exactly: shells whose time has passed are spawned "in the past" and simply appear
 * at the right age; shells that finished long ago are skipped.
 *
 * Burst types: peony (+pistil), chrysanthemum (glittering tails), multicolour, ring,
 * willow (gold drooping strands), crossette (stars that split), crackle, heart.
 * Rising shells leave sparkling trails. Every show closes with a dense grand finale.
 * The particle budget per shell is derived from how many bursts overlap it, so even
 * the finale never overflows the pool (no popping).
 */
import * as THREE from 'three';
import { seeded, type ArtHandle, type QualitySettings } from '../common';
import { TAU, clamp, lerp } from './kit';
import { ParticlePool, SHAPE_GLOW, SHAPE_SPARKLE } from './particles';

export interface FireworksShowOptions {
  /** ground point the shells are launched around */
  center: THREE.Vector3;
  /** horizontal spread of the launch sites (m) */
  radius: number;
  durationMs: number;
  /** performance.now() time the show starts (past → fast-forward, future → wait) */
  startAtMs?: number;
  /** ~0.3..1.5 — density / size of the show (default 1) */
  intensity?: number;
}

export interface FireworksHandle extends ArtHandle<THREE.Group> {
  show(seed: number, opts: FireworksShowOptions): void;
  burst(position: THREE.Vector3, color: THREE.Color | string, seed?: number): void;
  stop(): void;
  /** Each burst: its (linear) colour and a flash strength (~0.1–0.45) for ambient light pulses. */
  onFlash: ((color: THREE.Color, strength: number) => void) | null;
  /** Each burst: distance (m) from the show centre (camera distance for burst()). */
  onBurst: ((distance: number) => void) | null;
  /** Each shell launch (whistle). */
  onLaunch: (() => void) | null;
}

type BurstType = 'peony' | 'chrysanthemum' | 'multi' | 'ring' | 'willow' | 'crossette' | 'crackle' | 'heart';

interface Shell {
  /** launch time (show seconds) */
  t: number;
  flight: number;
  x: number;
  y: number;
  z: number;
  bx: number;
  by: number;
  bz: number;
  type: BurstType;
  c1: THREE.Color;
  c2: THREE.Color;
  size: number;
  seed: number;
  budget: number;
  launched: boolean;
  done: boolean;
}

/** Every particle of a burst is dead after this many seconds. */
const BURST_WINDOW: Record<BurstType, number> = {
  peony: 2.6,
  chrysanthemum: 3.0,
  multi: 2.6,
  ring: 2.4,
  willow: 4.9,
  crossette: 2.3,
  crackle: 2.1,
  heart: 2.8,
};

const STAR_COLORS = ['#ff2a3d', '#ffb02e', '#2dff6e', '#3b78ff', '#b057ff', '#fff2dc', '#ff4aa6', '#38f0ff', '#ff7a1c', '#d4ff3a'].map(
  (h) => new THREE.Color(h),
);
const HEART_COLORS = [STAR_COLORS[0], STAR_COLORS[6]];
const GOLD = new THREE.Color('#ffb03a');
const HOT = new THREE.Color('#fff0d8');
const EMBER = new THREE.Color('#ffa04a');
const SHELL_G = 6.5;
const STAR_DRAG = 1.55;

function luminance(c: THREE.Color): number {
  return 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
}

/** HDR gain that lifts a colour to a target luminance (saturated hues get more). */
function gain(c: THREE.Color, target: number): number {
  return clamp(target / Math.max(luminance(c), 0.03), 0.8, 11);
}

function pickType(r: number, finale: boolean): BurstType {
  if (finale) {
    if (r < 0.24) return 'peony';
    if (r < 0.42) return 'crackle';
    if (r < 0.58) return 'willow';
    if (r < 0.72) return 'multi';
    if (r < 0.86) return 'chrysanthemum';
    return 'crossette';
  }
  if (r < 0.2) return 'peony';
  if (r < 0.32) return 'chrysanthemum';
  if (r < 0.44) return 'multi';
  if (r < 0.56) return 'ring';
  if (r < 0.7) return 'willow';
  if (r < 0.8) return 'crossette';
  if (r < 0.92) return 'crackle';
  return 'heart';
}

const PATH_SAMPLES = 20;

export function createFireworks(q: QualitySettings): FireworksHandle {
  const object = new THREE.Group();
  object.name = 'fireworks';
  const pool = new ParticlePool(Math.max(1500, Math.round(6000 * q.particles)), 'fireworks');
  object.add(pool.points);
  const cap = pool.capacity;

  /** ghost copies per star (trail length) and shed sparks per willow star */
  const GHOSTS = q.particles >= 0.9 ? 3 : q.particles >= 0.55 ? 2 : 1;
  const SHED = q.particles >= 0.9 ? 9 : q.particles >= 0.55 ? 7 : 5;
  const pf = clamp(q.particles, 0.3, 1);

  let shells: Shell[] = [];
  let firstActive = 0;
  let startAt = 0;
  let active = false;
  let elapsedNow = 0;
  const center = new THREE.Vector3();

  // scratch
  const flashColor = new THREE.Color();
  const burstColor = new THREE.Color();
  const d = new THREE.Vector3();
  const tmpV = new THREE.Vector3();
  const u = new THREE.Vector3();
  const v = new THREE.Vector3();
  const n = new THREE.Vector3();
  const cum = new Float32Array(PATH_SAMPLES + 1);

  let onFlash: FireworksHandle['onFlash'] = null;
  let onBurst: FireworksHandle['onBurst'] = null;
  let onLaunch: FireworksHandle['onLaunch'] = null;

  // ── load tracking (safety net against ring-buffer overflow) ──
  const LOAD_N = 128;
  const loadEnd = new Float64Array(LOAD_N).fill(-1e9);
  const loadCount = new Float32Array(LOAD_N);
  let loadIdx = 0;
  let spawned = 0;
  function aliveLoad(now: number): number {
    let s = 0;
    for (let i = 0; i < LOAD_N; i++) if (loadEnd[i] > now) s += loadCount[i];
    return s;
  }
  function recordLoad(end: number, count: number): void {
    loadEnd[loadIdx] = end;
    loadCount[loadIdx] = count;
    loadIdx = (loadIdx + 1) % LOAD_N;
  }

  // ── star emission (t0 in pool time) ──
  const style = { drag: 0, gravity: 0, twinkle: 0, flash: 0, sizeEnd: 0.45, fadeOut: 0.55, shape: SHAPE_GLOW };
  function setStyle(drag: number, gravity: number, twinkle: number, flash: number, sizeEnd: number, fadeOut: number, shape: number): void {
    style.drag = drag;
    style.gravity = gravity;
    style.twinkle = twinkle;
    style.flash = flash;
    style.sizeEnd = sizeEnd;
    style.fadeOut = fadeOut;
    style.shape = shape;
  }

  function star(
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    vz: number,
    t0: number,
    life: number,
    c: THREE.Color,
    bright: number,
    size: number,
  ): void {
    if (life <= 0.01) return;
    const p = pool.begin();
    p.x = x;
    p.y = y;
    p.z = z;
    p.vx = vx;
    p.vy = vy;
    p.vz = vz;
    p.t0 = t0;
    p.life = life;
    p.drag = style.drag;
    p.gravity = style.gravity;
    p.r = c.r * bright;
    p.g = c.g * bright;
    p.b = c.b * bright;
    p.size = size;
    p.sizeEnd = style.sizeEnd;
    p.twinkle = style.twinkle;
    p.flash = style.flash;
    p.fadeIn = 0.01;
    p.fadeOut = style.fadeOut;
    p.shape = style.shape;
    pool.commit();
    spawned++;
  }

  /** A star plus `ghosts` delayed copies on the same path — reads as a tapering trail. */
  function trail(
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    vz: number,
    t0: number,
    life: number,
    c: THREE.Color,
    bright: number,
    size: number,
    ghosts: number,
    gap: number,
    ghostShape = SHAPE_GLOW,
  ): void {
    star(x, y, z, vx, vy, vz, t0, life, c, bright, size);
    const f = style.flash;
    const sh = style.shape;
    style.flash = 0;
    style.shape = ghostShape;
    for (let g = 1; g <= ghosts; g++) {
      const k = g / (ghosts + 1);
      star(x, y, z, vx, vy, vz, t0 + g * gap, life - g * gap, c, bright * (0.62 - 0.42 * k), size * (0.86 - 0.4 * k));
    }
    style.flash = f;
    style.shape = sh;
  }

  /** Unit vector on a jittered Fibonacci sphere. */
  function sphereDir(i: number, count: number, rnd: () => number, out: THREE.Vector3): THREE.Vector3 {
    const yy = 1 - (2 * (i + 0.5)) / count;
    const r = Math.sqrt(Math.max(0, 1 - yy * yy));
    const a = i * 2.39996323 + rnd() * 0.25;
    out.set(Math.cos(a) * r + (rnd() - 0.5) * 0.08, yy + (rnd() - 0.5) * 0.08, Math.sin(a) * r + (rnd() - 0.5) * 0.08);
    return out.normalize();
  }

  /** Horizontal unit vector from a point toward the last rendered camera (fallback +Z). */
  function towardCamera(x: number, z: number, out: THREE.Vector3): THREE.Vector3 {
    if (pool.hasCamera) out.set(pool.cameraPosition.x - x, 0, pool.cameraPosition.z - z);
    else out.set(0, 0, 1);
    if (out.lengthSq() < 1e-6) out.set(0, 0, 1);
    return out.normalize();
  }

  function spawnBurst(
    type: BurstType,
    x: number,
    y: number,
    z: number,
    t0: number,
    c1: THREE.Color,
    c2: THREE.Color,
    size: number,
    seed: number,
    budgetIn: number,
  ): void {
    const rnd = seeded(seed);
    const before = spawned;
    const budget = Math.min(budgetIn, Math.max(70, cap * 0.94 - aliveLoad(elapsedNow)));
    const W = BURST_WINDOW[type];
    const k = STAR_DRAG;
    const v0 = 8.4 * size * k * (0.92 + 0.16 * rnd()); // asymptotic radius ≈ 8.4 m × size

    // bright core flash
    setStyle(0, 0, 0, 0, 1.7, 0.25, SHAPE_GLOW);
    star(x, y, z, 0, 0, 0, t0, 0.3, c1, gain(c1, 0.9), 6.5 * size);
    setStyle(0, 0, 0, 0, 0.6, 0.3, SHAPE_GLOW);
    star(x, y, z, 0, 0, 0, t0, 0.14, HOT, 6, 2.2 * size);

    switch (type) {
      case 'peony':
      case 'chrysanthemum':
      case 'multi': {
        const chrys = type === 'chrysanthemum';
        const ghosts = chrys ? GHOSTS + 1 : GHOSTS;
        const gap = chrys ? 0.055 : 0.035;
        const pistil = type !== 'multi' && rnd() < 0.45;
        const N = clamp(Math.floor((budget * (pistil ? 0.78 : 0.95)) / (1 + ghosts)), 16, Math.round((chrys ? 100 : 120) * size));
        const b1 = gain(c1, 2.4);
        setStyle(k, 2.6, chrys ? 0.4 : 0.12, 1.6, 0.4, 0.55, SHAPE_GLOW);
        for (let i = 0; i < N; i++) {
          sphereDir(i, N, rnd, d);
          const sp = v0 * (0.9 + 0.1 * rnd());
          const c = type === 'multi' ? STAR_COLORS[Math.floor(rnd() * STAR_COLORS.length)] : c1;
          const b = type === 'multi' ? gain(c, 2.4) : b1;
          trail(x, y, z, d.x * sp, d.y * sp, d.z * sp, t0, W * (0.8 + 0.2 * rnd()), c, b, 0.42 * size, ghosts, gap, chrys ? SHAPE_SPARKLE : SHAPE_GLOW);
        }
        if (pistil) {
          const M = clamp(Math.floor(budget * 0.2), 10, Math.round(N * 0.4));
          const b2 = gain(c2, 2.2);
          setStyle(k, 2.2, 0.3, 1.2, 0.5, 0.5, SHAPE_GLOW);
          for (let i = 0; i < M; i++) {
            sphereDir(i, M, rnd, d);
            const sp = v0 * 0.42;
            star(x, y, z, d.x * sp, d.y * sp, d.z * sp, t0, W * 0.62 * (0.85 + 0.15 * rnd()), c2, b2, 0.36 * size);
          }
        }
        break;
      }
      case 'ring': {
        towardCamera(x, z, n);
        n.y += (rnd() - 0.5) * 0.9;
        n.x += (rnd() - 0.5) * 0.5;
        n.normalize();
        u.set(0, 1, 0).cross(n);
        if (u.lengthSq() < 1e-6) u.set(1, 0, 0);
        u.normalize();
        v.crossVectors(n, u).normalize();
        const R = clamp(Math.floor((budget * 0.82) / (1 + GHOSTS)), 24, Math.round(64 * size));
        const a0 = rnd() * TAU;
        const sp = v0 * 0.95;
        const b1 = gain(c1, 2.6);
        setStyle(k, 1.6, 0.1, 1.6, 0.45, 0.55, SHAPE_GLOW);
        for (let i = 0; i < R; i++) {
          const a = a0 + (i / R) * TAU;
          d.copy(u).multiplyScalar(Math.cos(a)).addScaledVector(v, Math.sin(a));
          trail(x, y, z, d.x * sp, d.y * sp, d.z * sp, t0, W * (0.85 + 0.15 * rnd()), c1, b1, 0.46 * size, GHOSTS, 0.03);
        }
        const M = clamp(Math.floor(budget * 0.12), 8, 30);
        const b2 = gain(c2, 2.2);
        setStyle(k, 1.4, 0.6, 1, 0.6, 0.5, SHAPE_SPARKLE);
        for (let i = 0; i < M; i++) {
          sphereDir(i, M, rnd, d);
          const s2 = v0 * 0.22;
          star(x, y, z, d.x * s2, d.y * s2, d.z * s2, t0, W * 0.55, c2, b2, 0.32 * size);
        }
        break;
      }
      case 'willow': {
        const kw = 2.2;
        const gw = 3.4;
        const vt = -gw / kw;
        const Wn = clamp(Math.floor(budget / (1 + SHED)), 12, Math.round(56 * size));
        const vw = 7.6 * size * kw * (0.92 + 0.12 * rnd());
        const bHead = gain(GOLD, 2.0);
        const bShed = gain(GOLD, 1.15);
        for (let i = 0; i < Wn; i++) {
          sphereDir(i, Wn, rnd, d);
          const sp = vw * (0.88 + 0.16 * rnd());
          const vx = d.x * sp;
          const vy = d.y * sp + 1.2;
          const vz = d.z * sp;
          const life = W * (0.8 + 0.18 * rnd());
          setStyle(kw, gw, 0.3, 1.3, 0.55, 0.7, SHAPE_GLOW);
          star(x, y, z, vx, vy, vz, t0, life, GOLD, bHead, 0.38 * size);
          // shed sparks at equal arc length along the analytic path → hanging strands
          const Ts = Math.min(life * 0.6, 2.8);
          let px = 0;
          let py = 0;
          let pz = 0;
          cum[0] = 0;
          for (let j = 1; j <= PATH_SAMPLES; j++) {
            const t = (Ts * j) / PATH_SAMPLES;
            const e = (1 - Math.exp(-kw * t)) / kw;
            const qx = vx * e;
            const qy = vt * t + (vy - vt) * e;
            const qz = vz * e;
            cum[j] = cum[j - 1] + Math.hypot(qx - px, qy - py, qz - pz);
            px = qx;
            py = qy;
            pz = qz;
          }
          const S = cum[PATH_SAMPLES];
          setStyle(2.6, 0.45, 0.55, 0, 0.55, 0.2, SHAPE_GLOW);
          let seg = 1;
          for (let j = 1; j <= SHED; j++) {
            const target = (S * (j - 0.5 + (rnd() - 0.5) * 0.6)) / SHED;
            while (seg < PATH_SAMPLES && cum[seg] < target) seg++;
            const c0 = cum[seg - 1];
            const span = Math.max(1e-5, cum[seg] - c0);
            const t = (Ts * (seg - 1 + clamp((target - c0) / span, 0, 1))) / PATH_SAMPLES;
            const e = (1 - Math.exp(-kw * t)) / kw;
            star(
              x + vx * e,
              y + vt * t + (vy - vt) * e,
              z + vz * e,
              (rnd() - 0.5) * 0.15,
              -0.1,
              (rnd() - 0.5) * 0.15,
              t0 + t,
              1.05 + 0.55 * rnd(),
              GOLD,
              bShed * (0.8 + 0.3 * rnd()),
              0.3 * size,
            );
          }
        }
        break;
      }
      case 'crossette': {
        const P = clamp(Math.floor(budget / (5 * (1 + GHOSTS) + 1)), 5, 12);
        const g = 2.2;
        const vtY = -g / k;
        const split = 0.62 + 0.12 * rnd();
        const b1 = gain(c1, 2.6);
        const b2 = gain(c2, 2.4);
        for (let i = 0; i < P; i++) {
          sphereDir(i, P, rnd, d);
          const sp = v0 * 0.8;
          const vx = d.x * sp;
          const vy = d.y * sp;
          const vz = d.z * sp;
          setStyle(k, g, 0.15, 1.6, 0.8, 0.85, SHAPE_GLOW);
          trail(x, y, z, vx, vy, vz, t0, split + 0.04, c1, b1, 0.5 * size, GHOSTS, 0.03);
          // analytic position & velocity at the split (same model as the shader)
          const e = Math.exp(-k * split);
          const px = x + (vx * (1 - e)) / k;
          const py = y + vtY * split + ((vy - vtY) * (1 - e)) / k;
          const pz = z + (vz * (1 - e)) / k;
          const cvx = vx * e;
          const cvy = vtY + (vy - vtY) * e;
          const cvz = vz * e;
          setStyle(0, 0, 0, 0, 1.3, 0.3, SHAPE_GLOW);
          star(px, py, pz, 0, 0, 0, t0 + split, 0.13, HOT, 3.5, 0.8 * size);
          u.set(vx, vy, vz).normalize();
          v.set(0, 1, 0).cross(u);
          if (v.lengthSq() < 1e-6) v.set(1, 0, 0);
          v.normalize();
          n.crossVectors(u, v).normalize();
          const ss = sp * 0.55;
          setStyle(k, 2.4, 0.3, 1.4, 0.4, 0.5, SHAPE_GLOW);
          for (let j = 0; j < 4; j++) {
            const a = (j / 4) * TAU + rnd() * 0.3;
            tmpV.copy(v).multiplyScalar(Math.cos(a) * ss).addScaledVector(n, Math.sin(a) * ss);
            trail(px, py, pz, cvx + tmpV.x, cvy + tmpV.y, cvz + tmpV.z, t0 + split, (W - split) * (0.82 + 0.16 * rnd()), c2, b2, 0.38 * size, GHOSTS, 0.03);
          }
        }
        break;
      }
      case 'crackle': {
        const S = clamp(Math.floor((budget * 0.5) / (1 + GHOSTS)), 12, Math.round(60 * size));
        const bg = gain(GOLD, 2.0);
        setStyle(k, 2.4, 0.2, 1.4, 0.5, 0.6, SHAPE_GLOW);
        for (let i = 0; i < S; i++) {
          sphereDir(i, S, rnd, d);
          const sp = v0 * (0.85 + 0.15 * rnd());
          trail(x, y, z, d.x * sp, d.y * sp, d.z * sp, t0, 0.95 + 0.3 * rnd(), GOLD, bg, 0.34 * size, GHOSTS, 0.035);
        }
        // crackling micro-flashes where the stars burn out
        const C = clamp(Math.floor(budget * 0.45), 24, Math.round(110 * size));
        const Rr = (v0 / k) * 0.9;
        setStyle(0, 0.8, 0, 2.2, 0.7, 0.3, SHAPE_SPARKLE);
        for (let i = 0; i < C; i++) {
          sphereDir(i, C, rnd, d);
          const rr = Rr * (0.55 + 0.5 * rnd());
          const tt = 0.8 + rnd() * 0.95;
          star(x + d.x * rr, y + d.y * rr - 0.9 * tt, z + d.z * rr, 0, 0, 0, t0 + tt, 0.07 + 0.09 * rnd(), HOT, 5.5, 0.5 * size);
        }
        break;
      }
      case 'heart':
      default: {
        towardCamera(x, z, n);
        u.set(0, 1, 0).cross(n).normalize(); // screen-right
        const c = HEART_COLORS[rnd() < 0.5 ? 0 : 1];
        const H = clamp(Math.floor((budget * 0.95) / (1 + GHOSTS)), 30, Math.round(84 * size));
        const hs = v0 * 0.85;
        const b = gain(c, 2.6);
        setStyle(k, 0.9, 0.1, 1.6, 0.45, 0.6, SHAPE_GLOW);
        for (let i = 0; i < H; i++) {
          const a = (i / H) * TAU;
          const hx = (16 * Math.pow(Math.sin(a), 3)) / 17;
          const hy = (13 * Math.cos(a) - 5 * Math.cos(2 * a) - 2 * Math.cos(3 * a) - Math.cos(4 * a)) / 17 + 0.16;
          trail(x, y, z, u.x * hx * hs, hy * hs, u.z * hx * hs, t0, W * (0.86 + 0.14 * rnd()), c, b, 0.46 * size, GHOSTS, 0.03);
        }
        break;
      }
    }
    recordLoad(t0 + W, spawned - before);
  }

  function launch(s: Shell, t0: number): void {
    const before = spawned;
    const T = s.flight;
    const vx = (s.bx - s.x) / T;
    const vz = (s.bz - s.z) / T;
    const vy = (s.by - s.y + 0.5 * SHELL_G * T * T) / T;
    // comet head (exact ballistic path, arrives at the burst point at T)
    setStyle(0, SHELL_G, 0.25, 0, 0.75, 0.9, SHAPE_GLOW);
    star(s.x, s.y, s.z, vx, vy, vz, t0, T, HOT, 4.5, 0.34);
    // sparkling trail, pre-scheduled along the path
    const rnd = seeded(s.seed ^ 0x5bd1e995);
    const count = clamp(Math.round(24 * pf * (T / 1.8)), 6, 30);
    const be = gain(EMBER, 1.8);
    setStyle(1.6, 2.4, 0.7, 0.8, 0.3, 0.4, SHAPE_SPARKLE);
    for (let i = 0; i < count; i++) {
      const ts = (T * 0.96 * (i + rnd() * 0.5)) / count;
      star(
        s.x + vx * ts,
        s.y + vy * ts - 0.5 * SHELL_G * ts * ts,
        s.z + vz * ts,
        (rnd() - 0.5) * 0.9,
        (rnd() - 0.5) * 0.6 - 0.4,
        (rnd() - 0.5) * 0.9,
        t0 + ts,
        0.35 + rnd() * 0.4,
        EMBER,
        be * (0.7 + 0.5 * rnd()),
        0.15 + rnd() * 0.1,
      );
    }
    recordLoad(t0 + T + 0.8, spawned - before);
  }

  // ── public API ──
  function show(seed: number, opts: FireworksShowOptions): void {
    const rnd = seeded((seed >>> 0) ^ 0x9e3779b9);
    const D = Math.max(2.5, opts.durationMs / 1000);
    const I = clamp(opts.intensity ?? 1, 0.3, 1.5);
    const radius = Math.max(4, opts.radius);
    const hs = clamp(radius / 20, 0.7, 1.4);
    center.copy(opts.center);
    startAt = opts.startAtMs ?? performance.now();
    const list: Shell[] = [];
    const windowEnd = D - 2.2;
    const finaleStart = Math.max(0.4, windowEnd * 0.65);
    let idx = 0;
    const add = (time: number, finale: boolean, big: boolean): void => {
      const ci = Math.floor(rnd() * STAR_COLORS.length);
      let c2i = Math.floor(rnd() * STAR_COLORS.length);
      if (c2i === ci) c2i = (c2i + 3) % STAR_COLORS.length;
      const type = pickType(rnd(), finale);
      const x = center.x + (rnd() * 2 - 1) * radius * 0.7;
      const z = center.z + (rnd() * 2 - 1) * radius * 0.3;
      const h = (13 + 13 * rnd()) * hs * (big ? 1.12 : 1);
      list.push({
        t: time,
        flight: 1.5 + rnd() * 0.6,
        x,
        y: center.y,
        z,
        bx: x + (rnd() - 0.5) * 3,
        by: center.y + h,
        bz: z + (rnd() - 0.5) * 2,
        type,
        c1: STAR_COLORS[ci],
        c2: STAR_COLORS[c2i],
        size: (finale ? 1.1 : 0.85 + 0.3 * rnd()) * hs * (big ? 1.25 : 1) * (0.85 + 0.15 * I),
        seed: (seed * 7919 + idx * 104729) >>> 0,
        budget: 0,
        launched: false,
        done: false,
      });
      idx++;
    };
    let t = 0.2;
    while (t < windowEnd) {
      const finale = t >= finaleStart;
      add(t, finale, false);
      if (!finale && rnd() < 0.25 * I) add(t + 0.05 + rnd() * 0.15, false, false); // small salvo
      t += finale ? (0.09 + rnd() * 0.13) / I : (0.5 + rnd() * 0.5) / I;
    }
    // grand finale salvo
    const last = Math.max(0.2, windowEnd);
    for (let k = 0; k < 4; k++) add(last + k * 0.06, true, true);
    list.sort((a, b) => a.t - b.t);
    // particle budget per shell: the pool is shared by every burst alive at once
    for (let i = 0; i < list.length; i++) {
      const a = list[i].t + list[i].flight;
      const b = a + BURST_WINDOW[list[i].type];
      let overlap = 0;
      for (let j = 0; j < list.length; j++) {
        const aj = list[j].t + list[j].flight;
        if (aj < b && aj + BURST_WINDOW[list[j].type] > a) overlap++;
      }
      list[i].budget = clamp((cap * 1.4) / Math.max(1, overlap), 70, 1400);
    }
    shells = list;
    firstActive = 0;
    active = true;
  }

  function burst(position: THREE.Vector3, color: THREE.Color | string, seed = Math.floor(Math.random() * 1e9)): void {
    burstColor.set(color);
    const rnd = seeded(seed);
    const c2 = STAR_COLORS[Math.floor(rnd() * STAR_COLORS.length)];
    const r = rnd();
    const type: BurstType = r < 0.55 ? 'peony' : r < 0.8 ? 'chrysanthemum' : 'ring';
    spawnBurst(type, position.x, position.y, position.z, elapsedNow, burstColor, c2, 0.9, seed, 600);
    if (onFlash) onFlash(flashColor.copy(burstColor), 0.3);
    if (onBurst) onBurst(pool.hasCamera ? pool.cameraPosition.distanceTo(position) : position.length());
  }

  function stop(): void {
    active = false;
    shells = [];
    firstActive = 0;
    pool.stop();
  }

  function runSchedule(elapsed: number): void {
    const showT = (performance.now() - startAt) / 1000;
    if (showT < 0) return; // not started yet
    let pending = false;
    for (let i = firstActive; i < shells.length; i++) {
      const s = shells[i];
      if (s.t > showT) {
        pending = true;
        break; // sorted by launch time
      }
      if (s.done) continue;
      const burstT = s.t + s.flight;
      if (!s.launched) {
        s.launched = true;
        if (showT > burstT + BURST_WINDOW[s.type]) {
          s.done = true; // finished long ago (late join): skip
          continue;
        }
        if (showT < burstT) {
          launch(s, elapsed - (showT - s.t));
          if (showT - s.t < 0.25 && onLaunch) onLaunch();
        }
      }
      if (showT >= burstT) {
        s.done = true;
        const late = showT - burstT;
        spawnBurst(s.type, s.bx, s.by, s.bz, elapsed - late, s.c1, s.c2, s.size, s.seed, s.budget);
        if (late < 0.3) {
          if (onFlash) onFlash(flashColor.copy(s.c1), lerp(0.14, 0.42, clamp((s.size - 0.6) / 0.9, 0, 1)));
          if (onBurst) onBurst(Math.hypot(s.bx - center.x, s.by - center.y, s.bz - center.z));
        }
      } else pending = true;
    }
    while (firstActive < shells.length && shells[firstActive].done) firstActive++;
    if (!pending && firstActive >= shells.length) {
      active = false;
      shells = [];
      firstActive = 0;
    }
  }

  return {
    object,
    show,
    burst,
    stop,
    update(_dt: number, elapsed: number) {
      elapsedNow = elapsed;
      if (active) runSchedule(elapsed);
      pool.update(elapsed);
    },
    get onFlash() {
      return onFlash;
    },
    set onFlash(fn) {
      onFlash = fn;
    },
    get onBurst() {
      return onBurst;
    },
    set onBurst(fn) {
      onBurst = fn;
    },
    get onLaunch() {
      return onLaunch;
    },
    set onLaunch(fn) {
      onLaunch = fn;
    },
    dispose() {
      active = false;
      shells = [];
      object.remove(pool.points);
      pool.dispose();
    },
  };
}
