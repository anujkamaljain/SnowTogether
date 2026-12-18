/**
 * Internal helpers for the procedural environment art: deterministic noise,
 * "kit" geometry building (vertex-coloured parts merged per material), common
 * procedural shapes, shared time / point-scale uniforms and ownership-aware
 * disposal. Nothing in here allocates per frame.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { seeded } from '../common';

export type Rng = () => number;

export const rngFrom = (seed: number): Rng => seeded((seed >>> 0) ^ 0x5bd1e995);

// ── math ────────────────────────────────────────────────────────────────────

export const clamp = (v: number, a: number, b: number): number => (v < a ? a : v > b ? b : v);
export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
export function smoothstep(a: number, b: number, v: number): number {
  const t = clamp((v - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
}
export const range = (rnd: Rng, a: number, b: number): number => a + (b - a) * rnd();
export function pick<T>(rnd: Rng, arr: readonly T[]): T {
  return arr[Math.min(arr.length - 1, Math.floor(rnd() * arr.length))];
}
export const TAU = Math.PI * 2;

// ── noise (deterministic, CPU side) ─────────────────────────────────────────

function hashI(x: number, y: number, z: number, s: number): number {
  let h = Math.imul(x | 0, 0x27d4eb2d) ^ Math.imul(y | 0, 0x165667b1) ^ Math.imul(z | 0, 0x1b873593) ^ Math.imul(s | 0, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** 2D value noise in [0, 1]. */
export function noise2(x: number, y: number, seed = 0): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const a = hashI(ix, iy, 0, seed);
  const b = hashI(ix + 1, iy, 0, seed);
  const c = hashI(ix, iy + 1, 0, seed);
  const d = hashI(ix + 1, iy + 1, 0, seed);
  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
}

/** 3D value noise in [0, 1]. */
export function noise3(x: number, y: number, z: number, seed = 0): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fy = y - iy;
  const fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const uz = fz * fz * (3 - 2 * fz);
  const l = (a: number, b: number, t: number) => a + (b - a) * t;
  const v000 = hashI(ix, iy, iz, seed);
  const v100 = hashI(ix + 1, iy, iz, seed);
  const v010 = hashI(ix, iy + 1, iz, seed);
  const v110 = hashI(ix + 1, iy + 1, iz, seed);
  const v001 = hashI(ix, iy, iz + 1, seed);
  const v101 = hashI(ix + 1, iy, iz + 1, seed);
  const v011 = hashI(ix, iy + 1, iz + 1, seed);
  const v111 = hashI(ix + 1, iy + 1, iz + 1, seed);
  return l(l(l(v000, v100, ux), l(v010, v110, ux), uy), l(l(v001, v101, ux), l(v011, v111, ux), uy), uz);
}

export function fbm2(x: number, y: number, octaves = 4, seed = 0): number {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let f = 1;
  for (let i = 0; i < octaves; i++) {
    sum += amp * noise2(x * f, y * f, seed + i * 101);
    norm += amp;
    amp *= 0.5;
    f *= 2.02;
  }
  return sum / norm;
}

/** Tileable value noise; x in [0, px), y in [0, py) wrap seamlessly (integer periods). */
export function tnoise2(x: number, y: number, px: number, py: number, seed = 0): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const x0 = ((ix % px) + px) % px;
  const y0 = ((iy % py) + py) % py;
  const x1 = (x0 + 1) % px;
  const y1 = (y0 + 1) % py;
  const a = hashI(x0, y0, 0, seed);
  const b = hashI(x1, y0, 0, seed);
  const c = hashI(x0, y1, 0, seed);
  const d = hashI(x1, y1, 0, seed);
  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
}

/** Tileable fBm: (u, v) in [0, 1) tile seamlessly; base frequency fx × fy cells. */
export function tfbm2(u: number, v: number, fx: number, fy: number, octaves = 4, seed = 0): number {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let m = 1;
  for (let i = 0; i < octaves; i++) {
    sum += amp * tnoise2(u * fx * m, v * fy * m, fx * m, fy * m, seed + i * 31);
    norm += amp;
    amp *= 0.5;
    m *= 2;
  }
  return sum / norm;
}

// ── shared uniforms ─────────────────────────────────────────────────────────

/** Shared animation clock for every env shader (seconds, wrapped to keep precision). */
export const envTime = { value: 0 };
export function setEnvTime(elapsed: number): void {
  envTime.value = elapsed % 3600;
}

/** Shared projection scale for size-attenuated points: px = size * scale / depth. */
export const pointScale = { value: 900 };
const _dbs = new THREE.Vector2();
export function updatePointScale(renderer: THREE.WebGLRenderer, camera: THREE.Camera): void {
  const rt = renderer.getRenderTarget();
  const h = rt ? rt.height : renderer.getDrawingBufferSize(_dbs).y;
  const cam = camera as THREE.PerspectiveCamera;
  pointScale.value = cam.isPerspectiveCamera
    ? (h * 0.5 * cam.zoom) / Math.tan(THREE.MathUtils.degToRad(cam.fov * 0.5))
    : h * 0.5;
}
/** onBeforeRender hook keeping `pointScale` correct for the camera being rendered. */
export const pointScaleHook = (renderer: THREE.WebGLRenderer, _scene: THREE.Scene, camera: THREE.Camera): void =>
  updatePointScale(renderer, camera);

// ── ownership-aware disposal ────────────────────────────────────────────────

const SHARED = new WeakSet<object>();
export function markShared<T extends object>(o: T): T {
  SHARED.add(o);
  return o;
}

/** Dispose geometries/materials/textures below `root`, skipping shared (cached) resources. */
export function disposeOwned(root: THREE.Object3D): void {
  const seen = new Set<object>();
  const tex = (v: unknown) => {
    if (v instanceof THREE.Texture && !seen.has(v) && !SHARED.has(v)) {
      seen.add(v);
      v.dispose();
    }
  };
  root.traverse((o) => {
    if ((o as THREE.InstancedMesh).isInstancedMesh) (o as THREE.InstancedMesh).dispose();
    const mesh = o as THREE.Mesh;
    const geo = mesh.geometry as THREE.BufferGeometry | undefined;
    if (geo && !seen.has(geo) && !SHARED.has(geo)) {
      seen.add(geo);
      geo.dispose();
    }
    const mat = (o as { material?: THREE.Material | THREE.Material[] }).material;
    const mats = Array.isArray(mat) ? mat : mat ? [mat] : [];
    for (const m of mats) {
      if (seen.has(m) || SHARED.has(m)) continue;
      seen.add(m);
      for (const v of Object.values(m as unknown as Record<string, unknown>)) tex(v);
      const u = (m as THREE.ShaderMaterial).uniforms as Record<string, { value: unknown }> | undefined;
      if (u) for (const k of Object.keys(u)) tex(u[k]?.value);
      m.dispose();
    }
  });
}

// ── geometry kits ───────────────────────────────────────────────────────────

/** Per-part surface description baked into vertex attributes (see uber material). */
export interface Surf {
  color: THREE.ColorRepresentation;
  /** roughness (default 0.85) */
  rough?: number;
  /** metalness (default 0) */
  metal?: number;
  /** emissive strength multiplier of the vertex colour (HDR, default 0) */
  emit?: number;
  /** wood-grain texture weight 0..1 (default 0) */
  grain?: number;
  /** random per-vertex brightness jitter amplitude */
  jitter?: number;
}

const _c = new THREE.Color();

/** Keep only position/normal/uv, make sure the geometry is indexed and has normals + uv. */
export function prepGeometry(g: THREE.BufferGeometry): THREE.BufferGeometry {
  for (const name of Object.keys(g.attributes)) {
    if (name !== 'position' && name !== 'normal' && name !== 'uv') g.deleteAttribute(name);
  }
  g.morphAttributes = {};
  const n = g.attributes.position.count;
  if (!g.attributes.normal) g.computeVertexNormals();
  if (!g.attributes.uv) g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(n * 2), 2));
  if (!g.index) {
    const idx = n > 65535 ? new Uint32Array(n) : new Uint16Array(n);
    for (let i = 0; i < n; i++) idx[i] = i;
    g.setIndex(new THREE.BufferAttribute(idx, 1));
  }
  g.clearGroups();
  return g;
}

/** Bake a surface into `color` (vec3, linear) and `surf` (rough, metal, emit, grain) attributes. */
export function stamp(g: THREE.BufferGeometry, s: Surf, rnd?: Rng): THREE.BufferGeometry {
  prepGeometry(g);
  const n = g.attributes.position.count;
  const col = new Float32Array(n * 3);
  const surf = new Float32Array(n * 4);
  _c.set(s.color);
  const j = s.jitter ?? 0;
  const r = s.rough ?? 0.85;
  const m = s.metal ?? 0;
  const e = s.emit ?? 0;
  const gr = s.grain ?? 0;
  for (let i = 0; i < n; i++) {
    const f = j > 0 && rnd ? 1 + (rnd() * 2 - 1) * j : 1;
    col[i * 3] = _c.r * f;
    col[i * 3 + 1] = _c.g * f;
    col[i * 3 + 2] = _c.b * f;
    surf[i * 4] = r;
    surf[i * 4 + 1] = m;
    surf[i * 4 + 2] = e;
    surf[i * 4 + 3] = gr;
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.setAttribute('surf', new THREE.BufferAttribute(surf, 4));
  return g;
}

const _pv = new THREE.Vector3();
const _nv = new THREE.Vector3();
const _cv = new THREE.Color();
/** Per-vertex recolouring of a stamped geometry (position/normal in the geometry's current space). */
export function paint(
  g: THREE.BufferGeometry,
  fn: (p: THREE.Vector3, n: THREE.Vector3, c: THREE.Color, i: number) => void,
): THREE.BufferGeometry {
  const pos = g.getAttribute('position') as THREE.BufferAttribute;
  const nor = g.getAttribute('normal') as THREE.BufferAttribute;
  const col = g.getAttribute('color') as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    _pv.fromBufferAttribute(pos, i);
    _nv.fromBufferAttribute(nor, i);
    _cv.fromBufferAttribute(col, i);
    fn(_pv, _nv, _cv, i);
    col.setXYZ(i, _cv.r, _cv.g, _cv.b);
  }
  col.needsUpdate = true;
  return g;
}

/** Darken vertices close to the ground (cheap baked contact occlusion). */
export function bakeGroundAO(g: THREE.BufferGeometry, height = 0.6, strength = 0.35, ground = 0): THREE.BufferGeometry {
  return paint(g, (p, _n, c) => {
    const k = 1 - strength * (1 - smoothstep(ground, ground + height, p.y));
    c.multiplyScalar(k);
  });
}

const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
/** Compose a transform matrix (Euler XYZ by default). */
export function tm(
  x = 0,
  y = 0,
  z = 0,
  rx = 0,
  ry = 0,
  rz = 0,
  sx = 1,
  sy = sx,
  sz = sx,
  order: THREE.EulerOrder = 'XYZ',
): THREE.Matrix4 {
  return new THREE.Matrix4().compose(_p.set(x, y, z), _q.setFromEuler(_e.set(rx, ry, rz, order)), _s.set(sx, sy, sz));
}

/** Accumulates vertex-coloured parts and merges them into one geometry. */
export class GeoBuilder {
  readonly parts: THREE.BufferGeometry[] = [];

  /** Stamp `g` with `s`, optionally transform it, and collect it. Takes ownership of `g`. */
  add(g: THREE.BufferGeometry, s: Surf, m?: THREE.Matrix4 | null, rnd?: Rng): this {
    stamp(g, s, rnd);
    if (m) g.applyMatrix4(m);
    this.parts.push(g);
    return this;
  }

  /** Collect an already stamped geometry (cloned when `clone`), optionally transformed. */
  addStamped(g: THREE.BufferGeometry, m?: THREE.Matrix4 | null, clone = true): this {
    const c = clone ? g.clone() : g;
    if (m) c.applyMatrix4(m);
    this.parts.push(c);
    return this;
  }

  get empty(): boolean {
    return this.parts.length === 0;
  }

  /** Merge all parts (disposing them). Returns null when empty. */
  build(): THREE.BufferGeometry | null {
    if (this.parts.length === 0) return null;
    const merged = this.parts.length === 1 ? this.parts[0].clone() : mergeGeometries(this.parts, false);
    for (const p of this.parts) p.dispose();
    this.parts.length = 0;
    if (!merged) return null;
    merged.computeBoundingSphere();
    merged.computeBoundingBox();
    return merged;
  }
}

/** Merge plain (unstamped) geometries after normalising their attributes. */
export function mergePlain(parts: THREE.BufferGeometry[]): THREE.BufferGeometry | null {
  if (parts.length === 0) return null;
  for (const p of parts) prepGeometry(p);
  const merged = parts.length === 1 ? parts[0].clone() : mergeGeometries(parts, false);
  for (const p of parts) p.dispose();
  if (!merged) return null;
  merged.computeBoundingSphere();
  return merged;
}

// ── procedural shapes ───────────────────────────────────────────────────────

/** Sample positions along [-len/2, len/2] that crowd toward both ends (for rounded edges). */
function edgeSamples(len: number, round: number, step: number): number[] {
  const h = len / 2;
  const r = Math.min(round, h * 0.95);
  const out: number[] = [-h, -h + r * 0.12, -h + r * 0.4, -h + r];
  const inner = 2 * (h - r);
  const n = Math.max(1, Math.round(inner / step));
  for (let i = 1; i < n; i++) out.push(-h + r + (inner * i) / n);
  out.push(h - r, h - r * 0.4, h - r * 0.12, h);
  return out;
}

export interface PillowOptions {
  /** rounding distance at the borders (default ≈ 1.5 × thickness) */
  round?: number;
  /** grid step in metres (default 0.3) */
  step?: number;
  /** relative thickness noise (default 0.18) */
  noise?: number;
  seed?: number;
  /** extra downward bend of the +Z edge (an overhanging lip), metres */
  droop?: number;
  /** length over which the droop happens (default 0.5) */
  droopLen?: number;
}

/**
 * Pillowy snow slab lying in the XZ plane, footprint w × d centred at the
 * origin, rising up to `t`. Rounded borders meet y = 0 (or the droop curve) and
 * a cheap bottom strip closes the shape so overhanging lips look solid.
 */
export function pillowGeometry(w: number, d: number, t: number, o: PillowOptions = {}): THREE.BufferGeometry {
  const round = o.round ?? Math.min(t * 1.5, Math.min(w, d) * 0.45);
  const step = o.step ?? 0.3;
  const nAmp = o.noise ?? 0.18;
  const seed = o.seed ?? 7;
  const droop = o.droop ?? 0;
  const dl = o.droopLen ?? 0.5;
  const xs = edgeSamples(w, round, step);
  const zs = edgeSamples(d, round, step);
  const nx = xs.length;
  const nz = zs.length;
  const droopY = (z: number) => {
    if (droop <= 0) return 0;
    const k = Math.max(0, z - (d / 2 - dl)) / dl;
    return -droop * k * k;
  };
  const pos: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  for (let j = 0; j < nz; j++) {
    for (let i = 0; i < nx; i++) {
      const x = xs[i];
      const z = zs[j];
      const e = Math.min(w / 2 - Math.abs(x), d / 2 - Math.abs(z));
      const k = clamp(e / round, 0, 1);
      let h = t * Math.sqrt(1 - (1 - k) * (1 - k));
      h *= 1 + (fbm2(x * 1.3 + seed * 3.1, z * 1.3 - seed * 1.7, 3, seed) - 0.5) * 2 * nAmp * k;
      pos.push(x, h + droopY(z), z);
      uv.push(i / (nx - 1), j / (nz - 1));
    }
  }
  for (let j = 0; j < nz - 1; j++) {
    for (let i = 0; i < nx - 1; i++) {
      const a = j * nx + i;
      const b = a + 1;
      const c = a + nx;
      const dd = c + 1;
      idx.push(a, c, b, b, c, dd);
    }
  }
  // bottom strip (two rows along z, following the droop curve), facing down
  const base = pos.length / 3;
  for (let j = 0; j < nz; j++) {
    const z = zs[j];
    pos.push(-w / 2, droopY(z), z, w / 2, droopY(z), z);
    uv.push(0, j / (nz - 1), 1, j / (nz - 1));
  }
  for (let j = 0; j < nz - 1; j++) {
    const a = base + j * 2;
    idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/** Lumpy snow mound (upper hemisphere), base slightly below y = 0. */
export function moundGeometry(radius: number, height: number, seed = 1, segs = 12, lump = 0.22): THREE.BufferGeometry {
  const g = new THREE.SphereGeometry(1, segs, Math.max(3, Math.round(segs / 3)), 0, TAU, 0, Math.PI / 2);
  const pos = g.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const n = noise3(x * 1.8 + seed, y * 1.8, z * 1.8 - seed, seed) - 0.5;
    const k = 1 + n * 2 * lump;
    pos.setXYZ(i, x * radius * k, y * height * (1 + n * lump) - 0.04, z * radius * k);
  }
  g.computeVertexNormals();
  return g;
}

/** Irregular rock-ish blob (smooth normals), radius ~1 before scaling. */
export function blobGeometry(seed: number, detail = 1, rough = 0.28): THREE.BufferGeometry {
  let g: THREE.BufferGeometry = new THREE.IcosahedronGeometry(1, detail);
  g.deleteAttribute('uv');
  g.deleteAttribute('normal');
  g = mergeVerticesSimple(g);
  const pos = g.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    _pv.fromBufferAttribute(pos, i);
    const n = noise3(_pv.x * 1.3 + seed * 0.37, _pv.y * 1.3, _pv.z * 1.3 - seed * 0.11, seed) - 0.5;
    const n2 = noise3(_pv.x * 3.1, _pv.y * 3.1 + seed, _pv.z * 3.1, seed + 9) - 0.5;
    _pv.multiplyScalar(1 + n * rough * 2 + n2 * rough * 0.6);
    pos.setXYZ(i, _pv.x, _pv.y, _pv.z);
  }
  g.computeVertexNormals();
  return g;
}

/** Weld coincident vertices (position-only geometries). */
export function mergeVerticesSimple(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const pos = g.attributes.position as THREE.BufferAttribute;
  const map = new Map<string, number>();
  const verts: number[] = [];
  const idx: number[] = [];
  const src = g.index;
  const count = src ? src.count : pos.count;
  for (let k = 0; k < count; k++) {
    const i = src ? src.getX(k) : k;
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const key = `${Math.round(x * 1e4)},${Math.round(y * 1e4)},${Math.round(z * 1e4)}`;
    let id = map.get(key);
    if (id === undefined) {
      id = verts.length / 3;
      verts.push(x, y, z);
      map.set(key, id);
    }
    idx.push(id);
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  out.setIndex(idx);
  g.dispose();
  return out;
}

const _ya = new THREE.Vector3(0, 1, 0);
/** Cylinder (or cone) spanning from a to b. */
export function cylinderBetween(
  a: THREE.Vector3,
  b: THREE.Vector3,
  r0: number,
  r1: number,
  radial = 6,
  openEnded = false,
): THREE.BufferGeometry {
  const dir = new THREE.Vector3().subVectors(b, a);
  const len = dir.length();
  const g = new THREE.CylinderGeometry(r1, r0, len, radial, 1, openEnded);
  const q = new THREE.Quaternion().setFromUnitVectors(_ya, dir.normalize());
  const m = new THREE.Matrix4().compose(new THREE.Vector3().addVectors(a, b).multiplyScalar(0.5), q, new THREE.Vector3(1, 1, 1));
  g.applyMatrix4(m);
  return g;
}

/** Tube through a polyline (rings oriented by local tangents). */
export function polylineTube(points: THREE.Vector3[], radius: number, radial = 4): THREE.BufferGeometry {
  const pos: number[] = [];
  const idx: number[] = [];
  const t = new THREE.Vector3();
  const n = new THREE.Vector3();
  const b = new THREE.Vector3();
  const up = new THREE.Vector3(0, 1, 0);
  const side = new THREE.Vector3(1, 0, 0);
  const cnt = points.length;
  for (let i = 0; i < cnt; i++) {
    const p0 = points[Math.max(0, i - 1)];
    const p1 = points[Math.min(cnt - 1, i + 1)];
    t.subVectors(p1, p0).normalize();
    n.crossVectors(t, Math.abs(t.y) > 0.95 ? side : up).normalize();
    b.crossVectors(n, t).normalize();
    for (let k = 0; k < radial; k++) {
      const a = (k / radial) * TAU;
      const ca = Math.cos(a) * radius;
      const sa = Math.sin(a) * radius;
      const p = points[i];
      pos.push(p.x + n.x * ca + b.x * sa, p.y + n.y * ca + b.y * sa, p.z + n.z * ca + b.z * sa);
    }
  }
  for (let i = 0; i < cnt - 1; i++) {
    for (let k = 0; k < radial; k++) {
      const a = i * radial + k;
      const b2 = i * radial + ((k + 1) % radial);
      const c = (i + 1) * radial + k;
      const d = (i + 1) * radial + ((k + 1) % radial);
      idx.push(a, c, b2, b2, c, d);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/** Faceted crystal: n-gon prism with a pyramid tip, base at y = 0, pointing +Y. */
export function crystalGeometry(radius: number, height: number, tip: number, sides = 6, taper = 0.9): THREE.BufferGeometry {
  const body = new THREE.CylinderGeometry(radius * taper, radius, height, sides, 1, true);
  body.translate(0, height / 2, 0);
  const cone = new THREE.ConeGeometry(radius * taper, tip, sides, 1, true);
  cone.translate(0, height + tip / 2, 0);
  const g = mergePlain([body.toNonIndexed(), cone.toNonIndexed()]);
  return g ?? new THREE.BufferGeometry();
}

/** Catenary-ish sag between two points (parabola), `n` segments; returns n + 1 points. */
export function sagCurve(a: THREE.Vector3, b: THREE.Vector3, sag: number, n: number, out: THREE.Vector3[] = []): THREE.Vector3[] {
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const p = new THREE.Vector3().lerpVectors(a, b, t);
    p.y -= sag * 4 * t * (1 - t);
    out.push(p);
  }
  return out;
}

/** UVs for wood grain: u along `axis` (metres / scale), v across. */
export function grainUV(g: THREE.BufferGeometry, axis: 'x' | 'y' | 'z', scale = 1.2): THREE.BufferGeometry {
  const pos = g.attributes.position as THREE.BufferAttribute;
  const uv = new Float32Array(pos.count * 2);
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const along = axis === 'x' ? x : axis === 'y' ? y : z;
    const across = axis === 'x' ? y + z : axis === 'y' ? x + z : x + y;
    uv[i * 2] = along / scale;
    uv[i * 2 + 1] = across * 2.2;
  }
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  return g;
}

/** Box with grain UVs along an axis. */
export function plank(w: number, h: number, d: number, axis: 'x' | 'y' | 'z' = 'x'): THREE.BufferGeometry {
  return grainUV(new THREE.BoxGeometry(w, h, d), axis);
}

// ── light pools (batched additive decals) ───────────────────────────────────

/** Collects many fake light pools into a single additive mesh. */
export class PoolBatch {
  private readonly p: number[] = [];
  private readonly u: number[] = [];
  private readonly c: number[] = [];
  private readonly i: number[] = [];

  add(x: number, z: number, rx: number, rz: number, color: THREE.ColorRepresentation, intensity: number, rot = 0, y = 0.03): this {
    _c.set(color).multiplyScalar(intensity);
    const cs = Math.cos(rot);
    const sn = Math.sin(rot);
    const base = this.p.length / 3;
    const corners: [number, number, number, number][] = [
      [-1, -1, 0, 0],
      [1, -1, 1, 0],
      [1, 1, 1, 1],
      [-1, 1, 0, 1],
    ];
    for (const [cx, cz, uu, vv] of corners) {
      const lx = cx * rx;
      const lz = cz * rz;
      this.p.push(x + lx * cs + lz * sn, y, z - lx * sn + lz * cs);
      this.u.push(uu, vv);
      this.c.push(_c.r, _c.g, _c.b);
    }
    this.i.push(base, base + 2, base + 1, base, base + 3, base + 2);
    return this;
  }

  get count(): number {
    return this.i.length / 6;
  }

  build(material: THREE.Material): THREE.Mesh | null {
    if (this.i.length === 0) return null;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.u, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.c, 3));
    g.setIndex(this.i);
    g.computeVertexNormals();
    g.computeBoundingSphere();
    const mesh = new THREE.Mesh(g, material);
    mesh.renderOrder = 1;
    mesh.name = 'light-pools';
    return mesh;
  }
}

// ── canvas helpers ──────────────────────────────────────────────────────────

export const FONT_FAMILY = '"Fredoka Variable", "Fredoka", "Trebuchet MS", "Segoe UI", system-ui, sans-serif';

export function makeCanvas(w: number, h: number): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2D canvas unavailable');
  return { canvas, ctx };
}

/** Draw text shrinking the font until it fits `maxW`. Returns the font size used. */
export function fitText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  maxW: number,
  size: number,
  weight: number | string = 700,
  mode: 'fill' | 'stroke' | 'both' = 'fill',
): number {
  let s = size;
  ctx.font = `${weight} ${s}px ${FONT_FAMILY}`;
  while (s > 8 && ctx.measureText(text).width > maxW) {
    s -= 2;
    ctx.font = `${weight} ${s}px ${FONT_FAMILY}`;
  }
  if (mode !== 'fill') ctx.strokeText(text, x, y);
  if (mode !== 'stroke') ctx.fillText(text, x, y);
  return s;
}

/** Run `cb` once the UI font is available (canvas text can then be redrawn). */
export function whenFontReady(cb: () => void): void {
  const fonts = typeof document !== 'undefined' ? document.fonts : undefined;
  if (!fonts || typeof fonts.load !== 'function') return;
  fonts.load('700 32px "Fredoka Variable"').then(
    (faces) => {
      if (faces.length > 0) cb();
    },
    () => undefined,
  );
}

export function canvasTexture(canvas: HTMLCanvasElement, srgb = true, anisotropy = 4): THREE.CanvasTexture {
  const t = new THREE.CanvasTexture(canvas);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = anisotropy;
  t.needsUpdate = true;
  return t;
}

/** Simple six-armed snowflake glyph for canvases. */
export function drawSnowflake(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, lineWidth: number): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.lineWidth = lineWidth;
  ctx.lineCap = 'round';
  for (let k = 0; k < 6; k++) {
    ctx.rotate(Math.PI / 3);
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(0, -r);
    ctx.moveTo(0, -r * 0.55);
    ctx.lineTo(-r * 0.22, -r * 0.75);
    ctx.moveTo(0, -r * 0.55);
    ctx.lineTo(r * 0.22, -r * 0.75);
    ctx.stroke();
  }
  ctx.restore();
}
