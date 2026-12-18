/**
 * Member log cabin. Walls exactly 6.0 (X) × 5.0 (Z) centred at the origin, door
 * on the +Z face. Stone foundation, notched log walls with recessed windows and
 * door, pitched roof with a thick rounded snow layer, overhang and icicles, stone
 * chimney with rising smoke, wreath, porch step + lantern, snow piles,
 * twinkling roof-edge string lights and warm window light pools.
 *
 * Draw calls: 1 merged uber mesh + bulbs + light pools + smoke (+ 2 for the name sign when owned).
 */
import * as THREE from 'three';
import { type ArtHandle, type QualitySettings, PALETTE } from '../common';
import { createPoolMaterial, createUberMaterial } from './materials';
import { createBulbMaterial, createBulbPoints, createEmitter } from './particles';
import { FESTIVE_BULBS, SNOW, SNOW_SHADE, addWreath, det, stringLightParts } from './props';
import {
  FONT_FAMILY,
  GeoBuilder,
  PoolBatch,
  type Rng,
  type Surf,
  TAU,
  canvasTexture,
  disposeOwned,
  fitText,
  makeCanvas,
  moundGeometry,
  paint,
  pick,
  pillowGeometry,
  plank,
  rngFrom,
  setEnvTime,
  smoothstep,
  stamp,
  tm,
  whenFontReady,
} from './util';

export interface CabinHandle extends ArtHandle<THREE.Group> {
  setLit(lit: boolean): void;
  setOwnerName(name: string | null): void;
}

// footprint & structure (metres)
const HW = 3.0;
const HD = 2.5;
/** outer faces of the log walls (foundation stones are flush with HW/HD) */
const FACE_X = 2.95;
const FACE_Z = 2.45;
const LOG_R = 0.16;
const FOUND_H = 0.42;
const PITCH = 0.28;
const STUB = 0.12;
const EAVE_Y = 2.97;
const SLOPE = THREE.MathUtils.degToRad(42);
const TAN = Math.tan(SLOPE);
const COS = Math.cos(SLOPE);
const SIN = Math.sin(SLOPE);
const RIDGE_UNDER = EAVE_Y + FACE_Z * TAN;
const OVERHANG = 0.6;
const ROOF_L = (FACE_Z + OVERHANG) / COS;
const ROOF_HALF_X = 3.55;
const BOARD_T = 0.14;
const SNOW_T = 0.36;

const WOOD_TINTS = ['#9a6235', '#6f4629', '#8a4b32', '#7d6553', '#a5703f'];
const DOOR_PAINTS = ['#7d1f24', '#1f4d36', '#1f2f55', '#6b3f25'];
const SHUTTER_PAINTS = ['#2f5d3a', '#8c2a2e', '#2b4a6f', '#5b3a26'];

/** Height of the roof snow surface at horizontal distance |z| from the ridge. */
const roofSnowY = (z: number): number => RIDGE_UNDER - Math.abs(z) * TAN + (BOARD_T + SNOW_T) / COS;

type Interval = [number, number];

function subtract(lo: number, hi: number, holes: Interval[]): Interval[] {
  let out: Interval[] = [[lo, hi]];
  for (const [a, b] of holes) {
    const next: Interval[] = [];
    for (const [s, e] of out) {
      if (b <= s || a >= e) {
        next.push([s, e]);
        continue;
      }
      if (a > s) next.push([s, a]);
      if (b < e) next.push([b, e]);
    }
    out = next;
  }
  return out.filter(([s, e]) => e - s > 0.12);
}

interface Opening {
  /** along-wall interval that is cut out of the logs */
  a: number;
  b: number;
  /** logs whose centre height lies in [cut0, cut1] are cut */
  cut0: number;
  cut1: number;
}

const _m4 = new THREE.Matrix4();

class CabinBuilder {
  readonly b = new GeoBuilder();
  readonly pools = new PoolBatch();
  constructor(
    readonly rnd: Rng,
    readonly q: QualitySettings,
    readonly wood: THREE.Color,
  ) {}

  woodSurf(k = 1, grain = 1): Surf {
    return { color: this.wood.clone().multiplyScalar(k), rough: 0.82, grain };
  }

  /** Horizontal log from a to b along `axis` at height y, offset `c` on the other axis. */
  log(axis: 'x' | 'z', a: number, b: number, y: number, c: number): void {
    const len = b - a;
    const mid = (a + b) / 2;
    const radial = det(this.q, 9, 6);
    const r = LOG_R * (0.95 + this.rnd() * 0.08);
    const side = new THREE.CylinderGeometry(r, r, len, radial, 1, true);
    const uv = side.attributes.uv as THREE.BufferAttribute;
    const off = this.rnd() * 4;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, (uv.getY(i) * len) / 1.2 + off, uv.getX(i) * 1.6);
    stamp(side, this.woodSurf(0.82 + this.rnd() * 0.3));
    side.applyMatrix4(axis === 'x' ? tm(mid, y, c, 0, 0, Math.PI / 2) : tm(c, y, mid, Math.PI / 2, 0, 0));
    // darker undersides read as the shadowed chinking between courses
    paint(side, (_p, n, col) => col.multiplyScalar(0.6 + 0.4 * smoothstep(-0.95, 0.55, n.y)));
    this.b.addStamped(side, null, false);
    const endCol = new THREE.Color('#c99b66').lerp(this.wood, 0.3);
    for (const [pos, dir] of [
      [a, -1],
      [b, 1],
    ] as [number, number][]) {
      const cap = stamp(new THREE.CircleGeometry(r * 0.97, radial), { color: endCol, rough: 0.85 });
      paint(cap, (p, _n, col) => {
        const d = Math.hypot(p.x, p.y) / r;
        col.multiplyScalar((0.7 + 0.3 * (1 - d)) * (d > 0.85 ? 0.55 : 1) * (0.88 + 0.12 * Math.sin(d * 24)));
      });
      const rot = axis === 'x' ? tm(pos, y, c, 0, (dir * Math.PI) / 2, 0) : tm(c, y, pos, 0, dir > 0 ? 0 : Math.PI, 0);
      this.b.addStamped(cap, rot, false);
    }
  }

  /** Rough stone: corners jittered consistently so faces stay closed. */
  stone(w: number, h: number, d: number, x: number, y: number, z: number, ry = 0): void {
    const g = new THREE.BoxGeometry(w, h, d);
    const p = g.attributes.position as THREE.BufferAttribute;
    const jit: number[] = [];
    for (let i = 0; i < 24; i++) jit.push(this.rnd() - 0.5);
    for (let i = 0; i < p.count; i++) {
      const k = ((p.getX(i) > 0 ? 4 : 0) + (p.getY(i) > 0 ? 2 : 0) + (p.getZ(i) > 0 ? 1 : 0)) * 3;
      p.setXYZ(i, p.getX(i) * (1 + jit[k] * 0.14), p.getY(i) * (1 + jit[k + 1] * 0.2), p.getZ(i) * (1 + jit[k + 2] * 0.14));
    }
    g.computeVertexNormals();
    const base = new THREE.Color(PALETTE.stone)
      .lerp(new THREE.Color('#8a7f72'), this.rnd() * 0.6)
      .multiplyScalar(0.68 + this.rnd() * 0.4);
    this.b.add(g, { color: base, rough: 0.9 }, tm(x, y, z, 0, ry, 0));
  }

  at(frame: THREE.Matrix4, g: THREE.BufferGeometry, s: Surf, m: THREE.Matrix4): void {
    this.b.add(g, s, _m4.multiplyMatrices(frame, m).clone());
  }
}

/** Roof slope frame: x along the ridge, y = slope normal, z = down-slope (origin on the ridge underside). */
function slopeFrame(side: 1 | -1): THREE.Matrix4 {
  const n = new THREE.Vector3(0, COS, side * SIN);
  const d = new THREE.Vector3(0, -SIN, side * COS);
  const x = new THREE.Vector3(side, 0, 0);
  const m = new THREE.Matrix4().makeBasis(x, n, d);
  m.setPosition(0, RIDGE_UNDER, 0);
  return m;
}

/** Window in a local frame whose origin is the opening centre on the outer wall face (+Z outward). */
function addWindow(cb: CabinBuilder, frame: THREE.Matrix4, w: number, h: number, shutterColor: string | null): void {
  const { rnd } = cb;
  const glass = stamp(new THREE.PlaneGeometry(w, h, 2, 3), { color: PALETTE.windowGlow, emit: 3.0, rough: 0.12 });
  const warm = new THREE.Color(PALETTE.windowGlow);
  const deep = new THREE.Color('#ff7b2e');
  paint(glass, (p, _n, c) => {
    const cx = 1 - Math.abs(p.x) / (w / 2);
    const cy = (p.y + h / 2) / h;
    c.copy(deep)
      .lerp(warm, 0.35 + 0.65 * cx)
      .multiplyScalar(0.5 + 0.5 * cx * (1 - cy * 0.4));
  });
  cb.b.addStamped(glass, _m4.multiplyMatrices(frame, tm(0, 0, -LOG_R)).clone(), false);
  const dark = cb.woodSurf(0.5, 1);
  cb.at(frame, new THREE.BoxGeometry(0.045, h, 0.04), dark, tm(0, 0, -LOG_R + 0.03));
  cb.at(frame, new THREE.BoxGeometry(w, 0.045, 0.04), dark, tm(0, h * 0.08, -LOG_R + 0.03));
  const fr = cb.woodSurf(0.7, 1);
  cb.at(frame, plank(w + 0.26, 0.11, 0.08, 'x'), fr, tm(0, h / 2 + 0.055, 0.02));
  cb.at(frame, plank(0.1, h, 0.08, 'y'), fr, tm(-w / 2 - 0.05, 0, 0.02));
  cb.at(frame, plank(0.1, h, 0.08, 'y'), fr, tm(w / 2 + 0.05, 0, 0.02));
  cb.at(frame, plank(w + 0.32, 0.06, 0.22, 'x'), fr, tm(0, -h / 2 - 0.03, 0.07));
  cb.at(frame, pillowGeometry(w + 0.26, 0.19, 0.07, { round: 0.05, step: 0.2, seed: Math.floor(rnd() * 1000) }), SNOW, tm(0, -h / 2, 0.08));
  cb.at(frame, pillowGeometry(w + 0.2, 0.08, 0.045, { round: 0.03, step: 0.2, seed: Math.floor(rnd() * 1000) }), SNOW, tm(0, h / 2 + 0.11, 0.03));
  if (shutterColor) {
    const sw = w / 2 - 0.04;
    const bw = sw / 3;
    for (const s of [-1, 1]) {
      for (let k = 0; k < 3; k++) {
        const c = new THREE.Color(shutterColor).multiplyScalar(0.85 + rnd() * 0.25);
        cb.at(frame, plank(bw - 0.008, h + 0.06, 0.035, 'y'), { color: c, rough: 0.7, grain: 0.6 }, tm(s * (w / 2 + 0.12 + bw * (k + 0.5)), 0, 0.03));
      }
      const batten: Surf = { color: new THREE.Color(shutterColor).multiplyScalar(0.6), rough: 0.7 };
      for (const yy of [h * 0.3, -h * 0.3]) cb.at(frame, plank(sw, 0.05, 0.02, 'x'), batten, tm(s * (w / 2 + 0.12 + sw / 2), yy, 0.055));
    }
  }
}

function drawPlaque(ctx: CanvasRenderingContext2D, name: string): void {
  const W = ctx.canvas.width;
  const H = ctx.canvas.height;
  ctx.clearRect(0, 0, W, H);
  const g = ctx.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, '#5f3b22');
  g.addColorStop(1, '#3e2414');
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.roundRect(4, 4, W - 8, H - 8, H * 0.2);
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,220,170,0.08)';
  ctx.lineWidth = 3;
  for (let i = 0; i < 9; i++) {
    ctx.beginPath();
    const y = H * 0.1 + i * H * 0.1;
    ctx.moveTo(12, y);
    ctx.bezierCurveTo(W * 0.3, y + 5, W * 0.6, y - 5, W - 12, y + 2);
    ctx.stroke();
  }
  ctx.strokeStyle = '#d9a35c';
  ctx.lineWidth = 7;
  ctx.beginPath();
  ctx.roundRect(16, 16, W - 32, H - 32, H * 0.14);
  ctx.stroke();
  ctx.fillStyle = '#2a1a10';
  for (const x of [38, W - 38]) {
    ctx.beginPath();
    ctx.arc(x, H / 2, 7, 0, TAU);
    ctx.fill();
  }
  if (name.length === 0) return;
  ctx.fillStyle = '#ffe9c4';
  ctx.strokeStyle = 'rgba(40,20,8,0.9)';
  ctx.lineWidth = 9;
  ctx.lineJoin = 'round';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `700 ${Math.round(H * 0.46)}px ${FONT_FAMILY}`;
  fitText(ctx, name, W / 2, H / 2 + 4, W - 120, Math.round(H * 0.46), 700, 'both');
}

export function createCabin(seed: number, q: QualitySettings): CabinHandle {
  const rnd = rngFrom(seed * 977 + 13);
  const wood = new THREE.Color(pick(rnd, WOOD_TINTS));
  const cb = new CabinBuilder(rnd, q, wood);
  const b = cb.b;
  const group = new THREE.Group();
  group.name = 'cabin';

  // ── foundation: two courses of rough stones flush with the footprint ──
  let y0 = 0;
  for (const rh of [0.2, 0.22]) {
    const y = y0 + rh / 2;
    for (const zs of [-1, 1]) {
      let x = -HW;
      while (x < HW - 0.05) {
        const w = Math.min(0.35 + rnd() * 0.4, HW - x);
        cb.stone(w - 0.02, rh - 0.015, 0.34, x + w / 2, y, zs * (HD - 0.17));
        x += w;
      }
    }
    for (const xs of [-1, 1]) {
      let z = -HD + 0.34;
      while (z < HD - 0.36) {
        const w = Math.min(0.35 + rnd() * 0.4, HD - 0.34 - z);
        cb.stone(0.34, rh - 0.015, w - 0.02, xs * (HW - 0.17), y, z + w / 2);
        z += w;
      }
    }
    y0 += rh;
  }
  b.add(new THREE.BoxGeometry(HW * 2 - 0.5, FOUND_H, HD * 2 - 0.5), { color: '#3d3a40', rough: 0.95 }, tm(0, FOUND_H / 2, 0));

  // ── openings ──
  const FW = 0.9; // front window width
  const FWX = 1.81; // front window centre |x|
  const door: Opening = { a: -0.58, b: 0.58, cut0: 0.3, cut1: 2.3 };
  const frontWins: Opening[] = [
    { a: -FWX - FW / 2, b: -FWX + FW / 2, cut0: 1.06, cut1: 2.06 },
    { a: FWX - FW / 2, b: FWX + FW / 2, cut0: 1.06, cut1: 2.06 },
  ];
  const sideWin: Opening = { a: -0.5, b: 0.5, cut0: 1.06, cut1: 2.06 };
  const holesAt = (ops: Opening[], y: number): Interval[] =>
    ops.filter((o) => y >= o.cut0 && y <= o.cut1).map((o) => [o.a, o.b] as Interval);

  // ── log walls (front/back courses interleave with the side courses) ──
  const LX = FACE_X + STUB;
  const LZ = FACE_Z + STUB;
  for (let k = 0; k < 9; k++) {
    const y = FOUND_H + LOG_R + k * PITCH;
    for (const zs of [-1, 1]) {
      const ops = zs > 0 ? [door, ...frontWins] : [];
      for (const [a, bb] of subtract(-LX, LX, holesAt(ops, y))) cb.log('x', a, bb, y, zs * (FACE_Z - LOG_R));
    }
  }
  for (let k = -1; k < 24; k++) {
    const y = FOUND_H + LOG_R + PITCH / 2 + k * PITCH;
    let half = LZ;
    if (y + LOG_R > EAVE_Y) {
      half = FACE_Z - (y + LOG_R - EAVE_Y) / TAN;
      if (half < 0.3) break;
    }
    for (const xs of [-1, 1]) {
      for (const [a, bb] of subtract(-half, half, holesAt([sideWin], y))) cb.log('z', a, bb, y, xs * (FACE_X - LOG_R));
    }
  }
  // gable infill boards behind the gable logs (closes the small gap under the ridge)
  {
    const tri = new THREE.Shape();
    tri.moveTo(-FACE_Z, EAVE_Y - 0.05);
    tri.lineTo(FACE_Z, EAVE_Y - 0.05);
    tri.lineTo(0, RIDGE_UNDER + 0.02);
    tri.closePath();
    for (const xs of [-1, 1]) {
      // the shape lies in XY facing +Z; rotate so it faces ±X (shape x → world ∓z)
      b.add(new THREE.ShapeGeometry(tri), cb.woodSurf(0.42, 0.6), tm(xs * (FACE_X - LOG_R - 0.02), 0, 0, 0, xs * (Math.PI / 2), 0));
    }
  }

  // ── roof ──
  const boardSurf = cb.woodSurf(0.62);
  const trimSurf = cb.woodSurf(0.45);
  for (const side of [1, -1] as const) {
    const F = slopeFrame(side);
    cb.at(F, plank(ROOF_HALF_X * 2, BOARD_T, ROOF_L + 0.05, 'z'), boardSurf, tm(0, BOARD_T / 2, ROOF_L / 2 - 0.02));
    cb.at(F, plank(ROOF_HALF_X * 2 + 0.04, 0.2, 0.05, 'x'), trimSurf, tm(0, 0.02, ROOF_L + 0.02));
    for (const s of [-1, 1]) cb.at(F, plank(0.06, 0.24, ROOF_L + 0.05, 'z'), trimSurf, tm(s * (ROOF_HALF_X + 0.03), 0.05, ROOF_L / 2));
    for (let k = -3; k <= 3; k++) cb.at(F, plank(0.09, 0.12, OVERHANG + 0.2, 'z'), cb.woodSurf(0.5), tm(k * 1.15, -0.06, ROOF_L - OVERHANG / 2 - 0.05));
    const sl = ROOF_L + 0.32;
    cb.at(
      F,
      pillowGeometry(ROOF_HALF_X * 2 + 0.2, sl, SNOW_T, {
        round: 0.3,
        step: 0.34,
        droop: 0.14,
        droopLen: 0.55,
        seed: seed * 3 + (side > 0 ? 1 : 2),
        noise: 0.22,
      }),
      SNOW,
      tm(0, BOARD_T, sl / 2 - 0.27),
    );
  }
  // rounded snow ridge cap
  b.add(
    new THREE.CapsuleGeometry(0.18, ROOF_HALF_X * 2, 3, det(q, 10, 6)),
    SNOW,
    tm(0, RIDGE_UNDER + (BOARD_T + SNOW_T) * COS - 0.04, 0, 0, 0, Math.PI / 2, 1, 1, 0.72),
  );

  // ── icicles along both eaves ──
  const iceS: Surf = { color: '#d8f0ff', rough: 0.1, emit: 0.08 };
  const eaveY = RIDGE_UNDER - ROOF_L * SIN - 0.02;
  const eaveZ = ROOF_L * COS - 0.06;
  for (const zs of [-1, 1]) {
    for (let x = -ROOF_HALF_X + 0.15; x < ROOF_HALF_X - 0.1; x += 0.16 + rnd() * 0.12) {
      if (rnd() < 0.3) continue;
      const len = 0.1 + Math.pow(rnd(), 2.2) * (zs > 0 ? 0.55 : 0.45);
      const r = 0.018 + rnd() * 0.022 + len * 0.03;
      const cone = new THREE.ConeGeometry(r, len, 5, 1, true);
      cone.rotateX(Math.PI);
      b.add(cone, iceS, tm(x, eaveY - len / 2 + 0.02, zs * eaveZ));
    }
  }

  // ── chimney (back slope) ──
  const cx = (rnd() > 0.5 ? 1 : -1) * (1.55 + rnd() * 0.4);
  const cz = -1.0;
  b.add(new THREE.BoxGeometry(0.66, 2.6, 0.66), { color: '#4b4c55', rough: 0.95 }, tm(cx, 4.95, cz));
  for (let yy = roofSnowY(cz - 0.33) - 0.12; yy < 6.0; yy += 0.22) {
    for (let side = 0; side < 4; side++) {
      const ry = (side * Math.PI) / 2;
      const off = rnd() * 0.1;
      for (let s = 0; s < 2; s++) {
        const along = -0.24 + s * 0.38 + off;
        const ox = Math.cos(ry) * 0.35 - Math.sin(ry) * along;
        const oz = -Math.sin(ry) * 0.35 - Math.cos(ry) * along;
        cb.stone(0.08, 0.2, 0.36, cx + ox, yy + 0.11, cz + oz, ry);
      }
    }
  }
  b.add(new THREE.BoxGeometry(0.9, 0.09, 0.9), { color: '#6d717d', rough: 0.85 }, tm(cx, 6.1, cz));
  b.add(new THREE.BoxGeometry(0.38, 0.24, 0.38), { color: '#7b3b2c', rough: 0.85 }, tm(cx, 6.26, cz));
  b.add(new THREE.BoxGeometry(0.28, 0.02, 0.28), { color: '#0c0c0e', rough: 1 }, tm(cx, 6.385, cz));
  b.add(pillowGeometry(0.9, 0.9, 0.08, { round: 0.1, step: 0.2, seed: seed + 5 }), SNOW, tm(cx, 6.14, cz));
  b.add(moundGeometry(0.42, 0.22, seed + 6, 8, 0.3), SNOW, tm(cx, roofSnowY(cz + 0.45) - 0.08, cz + 0.45, -SLOPE, 0, 0, 1, 1, 0.6));

  // ── windows ──
  const shutter = rnd() < 0.75 ? pick(rnd, SHUTTER_PAINTS) : null;
  const winY = 1.56;
  for (const o of frontWins) addWindow(cb, tm((o.a + o.b) / 2, winY, FACE_Z), FW, 1.12, shutter);
  addWindow(cb, tm(FACE_X, winY, 0, 0, Math.PI / 2), 1.0, 0.84, shutter);
  addWindow(cb, tm(-FACE_X, winY, 0, 0, -Math.PI / 2), 1.0, 0.84, shutter);

  // ── door ──
  const doorTop = 2.36;
  {
    const paintC = new THREE.Color(pick(rnd, DOOR_PAINTS));
    const dh = doorTop - FOUND_H;
    const dy = FOUND_H + dh / 2;
    for (let k = 0; k < 5; k++) {
      const c = paintC.clone().multiplyScalar(0.85 + rnd() * 0.25);
      b.add(plank(0.228, dh, 0.06, 'y'), { color: c, rough: 0.7, grain: 0.7 }, tm(-0.464 + k * 0.232, dy, FACE_Z - 0.12));
    }
    const brace: Surf = { color: paintC.clone().multiplyScalar(0.7), rough: 0.7, grain: 0.7 };
    const by0 = FOUND_H + 0.3;
    const by1 = FOUND_H + dh - 0.32;
    for (const yy of [by0, by1]) b.add(plank(1.08, 0.12, 0.04, 'x'), brace, tm(0, yy, FACE_Z - 0.07));
    const rise = by1 - by0;
    b.add(plank(Math.hypot(0.92, rise), 0.1, 0.035, 'x'), brace, tm(0, (by0 + by1) / 2, FACE_Z - 0.07, 0, 0, Math.atan2(rise, 0.92)));
    const ironS: Surf = { color: '#1b1b1f', rough: 0.4, metal: 0.8 };
    b.add(new THREE.TorusGeometry(0.045, 0.011, 5, 10), ironS, tm(0.38, FOUND_H + 0.98, FACE_Z - 0.03));
    b.add(new THREE.BoxGeometry(0.05, 0.14, 0.012), ironS, tm(0.38, FOUND_H + 1.02, FACE_Z - 0.035));
    const fr = cb.woodSurf(0.62);
    for (const s of [-1, 1]) b.add(plank(0.12, dh + 0.04, 0.09, 'y'), fr, tm(s * 0.62, dy, FACE_Z + 0.02));
    b.add(plank(1.42, 0.14, 0.11, 'x'), fr, tm(0, doorTop + 0.07, FACE_Z + 0.025));
    b.add(pillowGeometry(1.38, 0.12, 0.05, { round: 0.04, step: 0.2, seed: seed + 9 }), SNOW, tm(0, doorTop + 0.14, FACE_Z + 0.03));
    addWreath(b, tm(0, FOUND_H + 1.38, FACE_Z - 0.05), 0.2, seed + 3, pick(rnd, ['#d7263d', '#f2b632', '#c0283a']));
    // porch step
    b.add(new THREE.BoxGeometry(1.7, 0.08, 0.46), { color: '#6f7380', rough: 0.9 }, tm(0, 0.04, FACE_Z + 0.22));
    b.add(plank(1.5, 0.15, 0.4, 'x'), cb.woodSurf(0.75), tm(0, 0.155, FACE_Z + 0.2));
    b.add(pillowGeometry(1.46, 0.36, 0.04, { round: 0.06, step: 0.2, seed: seed + 10 }), SNOW_SHADE, tm(0, 0.23, FACE_Z + 0.21));
    for (const s of [-1, 1]) b.add(moundGeometry(0.3, 0.2, seed + (s > 0 ? 11 : 12), 8, 0.3), SNOW, tm(s * 0.9, 0, FACE_Z + 0.26));
    // wall lantern beside the door (lit with the windows)
    const iron: Surf = { color: '#1d2427', rough: 0.45, metal: 0.65 };
    const lx = -0.76;
    const lz = FACE_Z + 0.16;
    b.add(new THREE.BoxGeometry(0.035, 0.035, 0.18), iron, tm(lx, 2.1, FACE_Z + 0.08));
    b.add(new THREE.BoxGeometry(0.12, 0.17, 0.12), { color: '#ffc27a', emit: 2.6, rough: 0.2 }, tm(lx, 1.97, lz));
    b.add(new THREE.ConeGeometry(0.11, 0.08, 4), iron, tm(lx, 2.1, lz, 0, Math.PI / 4));
    b.add(moundGeometry(0.06, 0.03, seed + 13, 6, 0.2), SNOW, tm(lx, 2.13, lz));
    b.add(new THREE.BoxGeometry(0.14, 0.02, 0.14), iron, tm(lx, 1.875, lz));
  }

  // ── snow piles and drifts (kept close to the footprint) ──
  const corners: [number, number][] = [
    [-HW + 0.1, -HD + 0.1],
    [HW - 0.1, -HD + 0.1],
    [-HW + 0.1, HD - 0.05],
    [HW - 0.1, HD - 0.05],
  ];
  corners.forEach(([x, z], i) => {
    b.add(moundGeometry(0.5 + rnd() * 0.2, 0.28 + rnd() * 0.18, seed + 20 + i, 10, 0.35), SNOW, tm(x, 0, z));
  });
  b.add(moundGeometry(1, 0.34, seed + 30, 14, 0.35), SNOW_SHADE, tm(0, 0, -HD - 0.04, 0, 0, 0, HW * 0.9, 1, 0.36));
  for (const xs of [-1, 1]) b.add(moundGeometry(1, 0.26, seed + 31 + xs, 12, 0.35), SNOW_SHADE, tm(xs * (HW + 0.02), 0, -0.9, 0, 0, 0, 0.32, 1, 1.3));

  // ── string lights along the rakes and the front eave ──
  const ly = eaveY - 0.06;
  const lz = eaveZ + 0.02;
  const rx = ROOF_HALF_X + 0.1;
  const ridgeY = RIDGE_UNDER + 0.06;
  const pts = [
    new THREE.Vector3(-rx, ly, -lz),
    new THREE.Vector3(-rx, ridgeY, 0),
    new THREE.Vector3(-rx, ly, lz),
    new THREE.Vector3(-rx * 0.5, ly, lz),
    new THREE.Vector3(0, ly, lz),
    new THREE.Vector3(rx * 0.5, ly, lz),
    new THREE.Vector3(rx, ly, lz),
    new THREE.Vector3(rx, ridgeY, 0),
    new THREE.Vector3(rx, ly, -lz),
  ];
  const style = rnd();
  const bulbColors = style < 0.5 ? FESTIVE_BULBS : style < 0.75 ? ['#ffcf8a', '#ffd9a0', '#ffc46e'] : ['#ff3048', '#ffbf2e', '#3dff7a'];
  const sl = stringLightParts(pts, q, { colors: bulbColors, sag: 0.12, spacing: 0.32, size: 0.12 });
  if (sl.wire) b.addStamped(sl.wire, null, false);

  // ── merged body ──
  const uber = createUberMaterial();
  const geo = b.build();
  if (geo) {
    const mesh = new THREE.Mesh(geo, uber);
    mesh.castShadow = q.shadows;
    mesh.receiveShadow = q.shadows;
    mesh.name = 'cabin-body';
    group.add(mesh);
  }

  const bulbMat = createBulbMaterial();
  if (sl.bulbs.positions.length > 0) group.add(createBulbPoints(sl.bulbs, bulbMat));

  // ── warm light pools ──
  const pools = cb.pools;
  for (const o of frontWins) pools.add((o.a + o.b) / 2, FACE_Z + 1.0, 0.85, 1.1, PALETTE.windowGlow, 0.55);
  pools.add(FACE_X + 1.0, 0, 1.1, 0.85, PALETTE.windowGlow, 0.5);
  pools.add(-FACE_X - 1.0, 0, 1.1, 0.85, PALETTE.windowGlow, 0.5);
  pools.add(-0.6, FACE_Z + 0.8, 1.0, 1.0, PALETTE.windowGlow, 0.4);
  const poolMat = createPoolMaterial();
  const poolMesh = pools.build(poolMat);
  if (poolMesh) group.add(poolMesh);

  // ── chimney smoke ──
  const smoke = createEmitter({
    count: Math.max(10, Math.round(28 * q.particles)),
    seed: rngFrom(seed + 77),
    origin: new THREE.Vector3(cx, 6.42, cz),
    spawnRadius: 0.1,
    life: [3.6, 6.2],
    rise: [0.45, 0.8],
    spread: 0.08,
    wind: [0.28, 0.1],
    swirl: 0.35,
    size: [0.35, 1.7],
    color0: new THREE.Color(0.34, 0.36, 0.44),
    color1: new THREE.Color(0.22, 0.25, 0.33),
    intensity: 1,
    opacity: 0.32,
    additive: false,
    shape: 'smoke',
    fadeIn: 0.12,
    fadeOut: 0.45,
  });
  smoke.points.name = 'chimney-smoke';
  group.add(smoke.points);

  // ── owner name sign ──
  // A freestanding post sign beside the door path, hidden until the cabin is owned. (A wall
  // plaque above the door sits under the deep roof overhang and is invisible from the
  // elevated third-person camera.) Stands ~1.4 m in front of the wall, facing the path.
  const sign = new THREE.Group();
  sign.name = 'name-sign';
  sign.position.set(1.75, 0, FACE_Z + 1.45);
  sign.rotation.y = -0.28;
  sign.visible = false;
  {
    const sb = new GeoBuilder();
    const postS: Surf = { color: '#5a3820', rough: 0.85, grain: 0.8 };
    for (const s of [-1, 1]) {
      sb.add(plank(0.085, 1.42, 0.085, 'y'), postS, tm(s * 0.5, 0.71, -0.035));
      sb.add(moundGeometry(0.07, 0.05, seed + 31 + s, 8, 0.2), SNOW, tm(s * 0.5, 1.42, -0.035));
      sb.add(moundGeometry(0.2, 0.09, seed + 41 + s, 9, 0.3), SNOW, tm(s * 0.5, 0, -0.035));
    }
    sb.add(plank(1.18, 0.48, 0.06, 'x'), { color: '#4a2c17', rough: 0.8, grain: 0.7 }, tm(0, 1.06, -0.035));
    sb.add(pillowGeometry(1.2, 0.09, 0.05, { round: 0.03, step: 0.15, seed: seed + 5 }), SNOW, tm(0, 1.3, -0.035));
    const sg = sb.build();
    if (sg) {
      const signBody = new THREE.Mesh(sg, uber);
      signBody.name = 'name-sign-body';
      sign.add(signBody);
    }
  }
  group.add(sign);
  const { canvas: plaqueCv, ctx: plaqueCtx } = makeCanvas(512, 192);
  drawPlaque(plaqueCtx, '');
  const plaqueTex = canvasTexture(plaqueCv, true, 4);
  const plaqueMat = new THREE.MeshStandardMaterial({
    map: plaqueTex,
    emissiveMap: plaqueTex,
    emissive: new THREE.Color(1, 0.9, 0.75),
    emissiveIntensity: 0.3,
    roughness: 0.75,
    alphaTest: 0.5,
  });
  const plaque = new THREE.Mesh(new THREE.PlaneGeometry(1.08, 0.405), plaqueMat);
  plaque.position.set(0, 1.06, 0.0);
  plaque.name = 'name-plaque';
  sign.add(plaque);
  let ownerName: string | null = null;
  const redrawPlaque = () => {
    if (ownerName === null) return;
    drawPlaque(plaqueCtx, ownerName);
    plaqueTex.needsUpdate = true;
  };
  whenFontReady(redrawPlaque);

  let started = false;
  let litTarget = 1;
  let lit = 1;
  const phase = rnd() * 10;
  const emit = uber.userData.emit;

  return {
    object: group,
    setLit(on: boolean) {
      litTarget = on ? 1 : 0;
      if (!started) lit = litTarget;
    },
    setOwnerName(name: string | null) {
      const n = name && name.trim().length > 0 ? name.trim().slice(0, 24) : null;
      if (n === ownerName) return;
      ownerName = n;
      sign.visible = n !== null;
      redrawPlaque();
    },
    update(dt: number, elapsed: number) {
      started = true;
      setEnvTime(elapsed);
      lit += (litTarget - lit) * Math.min(1, dt * 2.5);
      if (Math.abs(lit - litTarget) < 0.002) lit = litTarget;
      const flicker = 1 + 0.035 * Math.sin(elapsed * 7.3 + phase) + 0.025 * Math.sin(elapsed * 13.7 + phase * 1.3);
      emit.value = lit * flicker;
      poolMat.opacity = lit;
      if (poolMesh) poolMesh.visible = lit > 0.01;
      smoke.uniforms.uOpacity.value = 0.32 * lit;
      smoke.points.visible = lit > 0.01;
      bulbMat.uniforms.uIntensity.value = 0.45 + 0.55 * lit;
      plaqueMat.emissiveIntensity = 0.08 + 0.25 * lit;
    },
    dispose() {
      disposeOwned(group);
    },
  };
}
