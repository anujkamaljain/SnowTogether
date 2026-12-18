/**
 * Props. Every prop is built as a vertex-coloured "kit" geometry for the shared
 * uber material so environments can merge many props into one draw call; the
 * public create*() helpers wrap those kits into standalone objects.
 */
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { type ArtHandle, type QualitySettings, PALETTE } from '../common';
import { createIceMaterial, getSharedPoolMaterial, getSharedUberMaterial } from './materials';
import { type BulbData, createBulbMaterial, createBulbPoints } from './particles';
import {
  GeoBuilder,
  PoolBatch,
  type Rng,
  type Surf,
  TAU,
  blobGeometry,
  canvasTexture,
  clamp,
  cylinderBetween,
  disposeOwned,
  drawSnowflake,
  fitText,
  lerp,
  makeCanvas,
  markShared,
  moundGeometry,
  noise3,
  paint,
  pick,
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

export interface PoolSpec {
  x: number;
  z: number;
  rx: number;
  rz: number;
  color: THREE.ColorRepresentation;
  intensity: number;
  rot?: number;
}

export interface PropKit {
  geometry: THREE.BufferGeometry;
  pools: PoolSpec[];
}

export const det = (q: QualitySettings, n: number, min = 3): number => Math.max(min, Math.round(n * q.detail));

export const SNOW: Surf = { color: PALETTE.snow, rough: 0.9 };
export const SNOW_SHADE: Surf = { color: '#dfe7fb', rough: 0.92 };
const IRON: Surf = { color: '#1d2729', rough: 0.45, metal: 0.65 };
const IRON_HI: Surf = { color: '#2c3b3e', rough: 0.38, metal: 0.7 };
const COAL: Surf = { color: '#141416', rough: 0.55 };

const _m = new THREE.Matrix4();
/** Apply a local transform to `g` (returns g). */
function local(g: THREE.BufferGeometry, m: THREE.Matrix4): THREE.BufferGeometry {
  g.applyMatrix4(m);
  return g;
}

function lumpySphere(r: number, seg: number, seed: number, amp: number): THREE.BufferGeometry {
  const g = new THREE.SphereGeometry(r, seg, Math.max(6, Math.round(seg * 0.75)));
  const p = g.attributes.position as THREE.BufferAttribute;
  const v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    const n = noise3(v.x * 4 + seed, v.y * 4, v.z * 4 - seed, seed) - 0.5;
    v.multiplyScalar(1 + (n * 2 * amp) / r);
    p.setXYZ(i, v.x, v.y, v.z);
  }
  g.computeVertexNormals();
  return g;
}

// ── wreath ──────────────────────────────────────────────────────────────────

/** Evergreen wreath with berries and a bow, facing +Z, transformed by `m`. */
export function addWreath(b: GeoBuilder, m: THREE.Matrix4, radius = 0.22, seed = 1, bow = '#d7263d'): void {
  const rnd = rngFrom(seed);
  const ring = new THREE.TorusGeometry(radius, radius * 0.32, 6, 18);
  const ringG = stamp(ring, { color: '#1f5a38', rough: 0.85, jitter: 0.18 }, rnd);
  paint(ringG, (p, _n, c) => {
    const k = noise3(p.x * 18, p.y * 18, p.z * 18, seed) * 0.5 + 0.75;
    c.multiplyScalar(k);
  });
  b.addStamped(ringG, m, false);
  for (let i = 0; i < 10; i++) {
    const a = rnd() * TAU;
    if (Math.sin(a) < -0.75) continue;
    const rr = radius + (rnd() - 0.5) * radius * 0.35;
    b.add(new THREE.SphereGeometry(radius * 0.09, 6, 4), { color: '#c8102e', rough: 0.35, emit: 0.15 }, _m.multiplyMatrices(m, tm(Math.cos(a) * rr, Math.sin(a) * rr, radius * 0.27)).clone());
  }
  for (let i = 0; i < 3; i++) {
    const a = 0.6 + i * 0.9 + rnd() * 0.3;
    b.add(new THREE.SphereGeometry(radius * 0.11, 6, 5), { color: '#6b4426', rough: 0.9 }, _m.multiplyMatrices(m, tm(Math.cos(a) * radius, Math.sin(a) * radius, radius * 0.2, 0, 0, 0, 0.8, 1.3, 0.8)).clone());
  }
  const bowS: Surf = { color: bow, rough: 0.5 };
  b.add(new THREE.SphereGeometry(radius * 0.22, 8, 6), bowS, _m.multiplyMatrices(m, tm(-radius * 0.22, -radius, radius * 0.3, 0, 0, 0.5, 1.2, 0.7, 0.45)).clone());
  b.add(new THREE.SphereGeometry(radius * 0.22, 8, 6), bowS, _m.multiplyMatrices(m, tm(radius * 0.22, -radius, radius * 0.3, 0, 0, -0.5, 1.2, 0.7, 0.45)).clone());
  b.add(new THREE.BoxGeometry(radius * 0.12, radius * 0.5, radius * 0.04), bowS, _m.multiplyMatrices(m, tm(-radius * 0.1, -radius * 1.3, radius * 0.3, 0, 0, -0.25)).clone());
  b.add(new THREE.BoxGeometry(radius * 0.12, radius * 0.5, radius * 0.04), bowS, _m.multiplyMatrices(m, tm(radius * 0.1, -radius * 1.3, radius * 0.3, 0, 0, 0.25)).clone());
}

// ── lamp post ───────────────────────────────────────────────────────────────

export function lampPostKit(q: QualitySettings, opts: { wreath?: boolean; seed?: number } = {}): PropKit {
  const b = new GeoBuilder();
  const seg = det(q, 10, 6);
  const seed = opts.seed ?? 3;
  b.add(new THREE.CylinderGeometry(0.15, 0.2, 0.24, seg), IRON, tm(0, 0.12, 0));
  b.add(new THREE.CylinderGeometry(0.1, 0.14, 0.16, seg), IRON_HI, tm(0, 0.32, 0));
  b.add(new THREE.CylinderGeometry(0.042, 0.058, 2.18, seg), IRON, tm(0, 0.4 + 1.09, 0));
  b.add(new THREE.TorusGeometry(0.064, 0.018, 5, seg), IRON_HI, tm(0, 0.62, 0, Math.PI / 2));
  b.add(new THREE.TorusGeometry(0.056, 0.016, 5, seg), IRON_HI, tm(0, 1.95, 0, Math.PI / 2));
  // scroll brackets under the lantern
  for (let k = 0; k < 4; k++) {
    const a = (k / 4) * TAU + Math.PI / 4;
    const pts: THREE.Vector3[] = [];
    for (let i = 0; i <= 6; i++) {
      const t = i / 6;
      const r = 0.05 + 0.1 * Math.sin(t * Math.PI * 0.5);
      pts.push(new THREE.Vector3(Math.cos(a) * r, 2.38 + t * 0.2 + Math.sin(t * Math.PI) * 0.03, Math.sin(a) * r));
    }
    b.add(polylineTube(pts, 0.012, 4), IRON_HI);
  }
  b.add(new THREE.CylinderGeometry(0.1, 0.05, 0.1, seg), IRON_HI, tm(0, 2.56, 0));
  const ly0 = 2.62;
  const ly1 = 2.98;
  b.add(new THREE.BoxGeometry(0.3, 0.035, 0.3), IRON, tm(0, ly0, 0));
  for (const [x, z] of [
    [-0.13, -0.13],
    [0.13, -0.13],
    [0.13, 0.13],
    [-0.13, 0.13],
  ] as [number, number][]) {
    b.add(new THREE.BoxGeometry(0.026, ly1 - ly0, 0.026), IRON, tm(x, (ly0 + ly1) / 2, z));
  }
  b.add(new THREE.BoxGeometry(0.235, ly1 - ly0 - 0.02, 0.235), { color: '#ffc27a', emit: 2.1, rough: 0.2 }, tm(0, (ly0 + ly1) / 2, 0));
  b.add(new THREE.SphereGeometry(0.055, 8, 6), { color: '#fff0c8', emit: 7 }, tm(0, (ly0 + ly1) / 2 - 0.02, 0));
  b.add(new THREE.BoxGeometry(0.32, 0.03, 0.32), IRON, tm(0, ly1 + 0.01, 0));
  b.add(new THREE.ConeGeometry(0.25, 0.2, 4, 1), IRON, tm(0, ly1 + 0.12, 0, 0, Math.PI / 4));
  b.add(new THREE.SphereGeometry(0.032, 8, 6), IRON_HI, tm(0, ly1 + 0.27, 0));
  b.add(moundGeometry(0.17, 0.07, seed, 8, 0.2), SNOW, tm(0, ly1 + 0.15, 0));
  b.add(moundGeometry(0.28, 0.12, seed + 1, 8, 0.3), SNOW, tm(0, 0, 0));
  if (opts.wreath) addWreath(b, tm(0, 2.12, 0.06, 0, 0, 0, 0.62), 0.2, seed, '#d7263d');
  const geometry = b.build();
  if (!geometry) throw new Error('lamp kit');
  return { geometry, pools: [{ x: 0, z: 0, rx: 3.5, rz: 3.5, color: PALETTE.windowGlow, intensity: 0.5 }] };
}

export function createLampPost(q: QualitySettings): ArtHandle<THREE.Group> {
  const kit = lampPostKit(q, { wreath: false });
  const group = new THREE.Group();
  group.name = 'lamp-post';
  const mesh = new THREE.Mesh(kit.geometry, getSharedUberMaterial());
  mesh.castShadow = q.shadows;
  mesh.receiveShadow = q.shadows;
  group.add(mesh);
  const pools = new PoolBatch();
  for (const p of kit.pools) pools.add(p.x, p.z, p.rx, p.rz, p.color, p.intensity);
  const pm = pools.build(getSharedPoolMaterial());
  if (pm) group.add(pm);
  return { object: group, dispose: () => disposeOwned(group) };
}

// ── snowman ─────────────────────────────────────────────────────────────────

export function snowmanGeometry(seed: number, q: QualitySettings): THREE.BufferGeometry {
  const rnd = rngFrom(seed);
  const b = new GeoBuilder();
  const seg = det(q, 18, 8);
  const body: Surf = { color: PALETTE.snow, rough: 0.92 };
  b.add(lumpySphere(0.44, seg, seed, 0.025), body, tm(0, 0.36, 0, 0, 0, 0, 1, 0.88, 1));
  b.add(lumpySphere(0.32, seg, seed + 1, 0.02), body, tm(0, 0.98, 0, 0, 0, 0, 1, 0.92, 1));
  b.add(lumpySphere(0.23, seg, seed + 2, 0.012), body, tm(0, 1.44, 0, 0, 0, 0, 1, 0.95, 1));
  b.add(moundGeometry(0.66, 0.15, seed, 10, 0.3), SNOW_SHADE);
  // face
  const headY = 1.44;
  for (const s of [-1, 1]) b.add(new THREE.SphereGeometry(0.027, 6, 5), COAL, tm(s * 0.075, headY + 0.06, 0.2));
  for (let i = 0; i < 5; i++) {
    const t = (i - 2) / 2;
    b.add(new THREE.SphereGeometry(0.016, 5, 4), COAL, tm(t * 0.075, headY - 0.085 + Math.abs(t) * 0.03, 0.205 - Math.abs(t) * 0.02));
  }
  b.add(new THREE.ConeGeometry(0.032, 0.2, 7), { color: '#ff7a1a', rough: 0.6 }, tm(0, headY - 0.005, 0.3, Math.PI / 2 - 0.08));
  // buttons
  for (let i = 0; i < 3; i++) {
    const y = 0.86 + i * 0.12;
    const dz = Math.sqrt(Math.max(0, 0.32 * 0.32 - (y - 0.98) * (y - 0.98) / (0.92 * 0.92)));
    b.add(new THREE.SphereGeometry(0.03, 6, 5), COAL, tm(0, y, dz + 0.005));
  }
  // stick arms with twig fingers
  const stick: Surf = { color: '#4a2f1c', rough: 0.9 };
  for (const s of [-1, 1]) {
    const lift = 0.25 + rnd() * 0.3;
    const a = new THREE.Vector3(s * 0.26, 1.05, 0.02);
    const e = new THREE.Vector3(s * 0.82, 1.05 + lift, 0.1 * rnd());
    b.add(cylinderBetween(a, e, 0.018, 0.011, 5), stick);
    const mid = a.clone().lerp(e, 0.72);
    b.add(cylinderBetween(mid, mid.clone().add(new THREE.Vector3(s * 0.1, 0.14, 0.02)), 0.009, 0.005, 4), stick);
    b.add(cylinderBetween(e, e.clone().add(new THREE.Vector3(s * 0.12, 0.06, 0)), 0.009, 0.005, 4), stick);
    b.add(cylinderBetween(e, e.clone().add(new THREE.Vector3(s * 0.06, 0.12, 0.02)), 0.009, 0.005, 4), stick);
  }
  // scarf
  const scarfCols = ['#d7263d', '#1e8449', '#2e86de', '#f2b632', '#8e44ad'];
  const scarf: Surf = { color: pick(rnd, scarfCols), rough: 0.9 };
  const stripe: Surf = { color: PALETTE.candyWhite, rough: 0.9 };
  b.add(new THREE.TorusGeometry(0.2, 0.055, 6, seg), scarf, tm(0, 1.24, 0, Math.PI / 2, 0, 0, 1, 1, 0.8));
  const tailX = -0.12;
  b.add(new THREE.BoxGeometry(0.11, 0.34, 0.035, 1, 3, 1), scarf, tm(tailX, 1.05, 0.29, -0.25, 0, 0.12));
  b.add(new THREE.BoxGeometry(0.113, 0.03, 0.04), stripe, tm(tailX - 0.02, 0.93, 0.32, -0.25, 0, 0.12));
  b.add(new THREE.BoxGeometry(0.113, 0.03, 0.04), stripe, tm(tailX - 0.01, 0.98, 0.31, -0.25, 0, 0.12));
  // hat variants
  const hat = Math.floor(rnd() * 3);
  const topY = headY + 0.2;
  if (hat === 0) {
    const black: Surf = { color: '#16161b', rough: 0.55 };
    b.add(new THREE.CylinderGeometry(0.21, 0.21, 0.02, seg), black, tm(0, topY, 0, -0.1));
    b.add(new THREE.CylinderGeometry(0.135, 0.14, 0.26, seg), black, tm(0, topY + 0.13, -0.013, -0.1));
    b.add(new THREE.CylinderGeometry(0.142, 0.142, 0.05, seg), { color: '#c0283a', rough: 0.5 }, tm(0, topY + 0.04, -0.004, -0.1));
    b.add(moundGeometry(0.12, 0.04, seed + 4, 8, 0.2), SNOW, tm(0, topY + 0.26, -0.026, -0.1));
  } else if (hat === 1) {
    const knit: Surf = { color: pick(rnd, ['#2e86de', '#c0283a', '#1e8449']), rough: 0.95 };
    b.add(new THREE.SphereGeometry(0.2, seg, 8, 0, TAU, 0, Math.PI / 2), knit, tm(0, topY - 0.07, 0, -0.15, 0, 0, 1, 0.95, 1));
    b.add(new THREE.TorusGeometry(0.19, 0.035, 6, seg), { color: PALETTE.candyWhite, rough: 0.95 }, tm(0, topY - 0.06, 0, Math.PI / 2 - 0.15));
    b.add(lumpySphere(0.065, 8, seed + 5, 0.01), { color: PALETTE.candyWhite, rough: 0.95 }, tm(0, topY + 0.14, -0.03));
  } else {
    const tin: Surf = { color: '#8a96a3', rough: 0.35, metal: 0.8 };
    b.add(new THREE.CylinderGeometry(0.12, 0.17, 0.2, seg, 1, false), tin, tm(0.02, topY + 0.06, 0, -0.12, 0, 0.18));
    b.add(new THREE.TorusGeometry(0.17, 0.012, 4, seg), tin, tm(0.0, topY - 0.04, 0.01, Math.PI / 2 - 0.12, 0, 0.18));
    b.add(moundGeometry(0.11, 0.035, seed + 6, 8, 0.2), SNOW, tm(0.04, topY + 0.16, -0.01, -0.12, 0, 0.18));
  }
  const g = b.build();
  if (!g) throw new Error('snowman');
  return g;
}

export function createSnowman(seed: number, q: QualitySettings): ArtHandle<THREE.Group> {
  const group = new THREE.Group();
  group.name = 'snowman';
  const mesh = new THREE.Mesh(snowmanGeometry(seed, q), getSharedUberMaterial());
  mesh.castShadow = q.shadows;
  mesh.receiveShadow = q.shadows;
  group.add(mesh);
  return { object: group, dispose: () => disposeOwned(group) };
}

// ── rock ────────────────────────────────────────────────────────────────────

export function rockGeometry(seed: number, radius: number, detail = 2): THREE.BufferGeometry {
  const g = blobGeometry(seed, detail, 0.24);
  g.scale(radius, radius * 0.62, radius * 0.92);
  g.translate(0, radius * 0.62 * 0.42, 0);
  g.computeVertexNormals();
  // snow cushion on the top: push upward-facing vertices up a little
  const p = g.attributes.position as THREE.BufferAttribute;
  const n = g.attributes.normal as THREE.BufferAttribute;
  for (let i = 0; i < p.count; i++) {
    const ny = n.getY(i);
    const k = smoothstep(0.35, 0.85, ny + (noise3(p.getX(i) * 3, 0, p.getZ(i) * 3, seed) - 0.5) * 0.4);
    p.setY(i, p.getY(i) + k * radius * 0.12);
  }
  g.computeVertexNormals();
  stamp(g, { color: PALETTE.stone, rough: 0.86 });
  const stone = new THREE.Color(PALETTE.stone);
  const dark = new THREE.Color('#4d5466');
  const snow = new THREE.Color(PALETTE.snow);
  paint(g, (pp, nn, c) => {
    const v = noise3(pp.x * 2.2 + seed, pp.y * 2.2, pp.z * 2.2, seed + 1);
    c.copy(stone).lerp(dark, clamp(v * 1.2 - 0.2, 0, 1));
    const s = smoothstep(0.38, 0.62, nn.y + (noise3(pp.x * 4, pp.y * 4, pp.z * 4, seed + 2) - 0.5) * 0.45);
    c.lerp(snow, s);
    c.multiplyScalar(0.75 + 0.25 * smoothstep(0, radius * 0.4, pp.y));
  });
  return g;
}

export function createRock(seed: number, radius: number): THREE.Object3D {
  const mesh = new THREE.Mesh(rockGeometry(seed, radius), getSharedUberMaterial());
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.name = 'rock';
  return mesh;
}

// ── string lights ───────────────────────────────────────────────────────────

export interface StringLightOptions {
  /** droop at mid-span in metres (default 6 % of each span, max 0.9 m) */
  sag?: number;
  /** bulb colours (sRGB hex), cycled along the string */
  colors?: string[];
  /** bulb spacing in metres (default 0.3, sparser on low density) */
  spacing?: number;
  /** glow sprite size in metres (default 0.13) */
  size?: number;
  /** HDR brightness of the bulbs (default 2.4) */
  brightness?: number;
}

export const FESTIVE_BULBS = ['#ffd08a', '#ff3048', '#3dff7a', '#ffbf2e', '#4d9cff', '#ff5ccf'];

export interface StringLightParts {
  wire: THREE.BufferGeometry | null;
  bulbs: BulbData;
}

/** Catenary wire geometry (uber) + bulb sprite data for a polyline of hang points. */
export function stringLightParts(points: THREE.Vector3[], q: QualitySettings, opts: StringLightOptions = {}): StringLightParts {
  const colors = (opts.colors && opts.colors.length > 0 ? opts.colors : FESTIVE_BULBS).map((h) => new THREE.Color(h));
  const spacing = (opts.spacing ?? 0.3) / Math.sqrt(clamp(q.density, 0.3, 1));
  const size = opts.size ?? 0.13;
  const bright = opts.brightness ?? 2.4;
  const rnd = rngFrom(points.length * 131 + Math.round((points[0]?.x ?? 0) * 17));
  const wirePts: THREE.Vector3[] = [];
  const bulbs: BulbData = { positions: [], colors: [], phases: [], sizes: [] };
  let ci = 0;
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i];
    const c = points[i + 1];
    const span = a.distanceTo(c);
    if (span < 1e-3) continue;
    const sag = opts.sag ?? clamp(span * 0.06, 0.04, 0.9);
    const segs = Math.max(4, Math.ceil(span / 0.25));
    const curve = sagCurve(a, c, sag, segs);
    if (wirePts.length > 0) curve.shift();
    wirePts.push(...curve);
    const nb = Math.max(1, Math.floor(span / spacing));
    for (let k = 0; k < nb; k++) {
      const t = (k + 0.5) / nb;
      const p = new THREE.Vector3().lerpVectors(a, c, t);
      p.y -= sag * 4 * t * (1 - t) + 0.035;
      bulbs.positions.push(p.x, p.y, p.z);
      const col = colors[ci % colors.length];
      ci++;
      const v = 0.85 + rnd() * 0.3;
      bulbs.colors.push(col.r * bright * v, col.g * bright * v, col.b * bright * v);
      bulbs.phases.push(rnd());
      bulbs.sizes.push(size * (0.85 + rnd() * 0.3));
    }
  }
  const wire = wirePts.length > 1 ? stamp(polylineTube(wirePts, 0.009, 3), { color: '#15201a', rough: 0.6 }) : null;
  return { wire, bulbs };
}

export function createStringLights(
  points: THREE.Vector3[],
  q: QualitySettings,
  opts: StringLightOptions = {},
): ArtHandle<THREE.Group> & { setBrightness(v: number): void } {
  const group = new THREE.Group();
  group.name = 'string-lights';
  const parts = stringLightParts(points, q, opts);
  if (parts.wire) {
    const wire = new THREE.Mesh(parts.wire, getSharedUberMaterial());
    wire.name = 'wire';
    group.add(wire);
  }
  const mat = createBulbMaterial();
  if (parts.bulbs.positions.length > 0) group.add(createBulbPoints(parts.bulbs, mat));
  return {
    object: group,
    setBrightness(v: number) {
      mat.uniforms.uIntensity.value = v;
    },
    update(_dt: number, elapsed: number) {
      setEnvTime(elapsed);
    },
    dispose() {
      disposeOwned(group);
      mat.dispose();
    },
  };
}

// ── fence ───────────────────────────────────────────────────────────────────

/** Rustic snowy rail fence along local X, centred, `length` metres. */
export function fenceGeometry(length: number, seed: number): THREE.BufferGeometry {
  const rnd = rngFrom(seed);
  const b = new GeoBuilder();
  const wood = (k: number): Surf => ({ color: new THREE.Color('#6e4b2e').multiplyScalar(k), rough: 0.85, grain: 1 });
  const n = Math.max(2, Math.round(length / 1.6) + 1);
  const xs: number[] = [];
  const hs: number[] = [];
  for (let i = 0; i < n; i++) {
    const x = -length / 2 + (i * length) / (n - 1);
    const h = 1.0 + rnd() * 0.12;
    xs.push(x);
    hs.push(h);
    const post = plank(0.1, h, 0.1, 'y');
    b.add(post, wood(0.85 + rnd() * 0.3), tm(x, h / 2 - 0.05, 0, (rnd() - 0.5) * 0.06, rnd() * 0.5, (rnd() - 0.5) * 0.06));
    b.add(moundGeometry(0.085, 0.05, seed + i, 6, 0.2), SNOW, tm(x, h - 0.04, 0));
    b.add(moundGeometry(0.2, 0.1, seed + i * 3, 6, 0.3), SNOW, tm(x, 0, 0));
  }
  for (let i = 0; i < n - 1; i++) {
    const x0 = xs[i];
    const x1 = xs[i + 1];
    const len = x1 - x0 + 0.12;
    for (const [y, th] of [
      [0.42, 0.07],
      [0.8, 0.075],
    ] as [number, number][]) {
      const yy = y + (rnd() - 0.5) * 0.05;
      const rail = plank(len, th, 0.05, 'x');
      b.add(rail, wood(0.8 + rnd() * 0.35), tm((x0 + x1) / 2, yy, 0.06, 0, 0, (rnd() - 0.5) * 0.05));
      b.add(pillowGeometry(len * 0.94, 0.06, 0.035, { round: 0.03, step: 0.25, seed: seed + i }), SNOW, tm((x0 + x1) / 2, yy + th / 2 - 0.004, 0.06));
    }
  }
  b.add(moundGeometry(1, 0.13, seed + 99, 12, 0.35), SNOW_SHADE, tm(0, 0, 0.05, 0, 0, 0, length * 0.5, 1, 0.5));
  const g = b.build();
  if (!g) throw new Error('fence');
  return g;
}

export function createFence(length: number, seed: number): THREE.Object3D {
  const mesh = new THREE.Mesh(fenceGeometry(length, seed), getSharedUberMaterial());
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.name = 'fence';
  return mesh;
}

// ── sled ────────────────────────────────────────────────────────────────────

export function sledGeometry(): THREE.BufferGeometry {
  const b = new GeoBuilder();
  const runner: Surf = { color: '#b3202f', rough: 0.4, metal: 0.35 };
  const wood: Surf = { color: '#a8743f', rough: 0.75, grain: 1 };
  for (const s of [-1, 1]) {
    const x = s * 0.21;
    const pts: THREE.Vector3[] = [];
    pts.push(new THREE.Vector3(x, 0.03, -0.55));
    for (let i = 0; i <= 8; i++) pts.push(new THREE.Vector3(x, 0.02, -0.45 + i * 0.1));
    for (let i = 1; i <= 8; i++) {
      const a = -Math.PI / 2 + (i / 8) * Math.PI * 1.15;
      pts.push(new THREE.Vector3(x, 0.13 + Math.sin(a) * 0.11, 0.35 + Math.cos(a) * 0.12));
    }
    b.add(polylineTube(pts, 0.016, 5), runner);
    for (const z of [-0.4, -0.05, 0.28]) {
      b.add(cylinderBetween(new THREE.Vector3(x, 0.03, z), new THREE.Vector3(x, 0.19, z), 0.014, 0.014, 5), runner);
    }
  }
  for (const z of [-0.38, 0.22]) b.add(plank(0.5, 0.03, 0.05, 'x'), wood, tm(0, 0.19, z));
  for (const x of [-0.16, 0, 0.16]) b.add(plank(0.12, 0.024, 0.92, 'z'), { ...wood, color: new THREE.Color('#a8743f').multiplyScalar(0.85 + Math.abs(x)) }, tm(x, 0.215, -0.08));
  const rope: Surf = { color: '#d8c49a', rough: 0.95 };
  const rp: THREE.Vector3[] = [];
  for (let i = 0; i <= 10; i++) {
    const t = i / 10;
    rp.push(new THREE.Vector3(Math.sin(t * Math.PI) * 0.22 - 0.0, 0.24 - Math.sin(t * Math.PI) * 0.21, 0.42 + Math.sin(t * Math.PI) * 0.25));
  }
  rp.forEach((p, i) => {
    p.x = lerp(-0.21, 0.21, i / 10);
  });
  b.add(polylineTube(rp, 0.008, 4), rope);
  b.add(pillowGeometry(0.4, 0.42, 0.04, { round: 0.06, step: 0.12, seed: 5 }), SNOW, tm(0.02, 0.227, -0.32));
  const g = b.build();
  if (!g) throw new Error('sled');
  return g;
}

export function createSled(): THREE.Object3D {
  const mesh = new THREE.Mesh(sledGeometry(), getSharedUberMaterial());
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.name = 'sled';
  return mesh;
}

// ── ice block ───────────────────────────────────────────────────────────────

let iceBlockTex: THREE.CanvasTexture | null = null;
/** Frosty ice-block face texture (frost border, inner cracks, bubbles). */
export function getIceBlockTexture(): THREE.Texture {
  if (iceBlockTex) return iceBlockTex;
  const S = 256;
  const { canvas, ctx } = makeCanvas(S, S);
  const rnd = rngFrom(606);
  ctx.fillStyle = '#8cc4ec';
  ctx.fillRect(0, 0, S, S);
  const g = ctx.createRadialGradient(S / 2, S / 2, S * 0.2, S / 2, S / 2, S * 0.72);
  g.addColorStop(0, 'rgba(60,120,190,0.35)');
  g.addColorStop(0.7, 'rgba(200,232,255,0.15)');
  g.addColorStop(1, 'rgba(240,250,255,0.9)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, S, S);
  for (let i = 0; i < 6; i++) {
    ctx.strokeStyle = `rgba(240,250,255,${0.25 + rnd() * 0.35})`;
    ctx.lineWidth = 0.8 + rnd() * 1.4;
    ctx.beginPath();
    let x = rnd() * S;
    let y = rnd() * S;
    let a = rnd() * TAU;
    ctx.moveTo(x, y);
    for (let k = 0; k < 9; k++) {
      a += (rnd() - 0.5) * 1.1;
      x += Math.cos(a) * 14;
      y += Math.sin(a) * 14;
      ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
  for (let i = 0; i < 40; i++) {
    ctx.fillStyle = `rgba(235,248,255,${0.2 + rnd() * 0.3})`;
    ctx.beginPath();
    ctx.arc(rnd() * S, rnd() * S, 0.8 + rnd() * 2.2, 0, TAU);
    ctx.fill();
  }
  const t = canvasTexture(canvas, true, 4);
  iceBlockTex = markShared(t);
  return t;
}

/** Ice cube (2·half) for an ice material + its snow cap/drift (uber). */
export function iceBlockParts(half: number, seed: number): { ice: THREE.BufferGeometry; snow: THREE.BufferGeometry } {
  const rnd = rngFrom(seed);
  const s = half * 2;
  const ice = new RoundedBoxGeometry(s, s, s, 2, Math.min(0.1, half * 0.1));
  const p = ice.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < p.count; i++) {
    const k = 1 + (noise3(p.getX(i) * 2 + seed, p.getY(i) * 2, p.getZ(i) * 2, seed) - 0.5) * 0.05;
    p.setXYZ(i, p.getX(i) * k, p.getY(i) * k + half, p.getZ(i) * k);
  }
  ice.computeVertexNormals();
  const b = new GeoBuilder();
  b.add(pillowGeometry(s * 0.92, s * 0.92, 0.09, { round: 0.12, step: 0.3, seed }), SNOW, tm(0, s - 0.01, 0, 0, rnd() * 0.2 - 0.1, 0));
  b.add(moundGeometry(1, 0.22, seed + 1, 10, 0.3), SNOW_SHADE, tm((rnd() - 0.5) * half * 0.4, 0, half * 0.75, 0, 0, 0, half * 1.05, 1, half * 0.55));
  const snow = b.build();
  if (!snow) throw new Error('ice snow');
  return { ice, snow };
}

let iceBlockMat: THREE.MeshStandardMaterial | null = null;
function getIceBlockMaterial(): THREE.MeshStandardMaterial {
  if (!iceBlockMat) {
    iceBlockMat = markShared(
      createIceMaterial(
        { tier: 'medium', shadows: true, shadowMapSize: 1024, particles: 1, detail: 1, density: 1, bloom: true, maxPixelRatio: 2, fancyShaders: true },
        { physical: false, flat: false, roughness: 0.12, emissiveIntensity: 0.55, map: getIceBlockTexture(), emissiveMap: getIceBlockTexture(), color: '#ffffff', rim: 0.6 },
      ),
    );
  }
  return iceBlockMat;
}

export function createIceBlock(half: number, seed: number): THREE.Object3D {
  const parts = iceBlockParts(half, seed);
  const group = new THREE.Group();
  group.name = 'ice-block';
  const ice = new THREE.Mesh(parts.ice, getIceBlockMaterial());
  ice.castShadow = true;
  ice.receiveShadow = true;
  const snow = new THREE.Mesh(parts.snow, getSharedUberMaterial());
  snow.receiveShadow = true;
  group.add(ice, snow);
  return group;
}

// ── snow fort ───────────────────────────────────────────────────────────────

export function snowFortGeometry(hw: number, hd: number, seed: number): THREE.BufferGeometry {
  const rnd = rngFrom(seed);
  const b = new GeoBuilder();
  const L = hw * 2;
  const D = hd * 2;
  const rows = 4;
  const rowH = 0.26;
  const gap = 0.028;
  const brickL = 0.56;
  const snowC = new THREE.Color(PALETTE.snow);
  const blue = new THREE.Color('#c7d5f5');
  b.add(new THREE.BoxGeometry(L - 0.07, rows * rowH, D - 0.1), { color: '#8c9fcc', rough: 0.95 }, tm(0, (rows * rowH) / 2, 0));
  const brick = (w: number, h: number, d: number, x: number, y: number, z: number) => {
    const g = new THREE.BoxGeometry(w, h, d, 2, 1, 2);
    const pp = g.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < pp.count; i++) {
      pp.setXYZ(i, pp.getX(i) * (1 + (rnd() - 0.5) * 0.04), pp.getY(i) * (1 + (rnd() - 0.5) * 0.06), pp.getZ(i) * (1 + (rnd() - 0.5) * 0.04));
    }
    g.computeVertexNormals();
    const c = snowC.clone().lerp(blue, rnd() * 0.35).multiplyScalar(0.93 + rnd() * 0.07);
    b.add(g, { color: c, rough: 0.9 }, tm(x + (rnd() - 0.5) * 0.015, y, z + (rnd() - 0.5) * 0.02, 0, (rnd() - 0.5) * 0.03, (rnd() - 0.5) * 0.02));
  };
  for (let r = 0; r < rows; r++) {
    const y = r * rowH + rowH / 2;
    let x = -L / 2 - (r % 2) * brickL * 0.5;
    while (x < L / 2 - 0.01) {
      const x0 = Math.max(x, -L / 2);
      const x1 = Math.min(x + brickL, L / 2);
      if (x1 - x0 > 0.1) brick(x1 - x0 - gap, rowH - gap, D - gap * 2, (x0 + x1) / 2, y, 0);
      x += brickL;
    }
  }
  const topY = rows * rowH;
  const nM = Math.max(2, Math.round(L / 0.85));
  for (let i = 0; i < nM; i++) {
    const x = -L / 2 + ((i + 0.5) * L) / nM;
    brick(0.44, 0.3, D - 0.1, x, topY + 0.15, 0);
    b.add(pillowGeometry(0.42, D - 0.12, 0.05, { round: 0.06, step: 0.2, seed: seed + i }), SNOW, tm(x, topY + 0.295, 0));
  }
  b.add(pillowGeometry(L - 0.1, D - 0.14, 0.04, { round: 0.05, step: 0.4, seed: seed + 50 }), SNOW, tm(0, topY - 0.005, 0));
  for (const s of [-1, 1]) {
    b.add(moundGeometry(1, 0.26, seed + (s > 0 ? 7 : 8), 12, 0.35), SNOW_SHADE, tm(0, 0, s * (hd + 0.05), 0, 0, 0, hw * 1.02, 1, 0.42));
  }
  // snowball ammo pile at one end
  const end = rnd() > 0.5 ? 1 : -1;
  const balls: [number, number, number][] = [
    [0, 0, 0],
    [0.17, 0, 0.05],
    [-0.16, 0, 0.07],
    [0.03, 0, 0.18],
    [0.08, 0.13, 0.07],
    [-0.07, 0.13, 0.09],
    [0.0, 0.25, 0.08],
  ];
  for (const [bx, by, bz] of balls) {
    b.add(new THREE.IcosahedronGeometry(0.085, 1), { color: PALETTE.snow, rough: 0.9, jitter: 0.04 }, tm(end * (hw + 0.28) + bx, 0.08 + by, bz - 0.05), rnd);
  }
  const g = b.build();
  if (!g) throw new Error('fort');
  return g;
}

export function createSnowFort(hw: number, hd: number, seed: number): THREE.Object3D {
  const mesh = new THREE.Mesh(snowFortGeometry(hw, hd, seed), getSharedUberMaterial());
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.name = 'snow-fort';
  return mesh;
}

// ── candy-cane pillar ───────────────────────────────────────────────────────

export function candyCaneGeometry(height: number, r: number): THREE.BufferGeometry {
  const b = new GeoBuilder();
  const red: Surf = { color: '#e0213d', rough: 0.3 };
  const white: Surf = { color: PALETTE.candyWhite, rough: 0.28 };
  const hookR = r * 1.3;
  const tubeR = r * 0.86;
  const shaftTop = height - hookR - tubeR;
  const stripes = 8;
  const twist = TAU * 0.55;
  const sub = 3;
  const hs = Math.max(8, Math.ceil(shaftTop / 0.14));
  const bands: { pos: number[]; nor: number[]; idx: number[] }[] = [
    { pos: [], nor: [], idx: [] },
    { pos: [], nor: [], idx: [] },
  ];
  for (let s = 0; s < stripes; s++) {
    const band = bands[s % 2];
    const base = band.pos.length / 3;
    for (let j = 0; j <= hs; j++) {
      const y = (j / hs) * shaftTop;
      for (let k = 0; k <= sub; k++) {
        const a = ((s + k / sub) / stripes) * TAU + y * twist;
        band.pos.push(Math.cos(a) * r, y, Math.sin(a) * r);
        band.nor.push(Math.cos(a), 0, Math.sin(a));
      }
    }
    for (let j = 0; j < hs; j++) {
      for (let k = 0; k < sub; k++) {
        const a = base + j * (sub + 1) + k;
        const c = a + sub + 1;
        band.idx.push(a, c, a + 1, a + 1, c, c + 1);
      }
    }
  }
  bands.forEach((band, i) => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(band.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(band.nor, 3));
    g.setIndex(band.idx);
    b.add(g, i === 0 ? red : white);
  });
  // hook: alternating coloured tube sections over the top
  const a0 = Math.PI;
  const a1 = -0.25;
  const sections = 8;
  for (let s = 0; s < sections; s++) {
    const pts: THREE.Vector3[] = [];
    for (let i = 0; i <= 3; i++) {
      const t = (s + i / 3) / sections;
      const a = lerp(a0, a1, t);
      pts.push(new THREE.Vector3(hookR + Math.cos(a) * hookR, shaftTop + Math.sin(a) * hookR, 0));
    }
    b.add(polylineTube(pts, tubeR, 12), s % 2 === 0 ? white : red);
  }
  b.add(new THREE.SphereGeometry(tubeR, 12, 8), red, tm(0, shaftTop, 0));
  const tipA = a1;
  const tip = new THREE.Vector3(hookR + Math.cos(tipA) * hookR, shaftTop + Math.sin(tipA) * hookR, 0);
  b.add(new THREE.SphereGeometry(tubeR, 12, 8), red, tm(tip.x, tip.y, tip.z));
  b.add(moundGeometry(r * 2.3, 0.24, 11, 12, 0.3), SNOW);
  const g = b.build();
  if (!g) throw new Error('cane');
  return g;
}

export function createCandyCanePillar(height: number, r: number): THREE.Object3D {
  const mesh = new THREE.Mesh(candyCaneGeometry(height, r), getSharedUberMaterial());
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.name = 'candy-cane';
  return mesh;
}

// ── banner ──────────────────────────────────────────────────────────────────

function drawBanner(ctx: CanvasRenderingContext2D, W: number, H: number, color: string, label?: string): void {
  const c = new THREE.Color(color);
  ctx.clearRect(0, 0, W, H);
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, W, H);
  const g = ctx.createLinearGradient(0, 0, W, 0);
  g.addColorStop(0, 'rgba(0,0,0,0.25)');
  g.addColorStop(0.3, 'rgba(255,255,255,0.08)');
  g.addColorStop(0.55, 'rgba(0,0,0,0.12)');
  g.addColorStop(0.8, 'rgba(255,255,255,0.1)');
  g.addColorStop(1, 'rgba(0,0,0,0.25)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = '#f6c453';
  ctx.lineWidth = W * 0.05;
  ctx.strokeRect(W * 0.06, W * 0.06, W * 0.88, H - W * 0.12);
  ctx.strokeStyle = '#ffffff';
  drawSnowflake(ctx, W / 2, H * 0.36, W * 0.28, W * 0.045);
  if (label) {
    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = `rgba(0,0,0,${c.getHSL({ h: 0, s: 0, l: 0 }).l > 0.5 ? 0.45 : 0.25})`;
    ctx.lineWidth = 4;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    fitText(ctx, label.toUpperCase(), W / 2, H * 0.68, W * 0.8, W * 0.26, 800, 'both');
  }
}

/** Team banner on a pole; `userData.setColor(color)` repaints it. */
export function createBanner(color: string, label?: string): THREE.Object3D {
  const group = new THREE.Group();
  group.name = 'banner';
  const b = new GeoBuilder();
  const gold: Surf = { color: PALETTE.gold, rough: 0.3, metal: 0.8 };
  b.add(new THREE.CylinderGeometry(0.035, 0.045, 3.4, 8), IRON, tm(0, 1.7, 0));
  b.add(new THREE.SphereGeometry(0.07, 10, 8), gold, tm(0, 3.45, 0));
  b.add(new THREE.CylinderGeometry(0.022, 0.022, 1.06, 6), gold, tm(0, 3.22, 0.04, 0, 0, Math.PI / 2));
  for (const s of [-1, 1]) b.add(new THREE.SphereGeometry(0.035, 8, 6), gold, tm(s * 0.54, 3.22, 0.04));
  b.add(moundGeometry(0.32, 0.14, 21, 8, 0.3), SNOW);
  const pole = new THREE.Mesh(b.build() ?? new THREE.BufferGeometry(), getSharedUberMaterial());
  pole.castShadow = true;
  group.add(pole);

  const W = 128;
  const H = 256;
  const { canvas, ctx } = makeCanvas(W, H);
  drawBanner(ctx, W, H, color, label);
  const tex = canvasTexture(canvas, true, 4);
  // cloth: grid with swallowtail bottom and a gentle wave
  const cols = 6;
  const rows = 10;
  const cw = 0.9;
  const ch = 1.7;
  const pos: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  for (let j = 0; j <= rows; j++) {
    for (let i = 0; i <= cols; i++) {
      const u = i / cols;
      const v = j / rows;
      const x = (u - 0.5) * cw;
      const notch = Math.max(0, 0.28 - Math.abs(u - 0.5) * 0.56) * v;
      const y = 3.18 - v * ch + notch;
      const z = 0.06 + Math.sin(u * Math.PI * 2 + v * 1.5) * 0.035 * v + Math.sin(v * 3.0) * 0.02;
      pos.push(x, y, z);
      uv.push(u, 1 - (v * ch - notch) / ch);
    }
  }
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      const a = j * (cols + 1) + i;
      const c = a + cols + 1;
      idx.push(a, c, a + 1, a + 1, c, c + 1);
    }
  }
  const cg = new THREE.BufferGeometry();
  cg.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  cg.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  cg.setIndex(idx);
  cg.computeVertexNormals();
  const cloth = new THREE.Mesh(
    cg,
    new THREE.MeshStandardMaterial({
      map: tex,
      emissiveMap: tex,
      emissive: new THREE.Color(1, 1, 1),
      emissiveIntensity: 0.28,
      roughness: 0.8,
      side: THREE.DoubleSide,
    }),
  );
  cloth.castShadow = true;
  cloth.name = 'banner-cloth';
  group.add(cloth);
  let current = color;
  const setColor = (c: string) => {
    current = c;
    drawBanner(ctx, W, H, c, label);
    tex.needsUpdate = true;
  };
  group.userData.setColor = setColor;
  if (label) whenFontReady(() => setColor(current));
  return group;
}

// ── gifts ───────────────────────────────────────────────────────────────────

export const GIFT_PAPERS = ['#d7263d', '#1e8449', '#f2b632', '#2e86de', '#f4f4f8', '#8e44ad', '#16a085', '#ff7eb6'];
export const GIFT_RIBBONS = ['#f6c453', '#ffffff', '#d7263d', '#c9d2dc'];

/** Wrapped present (box + ribbons + bow) of size w × h × d, base at y = 0, into `b`. */
export function addGift(b: GeoBuilder, m: THREE.Matrix4, w: number, h: number, d: number, paper: THREE.ColorRepresentation, ribbon: THREE.ColorRepresentation, snowTop = false, seed = 1): void {
  const paperS: Surf = { color: paper, rough: 0.55 };
  const ribS: Surf = { color: ribbon, rough: 0.35, metal: 0.25 };
  const mm = (g: THREE.BufferGeometry, lm: THREE.Matrix4) => local(g, lm).applyMatrix4(m);
  b.add(mm(new THREE.BoxGeometry(w, h, d), tm(0, h / 2, 0)), paperS);
  const rw = Math.min(w, d) * 0.16;
  b.add(mm(new THREE.BoxGeometry(w + 0.012, h + 0.012, rw), tm(0, h / 2, 0)), ribS);
  b.add(mm(new THREE.BoxGeometry(rw, h + 0.012, d + 0.012), tm(0, h / 2, 0)), ribS);
  const bs = Math.min(w, d) * 0.22;
  b.add(mm(new THREE.SphereGeometry(bs, 8, 6), tm(-bs * 0.7, h + bs * 0.35, 0, 0, 0, 0.6, 1.2, 0.6, 0.55)), ribS);
  b.add(mm(new THREE.SphereGeometry(bs, 8, 6), tm(bs * 0.7, h + bs * 0.35, 0, 0, 0, -0.6, 1.2, 0.6, 0.55)), ribS);
  b.add(mm(new THREE.SphereGeometry(bs * 0.4, 6, 5), tm(0, h + bs * 0.3, 0)), ribS);
  if (snowTop) b.add(mm(pillowGeometry(w * 0.8, d * 0.8, 0.035, { round: 0.05, step: 0.15, seed }), tm(0, h + 0.004, 0)), SNOW);
}

export function giftPileGeometry(seed: number, radius: number): THREE.BufferGeometry {
  const rnd = rngFrom(seed);
  const b = new GeoBuilder();
  const k = radius / 1.3;
  const gift = (x: number, y: number, z: number, w: number, h: number, d: number, yaw: number, snow: boolean, tilt = 0) => {
    addGift(b, tm(x, y, z, tilt, yaw, 0), w, h, d, pick(rnd, GIFT_PAPERS), pick(rnd, GIFT_RIBBONS), snow, seed + Math.round(x * 100));
  };
  gift(0, 0, 0, 0.72 * k, 0.56 * k, 0.72 * k, rnd() * 0.5, false);
  const ring = 6;
  for (let i = 0; i < ring; i++) {
    const a = (i / ring) * TAU + rnd() * 0.4;
    const s = (0.34 + rnd() * 0.16) * k;
    const r = 0.82 * k;
    gift(Math.cos(a) * r, 0, Math.sin(a) * r, s, s * (0.7 + rnd() * 0.5), s * (0.8 + rnd() * 0.4), rnd() * TAU, rnd() > 0.5);
  }
  const topY = 0.56 * k;
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * TAU + rnd();
    const s = (0.26 + rnd() * 0.1) * k;
    gift(Math.cos(a) * 0.16 * k, topY, Math.sin(a) * 0.16 * k, s, s * 0.8, s, rnd() * TAU, true);
  }
  gift(0.02, topY + 0.3 * k, 0, 0.2 * k, 0.18 * k, 0.2 * k, rnd() * TAU, true, 0.1);
  b.add(moundGeometry(radius * 1.02, 0.14, seed + 3, 12, 0.35), SNOW_SHADE);
  const g = b.build();
  if (!g) throw new Error('gift pile');
  return g;
}

export function createGiftPile(seed: number, radius: number): THREE.Object3D {
  const mesh = new THREE.Mesh(giftPileGeometry(seed, radius), getSharedUberMaterial());
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.name = 'gift-pile';
  return mesh;
}

// ── small decor kits used by the village ───────────────────────────────────

/** Stack of wooden crates (and a barrel) with snow on top. */
export function cratesGeometry(seed: number): THREE.BufferGeometry {
  const rnd: Rng = rngFrom(seed);
  const b = new GeoBuilder();
  const crate = (x: number, y: number, z: number, s: number, yaw: number) => {
    const wood: Surf = { color: new THREE.Color('#8a5a33').multiplyScalar(0.8 + rnd() * 0.3), rough: 0.8, grain: 1 };
    const dark: Surf = { color: '#4f321c', rough: 0.85, grain: 1 };
    const m = tm(x, y, z, 0, yaw, 0);
    b.add(local(plank(s, s, s, 'x'), tm(0, s / 2, 0)), wood, m);
    for (const yy of [0.12, 0.88]) b.add(local(plank(s + 0.02, s * 0.1, s + 0.02, 'x'), tm(0, s * yy, 0)), dark, m);
    b.add(local(plank(s * 0.1, s * 1.2, s + 0.016, 'y'), tm(0, s / 2, 0, 0, 0, Math.PI / 4)), dark, m);
    b.add(local(pillowGeometry(s * 0.9, s * 0.9, 0.05, { round: 0.06, step: 0.2, seed: seed + Math.round(x * 10) }), tm(0, s, 0)), SNOW, m);
  };
  crate(0, 0, 0, 0.6, 0.1);
  crate(0.66, 0, 0.08, 0.55, -0.2);
  crate(0.3, 0.6, 0.02, 0.5, 0.35);
  // barrel
  const barrel = new THREE.CylinderGeometry(0.26, 0.26, 0.75, 12, 3);
  const bp = barrel.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < bp.count; i++) {
    const y = bp.getY(i) / 0.375;
    const k = 1 + 0.12 * (1 - y * y);
    bp.setX(i, bp.getX(i) * k);
    bp.setZ(i, bp.getZ(i) * k);
  }
  barrel.computeVertexNormals();
  b.add(grainUVy(barrel), { color: '#7a4a2a', rough: 0.8, grain: 1 }, tm(-0.65, 0.375, 0.1));
  for (const y of [0.12, 0.63]) b.add(new THREE.TorusGeometry(0.29, 0.015, 4, 14), IRON, tm(-0.65, y, 0.1, Math.PI / 2));
  b.add(moundGeometry(0.24, 0.06, seed + 7, 8, 0.2), SNOW, tm(-0.65, 0.74, 0.1));
  b.add(moundGeometry(1.3, 0.14, seed + 8, 12, 0.35), SNOW_SHADE, tm(0, 0, 0.1, 0, 0, 0, 1, 1, 0.6));
  const g = b.build();
  if (!g) throw new Error('crates');
  return g;
}

function grainUVy(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const p = g.attributes.position as THREE.BufferAttribute;
  const uv = new Float32Array(p.count * 2);
  for (let i = 0; i < p.count; i++) {
    uv[i * 2] = p.getY(i) / 1.2;
    uv[i * 2 + 1] = Math.atan2(p.getZ(i), p.getX(i)) * 0.4;
  }
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  return g;
}

/** Firewood stack (log ends visible), length along X. */
export function woodpileGeometry(seed: number): THREE.BufferGeometry {
  const rnd = rngFrom(seed);
  const b = new GeoBuilder();
  const bark: Surf = { color: '#5a3b24', rough: 0.9, grain: 1 };
  const endC = new THREE.Color('#c79a63');
  for (let row = 0; row < 4; row++) {
    const n = 5 - row;
    for (let i = 0; i < n; i++) {
      const r = 0.075 + rnd() * 0.025;
      const x = (i - (n - 1) / 2) * 0.19 + (rnd() - 0.5) * 0.03;
      const y = 0.08 + row * 0.155;
      const z = (rnd() - 0.5) * 0.06;
      const len = 0.75 + rnd() * 0.1;
      const side = new THREE.CylinderGeometry(r, r, len, 7, 1, true);
      side.rotateX(Math.PI / 2);
      b.add(grainLog(side, len), { ...bark, color: new THREE.Color('#5a3b24').multiplyScalar(0.8 + rnd() * 0.4) }, tm(x, y, z));
      for (const s of [-1, 1]) {
        const cap = new THREE.CircleGeometry(r * 0.96, 7);
        if (s < 0) cap.rotateY(Math.PI);
        const cg = stamp(cap, { color: endC, rough: 0.85 });
        paint(cg, (p, _n, c) => {
          const d = Math.hypot(p.x, p.y) / r;
          c.multiplyScalar(0.75 + 0.25 * (1 - d) + (d > 0.85 ? -0.35 : 0));
        });
        b.addStamped(cg, tm(x, y, z + (s * len) / 2), false);
      }
    }
  }
  b.add(pillowGeometry(0.85, 0.8, 0.06, { round: 0.08, step: 0.2, seed }), SNOW, tm(0, 0.64, 0));
  const g = b.build();
  if (!g) throw new Error('woodpile');
  return g;
}

function grainLog(g: THREE.BufferGeometry, len: number): THREE.BufferGeometry {
  const p = g.attributes.position as THREE.BufferAttribute;
  const uv = new Float32Array(p.count * 2);
  for (let i = 0; i < p.count; i++) {
    uv[i * 2] = (p.getZ(i) + len / 2) / 1.2;
    uv[i * 2 + 1] = Math.atan2(p.getY(i), p.getX(i)) * 0.5;
  }
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  return g;
}

/** Small glowing ground lantern (path marker). */
export function groundLanternGeometry(seed: number): THREE.BufferGeometry {
  const b = new GeoBuilder();
  b.add(new THREE.BoxGeometry(0.2, 0.03, 0.2), IRON, tm(0, 0.015, 0));
  for (const [x, z] of [
    [-0.085, -0.085],
    [0.085, -0.085],
    [0.085, 0.085],
    [-0.085, 0.085],
  ] as [number, number][]) {
    b.add(new THREE.BoxGeometry(0.018, 0.26, 0.018), IRON, tm(x, 0.16, z));
  }
  b.add(new THREE.BoxGeometry(0.155, 0.23, 0.155), { color: '#ffb35c', emit: 2.4, rough: 0.2 }, tm(0, 0.15, 0));
  b.add(new THREE.ConeGeometry(0.16, 0.1, 4), IRON, tm(0, 0.33, 0, 0, Math.PI / 4));
  b.add(moundGeometry(0.1, 0.04, seed, 6, 0.2), SNOW, tm(0, 0.36, 0));
  b.add(moundGeometry(0.26, 0.09, seed + 1, 8, 0.3), SNOW, tm(0, 0, 0));
  const g = b.build();
  if (!g) throw new Error('lantern');
  return g;
}

/** Pyramid of snowballs. */
export function snowballPileGeometry(seed: number): THREE.BufferGeometry {
  const rnd = rngFrom(seed);
  const b = new GeoBuilder();
  const r = 0.11;
  const layers: [number, number][][] = [
    [
      [-0.22, -0.11],
      [0, -0.11],
      [0.22, -0.11],
      [-0.11, 0.08],
      [0.11, 0.08],
      [0, 0.27],
    ],
    [
      [-0.11, -0.04],
      [0.11, -0.04],
      [0, 0.15],
    ],
    [[0, 0.03]],
  ];
  layers.forEach((layer, li) => {
    for (const [x, z] of layer) {
      b.add(new THREE.IcosahedronGeometry(r, 1), { color: PALETTE.snow, rough: 0.9, jitter: 0.05 }, tm(x, r * 0.9 + li * r * 1.55, z, rnd(), rnd(), 0), rnd);
    }
  });
  b.add(moundGeometry(0.45, 0.06, seed, 8, 0.3), SNOW_SHADE);
  const g = b.build();
  if (!g) throw new Error('snowballs');
  return g;
}
