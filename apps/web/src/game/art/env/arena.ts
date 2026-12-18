/**
 * Arena (Festival Plaza) environment: packed-snow field, perimeter snow banks
 * with bunting + string lights, stage with a glowing LED scoreboard, truss and
 * sweeping stage beams, ice-crystal centrepiece with a rotating snowflake,
 * forts / ice blocks / candy-cane pillars / gift piles at their map positions,
 * glowing team spawn pads + banners, lamps, forest, sky and snowfall.
 */
import * as THREE from 'three';
import { type ArenaMapDef, TEAM_COLORS } from '@snowtogether/shared';
import { type ArtHandle, type QualitySettings, PALETTE } from '../common';
import { createForest } from './forest';
import { GLSL_OUTPUT } from './glsl';
import { arenaGroundHeight, createArenaGround } from './ground';
import { createIceMaterial, getSharedPoolMaterial, getSharedUberMaterial } from './materials';
import { type BulbData, createBulbMaterial, createBulbPoints, createEmitter } from './particles';
import {
  FESTIVE_BULBS,
  SNOW,
  SNOW_SHADE,
  addGift,
  candyCaneGeometry,
  createBanner,
  det,
  getIceBlockTexture,
  giftPileGeometry,
  iceBlockParts,
  lampPostKit,
  snowFortGeometry,
  stringLightParts,
} from './props';
import { type SkyHandle, createSky } from './sky';
import { type SnowfallHandle, createSnowfall } from './snowfall';
import {
  GeoBuilder,
  PoolBatch,
  TAU,
  canvasTexture,
  crystalGeometry,
  cylinderBetween,
  disposeOwned,
  envTime,
  fbm2,
  fitText,
  lerp,
  makeCanvas,
  mergePlain,
  moundGeometry,
  noise2,
  pillowGeometry,
  plank,
  polylineTube,
  rngFrom,
  sagCurve,
  setEnvTime,
  smoothstep,
  stamp,
  tm,
  whenFontReady,
} from './util';

export interface ScoreboardTeam {
  name: string;
  score: number;
  color: string;
}

export interface ScoreboardData {
  left: ScoreboardTeam | null;
  right: ScoreboardTeam | null;
  timeLeftMs: number | null;
  label: string;
}

export interface ArenaEnvHandle extends ArtHandle<THREE.Group> {
  sky: SkyHandle;
  snowfall: SnowfallHandle;
  setScoreboard(d: ScoreboardData): void;
  setTeamColors(a: string, b: string | null): void;
}

const NEUTRAL = '#9fb3d9';
const FLAG_COLORS = ['#e63950', '#f6c453', '#2ecc71', '#38b6ff', '#fff7f2', '#a66bff'];

// ── perimeter snow bank ─────────────────────────────────────────────────────

interface BankSample {
  x: number;
  z: number;
  nx: number;
  nz: number;
  s: number;
}

/** Rounded-rectangle loop (outward normals) with the stretch |x| < gapHalf on the north side removed. */
function bankPath(hx: number, hz: number, rc: number, step: number, gapHalf: number): BankSample[] {
  const pts: BankSample[] = [];
  let s = 0;
  let px = 0;
  let pz = -hz;
  const push = (x: number, z: number, nx: number, nz: number) => {
    if (pts.length > 0) s += Math.hypot(x - px, z - pz);
    px = x;
    pz = z;
    pts.push({ x, z, nx, nz, s });
  };
  const line = (x0: number, z0: number, x1: number, z1: number, nx: number, nz: number) => {
    const n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, z1 - z0) / step));
    for (let i = 0; i < n; i++) push(x0 + ((x1 - x0) * i) / n, z0 + ((z1 - z0) * i) / n, nx, nz);
  };
  const arc = (cx: number, cz: number, a0: number, a1: number) => {
    const n = Math.max(3, Math.ceil((Math.abs(a1 - a0) * rc) / step));
    for (let i = 0; i < n; i++) {
      const a = a0 + ((a1 - a0) * i) / n;
      push(cx + Math.cos(a) * rc, cz + Math.sin(a) * rc, Math.cos(a), Math.sin(a));
    }
  };
  const ix = hx - rc;
  const iz = hz - rc;
  line(0, -hz, ix, -hz, 0, -1);
  arc(ix, -iz, -Math.PI / 2, 0);
  line(hx, -iz, hx, iz, 1, 0);
  arc(ix, iz, 0, Math.PI / 2);
  line(ix, hz, -ix, hz, 0, 1);
  arc(-ix, iz, Math.PI / 2, Math.PI);
  line(-hx, iz, -hx, -iz, -1, 0);
  arc(-ix, -iz, Math.PI, Math.PI * 1.5);
  line(-ix, -hz, 0, -hz, 0, -1);
  push(0, -hz, 0, -1);
  return pts.filter((p) => !(p.nz === -1 && Math.abs(p.x) < gapHalf));
}

function bankGeometry(samples: BankSample[], seed: number): THREE.BufferGeometry {
  const K = 9;
  const pos: number[] = [];
  const idx: number[] = [];
  const s0 = samples[0].s;
  const s1 = samples[samples.length - 1].s;
  for (const p of samples) {
    const taper = smoothstep(0, 2.5, p.s - s0) * smoothstep(0, 2.5, s1 - p.s);
    const H = (1.05 + (fbm2(p.s * 0.08, seed * 0.37, 3, seed) - 0.5) * 0.7 + Math.sin(p.s * 0.6) * 0.06) * (0.12 + 0.88 * taper);
    for (let k = 0; k < K; k++) {
      const t = k / (K - 1);
      const n = lerp(-1.15, 1.4, t) * (0.55 + 0.45 * taper);
      const sn = Math.sin(Math.PI * t);
      const lump = (noise2(p.s * 0.7, t * 3, seed + 1) - 0.5) * 0.16 * sn;
      pos.push(p.x + p.nx * n, H * Math.pow(sn, 0.75) + lump - 0.05, p.z + p.nz * n);
    }
  }
  for (let i = 0; i < samples.length - 1; i++) {
    for (let k = 0; k < K - 1; k++) {
      const a = i * K + k;
      const b = a + 1;
      const c = a + K;
      const d = c + 1;
      idx.push(a, c, b, b, c, d);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  stamp(g, SNOW);
  const shade = new THREE.Color(PALETTE.snowShadow);
  const col = g.getAttribute('color') as THREE.BufferAttribute;
  const nor = g.getAttribute('normal') as THREE.BufferAttribute;
  const c = new THREE.Color();
  for (let i = 0; i < col.count; i++) {
    c.set(PALETTE.snow).lerp(shade, (1 - nor.getY(i)) * 0.35);
    col.setXYZ(i, c.r, c.g, c.b);
  }
  return g;
}

/** Triangular bunting flags hanging from a curve (double-sided, vertex coloured). */
function buntingGeometry(curve: THREE.Vector3[], spacing: number, startIndex: number): THREE.BufferGeometry | null {
  // resample the polyline by arc length
  const lens: number[] = [0];
  for (let i = 1; i < curve.length; i++) lens.push(lens[i - 1] + curve[i].distanceTo(curve[i - 1]));
  const total = lens[lens.length - 1];
  const n = Math.floor(total / spacing);
  if (n < 1) return null;
  const at = (d: number, out: THREE.Vector3) => {
    let i = 1;
    while (i < lens.length - 1 && lens[i] < d) i++;
    const t = (d - lens[i - 1]) / Math.max(1e-6, lens[i] - lens[i - 1]);
    return out.lerpVectors(curve[i - 1], curve[i], t);
  };
  const pos: number[] = [];
  const col: number[] = [];
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const c = new THREE.Color();
  for (let k = 0; k < n; k++) {
    const d = (k + 0.5) * spacing;
    at(Math.max(0, d - 0.13), a);
    at(Math.min(total, d + 0.13), b);
    const tip = a.clone().lerp(b, 0.5);
    tip.y -= 0.3;
    c.set(FLAG_COLORS[(startIndex + k) % FLAG_COLORS.length]);
    // front and back faces
    pos.push(a.x, a.y, a.z, tip.x, tip.y, tip.z, b.x, b.y, b.z);
    pos.push(a.x, a.y, a.z, b.x, b.y, b.z, tip.x, tip.y, tip.z);
    for (let v = 0; v < 6; v++) col.push(c.r, c.g, c.b);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.computeVertexNormals();
  stamp(g, { color: '#ffffff', rough: 0.8 });
  (g.getAttribute('color') as THREE.BufferAttribute).copyArray(col);
  return g;
}

// ── stage ───────────────────────────────────────────────────────────────────

const BEAM_SPECS: [number, string, number][] = [
  // x, colour, pitch
  [-7.0, '#ff4fd8', 0.62],
  [7.0, '#3fe8ff', 0.62],
  [-2.6, '#ffd36b', 0.72],
  [2.6, '#a66bff', 0.72],
];

function stageGeometry(map: ArenaMapDef, q: QualitySettings): THREE.BufferGeometry {
  const rnd = rngFrom(515);
  const b = new GeoBuilder();
  const { x: sx, z: sz, w, d } = map.stage;
  const front = sz + d / 2;
  const back = sz - d / 2;
  const deckH = 1.0;
  const wood = (k: number) => ({ color: new THREE.Color('#7b5434').multiplyScalar(k), rough: 0.78, grain: 1 });
  const metal = { color: '#5d6573', rough: 0.35, metal: 0.85 };
  const dark = { color: '#151821', rough: 0.6, metal: 0.3 };
  // deck
  b.add(new THREE.BoxGeometry(w - 0.1, deckH - 0.08, d - 0.1), { color: '#2a2230', rough: 0.9 }, tm(sx, (deckH - 0.08) / 2, sz));
  const rows = Math.round(d / 0.5);
  for (let i = 0; i < rows; i++) {
    b.add(plank(w, 0.08, d / rows - 0.012, 'x'), wood(0.75 + rnd() * 0.25), tm(sx, deckH - 0.04, back + (i + 0.5) * (d / rows)));
  }
  // pleated drapes on the front and sides
  const drape = (len: number, m: THREE.Matrix4) => {
    const segs = Math.round(len / 0.09);
    const pos: number[] = [];
    const idx: number[] = [];
    for (let i = 0; i <= segs; i++) {
      const x = -len / 2 + (i * len) / segs;
      const zz = Math.sin((i / 2) * Math.PI) * 0.045;
      pos.push(x, 0.04, zz, x, deckH - 0.1, zz);
    }
    for (let i = 0; i < segs; i++) {
      const a = i * 2;
      idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setIndex(idx);
    g.computeVertexNormals();
    b.add(g, { color: '#8c1022', rough: 0.85 }, m);
    b.add(new THREE.BoxGeometry(len, 0.09, 0.05), { color: PALETTE.gold, rough: 0.35, metal: 0.7 }, m.clone().multiply(tm(0, deckH - 0.1, 0.05)));
  };
  drape(w, tm(sx, 0, front + 0.03));
  drape(d, tm(sx - w / 2 - 0.03, 0, sz, 0, -Math.PI / 2, 0));
  drape(d, tm(sx + w / 2 + 0.03, 0, sz, 0, Math.PI / 2, 0));
  // snow on the deck edges
  b.add(pillowGeometry(w - 0.3, 0.5, 0.1, { round: 0.12, step: 0.4, seed: 3 }), SNOW, tm(sx, deckH, back + 0.3));
  for (const s of [-1, 1]) {
    b.add(pillowGeometry(0.7, d - 0.6, 0.09, { round: 0.12, step: 0.3, seed: 4 + s }), SNOW, tm(sx + s * (w / 2 - 0.4), deckH, sz));
    b.add(moundGeometry(0.9, 0.45, 5 + s, 12, 0.35), SNOW, tm(sx + s * (w / 2 + 0.1), 0, front));
  }
  b.add(moundGeometry(1, 0.35, 9, 14, 0.35), SNOW_SHADE, tm(sx, 0, front + 0.35, 0, 0, 0, w * 0.5, 1, 0.45));

  // truss towers + top beam
  const radial = 4;
  const trussH = 8.4;
  const tw = 0.42;
  const towerX = w / 2 - 0.7;
  const tz = back + 0.55;
  const tube = (a: THREE.Vector3, c: THREE.Vector3, r: number) => b.add(cylinderBetween(a, c, r, r, radial, true), metal);
  for (const s of [-1, 1]) {
    const cx = sx + s * towerX;
    const corners: [number, number][] = [
      [-tw / 2, -tw / 2],
      [tw / 2, -tw / 2],
      [tw / 2, tw / 2],
      [-tw / 2, tw / 2],
    ];
    for (const [ox, oz] of corners) tube(new THREE.Vector3(cx + ox, deckH, tz + oz), new THREE.Vector3(cx + ox, trussH, tz + oz), 0.04);
    const n = Math.floor((trussH - deckH) / 0.45);
    for (let i = 0; i < n; i++) {
      const y0 = deckH + i * 0.45;
      const y1 = y0 + 0.45;
      for (let f = 0; f < 4; f++) {
        const [ax, az] = corners[f];
        const [bx, bz] = corners[(f + 1) % 4];
        const up = i % 2 === 0;
        tube(new THREE.Vector3(cx + ax, up ? y0 : y1, tz + az), new THREE.Vector3(cx + bx, up ? y1 : y0, tz + bz), 0.018);
      }
    }
    b.add(new THREE.BoxGeometry(0.7, 0.08, 0.7), metal, tm(cx, deckH + 0.04, tz));
  }
  const beamL = towerX * 2 + tw;
  const yb = trussH;
  for (const [oy, oz] of [
    [-tw / 2, -tw / 2],
    [tw / 2, -tw / 2],
    [-tw / 2, tw / 2],
    [tw / 2, tw / 2],
  ] as [number, number][]) {
    tube(new THREE.Vector3(sx - beamL / 2, yb + oy, tz + oz), new THREE.Vector3(sx + beamL / 2, yb + oy, tz + oz), 0.04);
  }
  const nb = Math.floor(beamL / 0.5);
  for (let i = 0; i < nb; i++) {
    const x0 = sx - beamL / 2 + i * 0.5;
    const x1 = x0 + 0.5;
    const flip = i % 2 === 0;
    for (const oz of [-tw / 2, tw / 2]) tube(new THREE.Vector3(x0, yb + (flip ? -tw / 2 : tw / 2), tz + oz), new THREE.Vector3(x1, yb + (flip ? tw / 2 : -tw / 2), tz + oz), 0.018);
    for (const oy of [-tw / 2, tw / 2]) tube(new THREE.Vector3(x0, yb + oy, tz + (flip ? -tw / 2 : tw / 2)), new THREE.Vector3(x1, yb + oy, tz + (flip ? tw / 2 : -tw / 2)), 0.018);
  }
  b.add(pillowGeometry(beamL - 0.2, tw + 0.1, 0.07, { round: 0.08, step: 0.5, seed: 12 }), SNOW, tm(sx, yb + tw / 2 + 0.03, tz));

  // scoreboard housing + hangers
  const boardY = 4.95;
  b.add(new THREE.BoxGeometry(10.0, 5.2, 0.28), dark, tm(sx, boardY, tz - 0.05));
  b.add(new THREE.BoxGeometry(10.1, 0.12, 0.34), metal, tm(sx, boardY + 2.62, tz - 0.05));
  b.add(new THREE.BoxGeometry(10.1, 0.12, 0.34), metal, tm(sx, boardY - 2.62, tz - 0.05));
  b.add(pillowGeometry(10.0, 0.3, 0.07, { round: 0.08, step: 0.5, seed: 13 }), SNOW, tm(sx, boardY + 2.68, tz - 0.05));
  for (const s of [-1, 1]) tube(new THREE.Vector3(sx + s * 3.6, boardY + 2.6, tz), new THREE.Vector3(sx + s * 3.6, yb - tw / 2, tz), 0.02);

  // light fixtures on the top beam (lenses glow)
  const fixtures = q.tier === 'low' ? BEAM_SPECS.slice(0, 2) : BEAM_SPECS;
  for (const [fx, color] of BEAM_SPECS) {
    const lit = fixtures.some((f) => f[0] === fx);
    const m = tm(sx + fx, yb - tw / 2 - 0.22, tz + 0.35, -0.65, 0, 0);
    b.add(new THREE.CylinderGeometry(0.17, 0.14, 0.42, 10), dark, m);
    b.add(new THREE.CircleGeometry(0.14, 12), { color, emit: lit ? 6 : 1.2, rough: 0.2 }, m.clone().multiply(tm(0, -0.215, 0, Math.PI / 2, 0, 0)));
    b.add(new THREE.BoxGeometry(0.05, 0.36, 0.05), metal, tm(sx + fx, yb - tw / 2 - 0.05, tz + 0.2));
  }
  // speakers + festive dressing on the deck
  for (const s of [-1, 1]) {
    const x = sx + s * (w / 2 - 1.6);
    b.add(new THREE.BoxGeometry(0.8, 1.4, 0.6), dark, tm(x, deckH + 0.7, back + 0.75));
    for (const yy of [0.35, 1.0]) b.add(new THREE.CircleGeometry(0.22, 14), { color: '#0a0b10', rough: 0.9 }, tm(x, deckH + yy, back + 1.051));
    b.add(pillowGeometry(0.78, 0.58, 0.06, { round: 0.08, step: 0.2, seed: 20 + s }), SNOW, tm(x, deckH + 1.4, back + 0.75));
    addGift(b, tm(sx + s * (w / 2 - 0.9), deckH, front - 0.7, 0, s * 0.3, 0), 0.6, 0.5, 0.6, s > 0 ? '#1e8449' : '#d7263d', '#f6c453', true, 31 + s);
    addGift(b, tm(sx + s * (w / 2 - 1.5), deckH, front - 0.55, 0, -s * 0.2, 0), 0.38, 0.32, 0.4, '#2e86de', '#ffffff', true, 33 + s);
  }
  const cane = candyCaneGeometry(2.2, 0.11);
  b.addStamped(cane, tm(sx - w / 2 + 0.35, deckH, front - 0.3, 0, Math.PI, 0));
  b.addStamped(cane, tm(sx + w / 2 - 0.35, deckH, front - 0.3), false);
  const g = b.build();
  if (!g) throw new Error('stage');
  return g;
}

// ── LED scoreboard ──────────────────────────────────────────────────────────

const LED_VS = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const LED_FS = /* glsl */ `
uniform sampler2D uMap;
uniform vec2 uDots;
uniform float uBright;
varying vec2 vUv;
void main() {
  vec2 cell = vUv * uDots;
  vec2 f = fract(cell) - 0.5;
  vec2 cuv = (floor(cell) + 0.5) / uDots;
  vec3 col = textureGrad(uMap, cuv, dFdx(vUv), dFdy(vUv)).rgb;
  float dotMask = 1.0 - smoothstep(0.3, 0.47, length(f));
  vec2 fw = fwidth(cell);
  float far = smoothstep(0.3, 0.75, max(fw.x, fw.y));
  float mask = mix(dotMask, 0.6, far);
  vec3 c = vec3(0.006, 0.008, 0.016) + col * mask * uBright;
  gl_FragColor = vec4(c, 1.0);
  ${GLSL_OUTPUT}
}
`;

function fmtTime(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function drawScoreboard(ctx: CanvasRenderingContext2D, d: ScoreboardData): void {
  const W = ctx.canvas.width;
  const H = ctx.canvas.height;
  ctx.fillStyle = '#03050b';
  ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = 'rgba(120,160,255,0.35)';
  ctx.lineWidth = 5;
  ctx.strokeRect(12, 12, W - 24, H - 24);
  ctx.beginPath();
  ctx.moveTo(12, 118);
  ctx.lineTo(W - 12, 118);
  ctx.moveTo(W * 0.36, 118);
  ctx.lineTo(W * 0.36, H - 12);
  ctx.moveTo(W * 0.64, 118);
  ctx.lineTo(W * 0.64, H - 12);
  ctx.stroke();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#ffd36b';
  fitText(ctx, (d.label || 'WINTER FESTIVAL').toUpperCase(), W / 2, 66, W - 90, 66, 700, 'fill');
  const team = (t: ScoreboardTeam | null, cx: number) => {
    if (!t) {
      ctx.fillStyle = 'rgba(160,180,220,0.45)';
      fitText(ctx, '—', cx, 310, 300, 140, 700, 'fill');
      return;
    }
    ctx.fillStyle = t.color;
    fitText(ctx, t.name.toUpperCase(), cx, 170, W * 0.31, 58, 700, 'fill');
    ctx.save();
    ctx.shadowColor = t.color;
    ctx.shadowBlur = 28;
    ctx.fillStyle = '#ffffff';
    fitText(ctx, String(Math.max(0, Math.floor(t.score))), cx, 345, W * 0.3, 210, 800, 'fill');
    ctx.restore();
  };
  team(d.left, W * 0.18);
  team(d.right, W * 0.82);
  ctx.fillStyle = 'rgba(190,210,255,0.85)';
  fitText(ctx, 'TIME', W / 2, 180, 220, 44, 700, 'fill');
  const urgent = d.timeLeftMs !== null && d.timeLeftMs <= 10000;
  ctx.fillStyle = urgent ? '#ff5a6e' : '#ffffff';
  fitText(ctx, d.timeLeftMs === null ? '--:--' : fmtTime(d.timeLeftMs), W / 2, 300, W * 0.26, 116, 700, 'fill');
  ctx.fillStyle = 'rgba(190,210,255,0.6)';
  fitText(ctx, 'VS', W / 2, 425, 140, 54, 700, 'fill');
}

function scoreKey(d: ScoreboardData): string {
  const t = (x: ScoreboardTeam | null) => (x ? `${x.name}|${Math.floor(x.score)}|${x.color}` : '-');
  const time = d.timeLeftMs === null ? 'n' : String(Math.ceil(Math.max(0, d.timeLeftMs) / 1000)) + (d.timeLeftMs <= 10000 ? 'u' : '');
  return `${d.label}#${t(d.left)}#${t(d.right)}#${time}`;
}

// ── stage beams ─────────────────────────────────────────────────────────────

const BEAM_VS = /* glsl */ `
attribute vec3 aApex;
attribute vec3 aBeam;
attribute vec3 aColor;
attribute float aAlong;
uniform float uTime;
varying vec3 vColor;
varying float vAlong;
varying vec3 vN;
varying vec3 vV;
vec3 stRot(vec3 v, float pitch, float yaw) {
  float cp = cos(pitch);
  float sp = sin(pitch);
  vec3 r = vec3(v.x, v.y * cp + v.z * sp, -v.y * sp + v.z * cp);
  float cy = cos(yaw);
  float sy = sin(yaw);
  return vec3(r.x * cy + r.z * sy, r.y, -r.x * sy + r.z * cy);
}
void main() {
  float yaw = sin(uTime * 0.37 + aBeam.x * 6.2831853) * aBeam.z;
  float pitch = aBeam.y + sin(uTime * 0.23 + aBeam.x * 3.1) * 0.08;
  vec3 p = stRot(position, pitch, yaw) + aApex;
  vec4 wp = modelMatrix * vec4(p, 1.0);
  vN = normalize(mat3(modelMatrix) * stRot(normal, pitch, yaw));
  vV = cameraPosition - wp.xyz;
  vColor = aColor;
  vAlong = aAlong;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

const BEAM_FS = /* glsl */ `
uniform float uIntensity;
varying vec3 vColor;
varying float vAlong;
varying vec3 vN;
varying vec3 vV;
void main() {
  float k = abs(dot(normalize(vN), normalize(vV)));
  float soft = k * k;
  // vAlong can overshoot 1.0 slightly (interpolation, MSAA); pow() of a negative is NaN.
  float fall = pow(clamp(1.0 - vAlong, 0.0, 1.0), 1.5) * smoothstep(0.0, 0.05, vAlong);
  float a = soft * fall * uIntensity;
  if (a < 0.002) discard;
  gl_FragColor = vec4(vColor * a, 1.0);
  ${GLSL_OUTPUT}
}
`;

function createBeams(map: ArenaMapDef, q: QualitySettings): THREE.Mesh {
  const specs = q.tier === 'low' ? BEAM_SPECS.slice(0, 2) : BEAM_SPECS;
  const L = 13;
  const parts: THREE.BufferGeometry[] = [];
  const tz = map.stage.z - map.stage.d / 2 + 0.55;
  specs.forEach(([x, color, pitch], i) => {
    const g = new THREE.CylinderGeometry(0.12, 2.1, L, 18, 4, true);
    g.translate(0, -L / 2, 0);
    const n = g.attributes.position.count;
    const apex = new Float32Array(n * 3);
    const beam = new Float32Array(n * 3);
    const col = new Float32Array(n * 3);
    const along = new Float32Array(n);
    const c = new THREE.Color(color).multiplyScalar(0.42);
    for (let v = 0; v < n; v++) {
      apex.set([map.stage.x + x, 8.4 - 0.42 / 2 - 0.36, tz + 0.5], v * 3);
      beam.set([i / specs.length, pitch, 0.38], v * 3);
      col.set([c.r, c.g, c.b], v * 3);
      along[v] = -g.attributes.position.getY(v) / L;
    }
    g.setAttribute('aApex', new THREE.BufferAttribute(apex, 3));
    g.setAttribute('aBeam', new THREE.BufferAttribute(beam, 3));
    g.setAttribute('aColor', new THREE.BufferAttribute(col, 3));
    g.setAttribute('aAlong', new THREE.BufferAttribute(along, 1));
    parts.push(g);
  });
  const merged = new THREE.BufferGeometry();
  {
    // manual merge keeping the custom attributes
    const names = ['position', 'normal', 'aApex', 'aBeam', 'aColor', 'aAlong'];
    let vCount = 0;
    let iCount = 0;
    for (const p of parts) {
      vCount += p.attributes.position.count;
      iCount += p.index ? p.index.count : 0;
    }
    for (const name of names) {
      const size = parts[0].getAttribute(name).itemSize;
      const arr = new Float32Array(vCount * size);
      let off = 0;
      for (const p of parts) {
        const a = p.getAttribute(name) as THREE.BufferAttribute;
        arr.set(a.array as Float32Array, off);
        off += a.count * size;
      }
      merged.setAttribute(name, new THREE.BufferAttribute(arr, size));
    }
    const index = new Uint32Array(iCount);
    let io = 0;
    let vo = 0;
    for (const p of parts) {
      const ix = p.index;
      if (ix) for (let k = 0; k < ix.count; k++) index[io++] = ix.getX(k) + vo;
      vo += p.attributes.position.count;
      p.dispose();
    }
    merged.setIndex(new THREE.BufferAttribute(index, 1));
  }
  merged.boundingSphere = new THREE.Sphere(new THREE.Vector3(map.stage.x, 4, map.stage.z + 4), 16);
  const mat = new THREE.ShaderMaterial({
    uniforms: { uTime: envTime, uIntensity: { value: 1 } },
    vertexShader: BEAM_VS,
    fragmentShader: BEAM_FS,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    fog: false,
  });
  const mesh = new THREE.Mesh(merged, mat);
  mesh.renderOrder = 4;
  mesh.name = 'stage-beams';
  return mesh;
}

// ── spawn pads ──────────────────────────────────────────────────────────────

const PAD_VS = /* glsl */ `
attribute vec3 aPad;
varying vec2 vRel;
varying float vTeam;
void main() {
  vRel = position.xz - aPad.xy;
  vTeam = aPad.z;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const PAD_FS = /* glsl */ `
uniform vec3 uColA;
uniform vec3 uColB;
uniform float uTime;
varying vec2 vRel;
varying float vTeam;
void main() {
  float r = length(vRel);
  if (r > 1.0) discard;
  float ang = r > 1e-4 ? atan(vRel.y, vRel.x) : 0.0; // atan(0, 0) is undefined
  vec3 col = mix(uColA, uColB, vTeam);
  float pulse = 0.75 + 0.25 * sin(uTime * 2.4 + vTeam * 1.3);
  // squares, not pow(): pow() of a negative base is NaN on Metal and many mobile GPUs
  float d1 = (r - 0.78) / 0.05;
  float d2 = (r - 0.55) / 0.022;
  float ring = exp(-d1 * d1) * 1.7 * pulse;
  float inner = exp(-d2 * d2) * 0.8;
  float dash = step(0.5, fract(ang / 6.2831853 * 14.0 + uTime * 0.22)) * smoothstep(0.86, 0.885, r) * (1.0 - smoothstep(0.915, 0.94, r));
  float fill = (1.0 - smoothstep(0.0, 0.78, r)) * 0.16 * pulse;
  float a = (ring + inner + dash * 0.9 + fill) * (1.0 - smoothstep(0.96, 1.0, r));
  gl_FragColor = vec4(col * a * 1.5, 1.0);
  ${GLSL_OUTPUT}
}
`;

function createPads(map: ArenaMapDef, a: string, b: string): { mesh: THREE.Mesh; uniforms: { uColA: { value: THREE.Color }; uColB: { value: THREE.Color } } } {
  const pos: number[] = [];
  const pad: number[] = [];
  const idx: number[] = [];
  const R = 1.0;
  const add = (x: number, z: number, team: number) => {
    const o = pos.length / 3;
    for (const [dx, dz] of [
      [-R, -R],
      [R, -R],
      [R, R],
      [-R, R],
    ]) {
      pos.push(x + dx, 0.035, z + dz);
      pad.push(x, z, team);
    }
    idx.push(o, o + 2, o + 1, o, o + 3, o + 2);
  };
  for (const s of map.spawnsA) add(s.x, s.z, 0);
  for (const s of map.spawnsB) add(s.x, s.z, 1);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aPad', new THREE.Float32BufferAttribute(pad, 3));
  g.setIndex(idx);
  g.computeBoundingSphere();
  const uniforms = {
    uColA: { value: new THREE.Color(a) },
    uColB: { value: new THREE.Color(b) },
    uTime: envTime,
  };
  const mat = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: PAD_VS,
    fragmentShader: PAD_FS,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    polygonOffset: true,
    polygonOffsetFactor: -3,
    polygonOffsetUnits: -3,
    fog: false,
  });
  const mesh = new THREE.Mesh(g, mat);
  mesh.renderOrder = 1;
  mesh.name = 'spawn-pads';
  return { mesh, uniforms };
}

// ── centrepiece ─────────────────────────────────────────────────────────────

function centerpieceIce(r: number, q: QualitySettings): THREE.BufferGeometry {
  const rnd = rngFrom(3131);
  const parts: THREE.BufferGeometry[] = [];
  const top = 0.66;
  const sides = q.tier === 'low' ? 5 : 6;
  const up = new THREE.Vector3(0, 1, 0);
  const crystal = (x: number, z: number, tilt: number, ang: number, cr: number, h: number, tip: number) => {
    const g = crystalGeometry(cr, h, tip, sides, 0.85);
    const dir = new THREE.Vector3(Math.cos(ang) * Math.sin(tilt), Math.cos(tilt), Math.sin(ang) * Math.sin(tilt));
    const qq = new THREE.Quaternion().setFromUnitVectors(up, dir);
    g.applyMatrix4(new THREE.Matrix4().compose(new THREE.Vector3(x, top - 0.1, z), qq, new THREE.Vector3(1, 1, 1)));
    parts.push(g.toNonIndexed());
  };
  crystal(0, 0, 0, 0, 0.5 * (r / 2.3), 2.6, 0.75);
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * TAU + rnd() * 0.3;
    crystal(Math.cos(a) * 0.62, Math.sin(a) * 0.62, 0.2 + rnd() * 0.15, a, 0.28 + rnd() * 0.12, 1.4 + rnd() * 1.0, 0.4 + rnd() * 0.2);
  }
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * TAU + rnd() * 0.4 + 0.3;
    crystal(Math.cos(a) * 1.25, Math.sin(a) * 1.25, 0.45 + rnd() * 0.15, a, 0.14 + rnd() * 0.08, 0.5 + rnd() * 0.6, 0.22 + rnd() * 0.1);
  }
  const g = mergePlain(parts);
  if (!g) throw new Error('centerpiece');
  g.computeVertexNormals();
  return g;
}

function plinthGeometry(r: number, q: QualitySettings): THREE.BufferGeometry {
  const b = new GeoBuilder();
  const seg = det(q, 40, 20);
  b.add(new THREE.CylinderGeometry(r, r + 0.05, 0.36, seg), { color: '#8d97ad', rough: 0.6 }, tm(0, 0.18, 0));
  b.add(new THREE.TorusGeometry(r - 0.02, 0.05, 6, seg), { color: PALETTE.gold, rough: 0.3, metal: 0.8 }, tm(0, 0.36, 0, Math.PI / 2, 0, 0));
  b.add(new THREE.CylinderGeometry(r * 0.72, r * 0.76, 0.3, seg), { color: '#a9b4c9', rough: 0.55 }, tm(0, 0.51, 0));
  b.add(new THREE.CylinderGeometry(r * 0.7, r * 0.7, 0.02, seg), { color: PALETTE.snow, rough: 0.9 }, tm(0, 0.665, 0));
  b.add(new THREE.TorusGeometry(r * 0.86, 0.12, 6, seg), SNOW, tm(0, 0.37, 0, Math.PI / 2, 0, 0, 1, 1, 0.6));
  const g = b.build();
  if (!g) throw new Error('plinth');
  return g;
}

function snowflakeGeometry(radius: number): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const t = 0.07;
  for (let k = 0; k < 6; k++) {
    const a = (k / 6) * TAU;
    const m = new THREE.Matrix4().makeRotationZ(a);
    const arm = new THREE.BoxGeometry(radius, 0.1, t);
    arm.translate(radius / 2, 0, 0);
    parts.push(arm.applyMatrix4(m));
    for (const f of [0.45, 0.72]) {
      for (const s of [-1, 1]) {
        const br = new THREE.BoxGeometry(radius * (0.42 - f * 0.25), 0.06, t * 0.9);
        br.translate(radius * (0.21 - f * 0.125), 0, 0);
        br.applyMatrix4(new THREE.Matrix4().makeRotationZ(s * 0.9));
        br.translate(radius * f, 0, 0);
        parts.push(br.applyMatrix4(m));
      }
    }
    const tip = new THREE.OctahedronGeometry(0.09);
    tip.translate(radius, 0, 0);
    parts.push(tip.applyMatrix4(m));
  }
  parts.push(new THREE.CylinderGeometry(0.2, 0.2, t * 1.2, 6).rotateX(Math.PI / 2));
  const g = mergePlain(parts.map((p) => (p.index ? p.toNonIndexed() : p)));
  if (!g) throw new Error('snowflake');
  g.computeVertexNormals();
  return g;
}

// ── composer ────────────────────────────────────────────────────────────────

export function buildArenaEnvironment(map: ArenaMapDef, q: QualitySettings): ArenaEnvHandle {
  const group = new THREE.Group();
  group.name = 'arena-env';
  const handles: ArtHandle<THREE.Object3D>[] = [];
  const own = <T extends ArtHandle<THREE.Object3D>>(h: T): T => {
    handles.push(h);
    group.add(h.object);
    return h;
  };
  const teamA = TEAM_COLORS[0];
  const teamB = TEAM_COLORS[1];

  const sky = own(createSky(q));
  const ground = own(createArenaGround(map, q));
  own(createForest({ seed: 13, quality: q, inner: map.forestRing.inner, outer: map.forestRing.outer, heightAt: arenaGroundHeight }));

  const rect = map.play.kind === 'rect' ? map.play : { minX: -22, maxX: 22, minZ: -18, maxZ: 18 };
  const statics = new THREE.Group();
  statics.name = 'arena-statics';
  group.add(statics);
  const b = new GeoBuilder();
  const pools = new PoolBatch();
  const bulbs: BulbData = { positions: [], colors: [], phases: [], sizes: [] };
  const addBulbs = (d: BulbData) => {
    bulbs.positions.push(...d.positions);
    bulbs.colors.push(...d.colors);
    bulbs.phases.push(...d.phases);
    bulbs.sizes.push(...d.sizes);
  };

  // ── perimeter snow banks, posts, bunting, string lights ──
  const hx = Math.max(Math.abs(rect.minX), Math.abs(rect.maxX)) + 1.4;
  const hz = Math.max(Math.abs(rect.minZ), Math.abs(rect.maxZ)) + 1.4;
  const gapHalf = map.stage.w / 2 + 1.0;
  const samples = bankPath(hx, hz, 3.0, 0.5, gapHalf);
  b.addStamped(bankGeometry(samples, 17), null, false);
  const postEvery = 7.2;
  const posts: THREE.Vector3[] = [];
  const s0 = samples[0].s;
  const s1 = samples[samples.length - 1].s;
  const nPosts = Math.max(2, Math.round((s1 - s0 - 2.4) / postEvery) + 1);
  let si = 0;
  for (let k = 0; k < nPosts; k++) {
    const target = s0 + 1.2 + ((s1 - s0 - 2.4) * k) / (nPosts - 1);
    while (si < samples.length - 1 && samples[si + 1].s < target) si++;
    const p = samples[si];
    posts.push(new THREE.Vector3(p.x + p.nx * 0.15, 0, p.z + p.nz * 0.15));
  }
  const poleS = { color: '#6a4a2e', rough: 0.8, grain: 1 };
  const goldS = { color: PALETTE.gold, rough: 0.3, metal: 0.8 };
  for (const p of posts) {
    b.add(new THREE.CylinderGeometry(0.05, 0.06, 2.75, 6), poleS, tm(p.x, 1.375, p.z));
    b.add(new THREE.SphereGeometry(0.075, 8, 6), goldS, tm(p.x, 2.8, p.z));
    b.add(moundGeometry(0.09, 0.05, 3, 6, 0.2), SNOW, tm(p.x, 2.86, p.z));
  }
  const buntY = 2.42;
  const lightY = 2.68;
  let flagIndex = 0;
  for (let i = 0; i < posts.length - 1; i++) {
    const a = posts[i].clone().setY(buntY);
    const c = posts[i + 1].clone().setY(buntY);
    const curve = sagCurve(a, c, 0.42, 16);
    b.add(polylineTube(curve, 0.008, 3), { color: '#efe6d6', rough: 0.8 });
    const flags = buntingGeometry(curve, 0.42, flagIndex);
    if (flags) {
      flagIndex += 17;
      b.addStamped(flags, null, false);
    }
  }
  const lightPts = posts.map((p) => p.clone().setY(lightY));
  const lights = stringLightParts(lightPts, q, { sag: 0.32, spacing: 0.34, colors: FESTIVE_BULBS });
  if (lights.wire) b.addStamped(lights.wire, null, false);
  addBulbs(lights.bulbs);

  // ── stage ──
  b.addStamped(stageGeometry(map, q), null, false);
  pools.add(map.stage.x, map.stage.z + 0.6, map.stage.w * 0.42, map.stage.d * 0.45, '#ffd9a0', 0.35, 0, 1.03);
  pools.add(map.stage.x - 4, map.stage.z + map.stage.d / 2 + 2.2, 3.2, 2.2, '#ff4fd8', 0.22);
  pools.add(map.stage.x + 4, map.stage.z + map.stage.d / 2 + 2.2, 3.2, 2.2, '#3fe8ff', 0.22);

  // ── forts, ice-block snow, candy-cane pillars, gift piles ──
  map.forts.forEach((f, i) => b.addStamped(snowFortGeometry(f.hw, f.hd, 400 + i), tm(f.x, 0, f.z, 0, f.rot, 0), false));
  const iceParts: THREE.BufferGeometry[] = [];
  map.iceBlocks.forEach((k, i) => {
    const parts = iceBlockParts(k.half, 500 + i);
    const m = tm(k.x, 0, k.z, 0, k.rot, 0);
    parts.ice.applyMatrix4(m);
    iceParts.push(parts.ice);
    b.addStamped(parts.snow, m, false);
  });
  const cane = candyCaneGeometry(3.6, 0.35);
  for (const p of map.pillars) b.addStamped(cane, tm(p.x, 0, p.z, 0, p.x < 0 ? Math.PI : 0, 0));
  cane.dispose();
  map.giftPiles.forEach((g, i) => b.addStamped(giftPileGeometry(600 + i, g.r), tm(g.x, 0, g.z, 0, i * 1.3, 0), false));

  // ── lamps outside the banks ──
  const lamp = lampPostKit(q, { wreath: true, seed: 8 });
  const lampSpots: [number, number][] = [
    [-(hx + 1.5), -(hz + 1.6)],
    [hx + 1.5, -(hz + 1.6)],
    [-(hx + 1.5), hz + 1.6],
    [hx + 1.5, hz + 1.6],
    [0, hz + 2.2],
    [-(gapHalf + 0.8), map.stage.z + 0.9],
    [gapHalf + 0.8, map.stage.z + 0.9],
  ];
  for (const [x, z] of lampSpots) {
    b.addStamped(lamp.geometry, tm(x, 0, z, 0, Math.atan2(-x, -z), 0));
    for (const p of lamp.pools) pools.add(x + p.x, z + p.z, p.rx, p.rz, p.color, p.intensity);
  }
  lamp.geometry.dispose();

  // ── centrepiece plinth (uber) ──
  const cp = map.centerpiece;
  b.addStamped(plinthGeometry(cp.r, q), tm(cp.x, 0, cp.z), false);
  {
    const ring: THREE.Vector3[] = [];
    const n = 28;
    for (let i = 0; i <= n; i++) {
      const a = (i / n) * TAU;
      ring.push(new THREE.Vector3(cp.x + Math.cos(a) * (cp.r - 0.02), 0.4, cp.z + Math.sin(a) * (cp.r - 0.02)));
    }
    const parts = stringLightParts(ring, q, { sag: 0.0, spacing: 0.45, size: 0.11, colors: ['#bff3ff', '#ffffff', '#7fdcff'] });
    addBulbs(parts.bulbs);
    parts.wire?.dispose();
  }
  pools.add(cp.x, cp.z, cp.r + 2.4, cp.r + 2.4, PALETTE.auroraTeal, 0.42);

  // merged static mesh
  const staticGeo = b.build();
  if (staticGeo) {
    const mesh = new THREE.Mesh(staticGeo, getSharedUberMaterial());
    mesh.castShadow = q.shadows;
    mesh.receiveShadow = q.shadows;
    mesh.name = 'arena-props';
    statics.add(mesh);
  }

  // ice blocks (one mesh)
  const iceGeo = mergePlain(iceParts);
  if (iceGeo) {
    const iceMat = createIceMaterial(q, {
      physical: false,
      flat: false,
      roughness: 0.12,
      emissiveIntensity: 0.55,
      map: getIceBlockTexture(),
      emissiveMap: getIceBlockTexture(),
      color: '#ffffff',
      rim: 0.6,
    });
    const ice = new THREE.Mesh(iceGeo, iceMat);
    ice.castShadow = q.shadows;
    ice.receiveShadow = q.shadows;
    ice.name = 'arena-ice-blocks';
    statics.add(ice);
  }

  // centrepiece crystals + rotating snowflake + sparkles
  const crystalMat = createIceMaterial(q, { color: PALETTE.ice, emissive: PALETTE.iceDeep, emissiveIntensity: 0.65, rim: 1.1 });
  const crystals = new THREE.Mesh(centerpieceIce(cp.r, q), crystalMat);
  crystals.position.set(cp.x, 0, cp.z);
  crystals.castShadow = q.shadows;
  crystals.name = 'centerpiece-crystals';
  statics.add(crystals);
  const flakeMat = new THREE.MeshStandardMaterial({
    color: '#e6f8ff',
    emissive: new THREE.Color('#7fdcff'),
    emissiveIntensity: 1.7,
    roughness: 0.25,
    metalness: 0.1,
    flatShading: true,
  });
  const flake = new THREE.Mesh(snowflakeGeometry(0.95), flakeMat);
  flake.position.set(cp.x, 4.75, cp.z);
  flake.name = 'centerpiece-snowflake';
  statics.add(flake);
  const sparkles = createEmitter({
    count: Math.max(12, Math.round(40 * q.particles)),
    seed: rngFrom(717),
    origin: new THREE.Vector3(cp.x, 0.7, cp.z),
    spawnRadius: 1.7,
    life: [3, 6],
    rise: [0.2, 0.55],
    spread: 0.08,
    wind: [0, 0],
    swirl: 0.4,
    size: [0.1, 0.03],
    color0: new THREE.Color(0.55, 0.95, 1.0),
    color1: new THREE.Color(0.85, 0.9, 1.0),
    intensity: 3,
    opacity: 1,
    additive: true,
    shape: 'soft',
    fadeIn: 0.15,
    fadeOut: 0.5,
  });
  statics.add(sparkles.points);

  // ── LED scoreboard ──
  const { canvas, ctx } = makeCanvas(1024, 512);
  let board: ScoreboardData = { left: null, right: null, timeLeftMs: null, label: 'Winter Festival' };
  let boardKey = '';
  const boardTex = canvasTexture(canvas, true, 8);
  boardTex.generateMipmaps = true;
  const redrawBoard = (force: boolean) => {
    const key = scoreKey(board);
    if (!force && key === boardKey) return;
    boardKey = key;
    drawScoreboard(ctx, board);
    boardTex.needsUpdate = true;
  };
  redrawBoard(true);
  whenFontReady(() => redrawBoard(true));
  const ledMat = new THREE.ShaderMaterial({
    uniforms: { uMap: { value: boardTex }, uDots: { value: new THREE.Vector2(256, 128) }, uBright: { value: 2.3 } },
    vertexShader: LED_VS,
    fragmentShader: LED_FS,
    fog: false,
  });
  const tz = map.stage.z - map.stage.d / 2 + 0.55;
  const led = new THREE.Mesh(new THREE.PlaneGeometry(9.6, 4.8), ledMat);
  led.position.set(map.stage.x, 4.95, tz + 0.095);
  led.name = 'scoreboard';
  statics.add(led);

  // stage beams
  const beams = createBeams(map, q);
  statics.add(beams);

  // spawn pads + team banners
  const pads = createPads(map, teamA, teamB);
  statics.add(pads.mesh);
  const avgZ = (pts: { z: number }[]) => pts.reduce((s, p) => s + p.z, 0) / Math.max(1, pts.length);
  const banners: { obj: THREE.Object3D; team: 0 | 1 }[] = [];
  for (const [team, sideX, zc] of [
    [0, -(hx + 0.8), avgZ(map.spawnsA)],
    [1, hx + 0.8, avgZ(map.spawnsB)],
  ] as [0 | 1, number, number][]) {
    for (const dz of [-7, 7]) {
      const obj = createBanner(team === 0 ? teamA : teamB);
      obj.position.set(sideX, 0, zc + dz);
      obj.rotation.y = sideX < 0 ? Math.PI / 2 : -Math.PI / 2;
      obj.traverse((o) => {
        o.castShadow = o.castShadow && q.shadows;
      });
      statics.add(obj);
      banners.push({ obj, team });
    }
  }
  let colA = teamA as string;
  let colB = teamB as string | null;

  // bulbs + pools
  const bulbMat = createBulbMaterial();
  if (bulbs.positions.length > 0) statics.add(createBulbPoints(bulbs, bulbMat));
  const poolMesh = pools.build(getSharedPoolMaterial());
  if (poolMesh) statics.add(poolMesh);

  const snowfall = own(createSnowfall(q));

  return {
    object: group,
    sky,
    snowfall,
    setScoreboard(d: ScoreboardData) {
      board = d;
      redrawBoard(false);
    },
    setTeamColors(a: string, bcol: string | null) {
      if (a === colA && bcol === colB) return;
      colA = a;
      colB = bcol;
      ground.setTeamColors(a, bcol);
      pads.uniforms.uColA.value.set(a);
      pads.uniforms.uColB.value.set(bcol ?? NEUTRAL);
      for (const bn of banners) {
        const set = bn.obj.userData.setColor as ((c: string) => void) | undefined;
        set?.(bn.team === 0 ? a : (bcol ?? NEUTRAL));
      }
    },
    update(dt: number, elapsed: number) {
      setEnvTime(elapsed);
      for (const h of handles) h.update?.(dt, elapsed);
      flake.rotation.y = elapsed * 0.35;
      flake.rotation.z = Math.sin(elapsed * 0.5) * 0.12;
      flake.position.y = 4.75 + Math.sin(elapsed * 0.8) * 0.12;
      flakeMat.emissiveIntensity = 1.6 + 0.25 * Math.sin(elapsed * 1.3);
    },
    dispose() {
      for (const h of handles) h.dispose?.();
      disposeOwned(statics);
    },
  };
}
