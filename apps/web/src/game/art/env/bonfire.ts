/**
 * Bonfire (stone ring, teepee logs, glowing ember bed, noise-driven flame
 * billboards, rising embers, faint smoke, one flickering warm PointLight and a
 * big warm light pool) and the log benches around it.
 *
 * Draw calls: body (uber) + flames + embers + smoke + light pool.
 */
import * as THREE from 'three';
import { type ArtHandle, type QualitySettings, PALETTE } from '../common';
import { GLSL_NOISE, GLSL_OUTPUT } from './glsl';
import { createPoolMaterial, createUberMaterial, getSharedUberMaterial } from './materials';
import { createEmitter } from './particles';
import { SNOW, det } from './props';
import {
  GeoBuilder,
  PoolBatch,
  TAU,
  blobGeometry,
  cylinderBetween,
  disposeOwned,
  envTime,
  moundGeometry,
  noise3,
  paint,
  pillowGeometry,
  rngFrom,
  setEnvTime,
  smoothstep,
  stamp,
  tm,
} from './util';

export interface BonfireHandle extends ArtHandle<THREE.Group> {
  light: THREE.PointLight;
}

const CHAR = new THREE.Color('#1d1411');
const EMBER = new THREE.Color('#ff5a14');
const _c = new THREE.Color();

/** Recolour + set per-vertex emission: `glow(p, n)` in 0..1 blends charcoal → glowing ember. */
function emberize(g: THREE.BufferGeometry, base: THREE.Color, glow: (p: THREE.Vector3, n: THREE.Vector3) => number, emit = 2.6): void {
  const surf = g.getAttribute('surf') as THREE.BufferAttribute;
  paint(g, (p, n, c, i) => {
    const k = THREE.MathUtils.clamp(glow(p, n), 0, 1);
    _c.copy(base).lerp(EMBER, k);
    c.copy(_c);
    surf.setZ(i, k * emit);
  });
  surf.needsUpdate = true;
}

function bonfireBody(q: QualitySettings, seed: number): THREE.BufferGeometry {
  const rnd = rngFrom(seed);
  const b = new GeoBuilder();
  // stone ring
  const nStones = 13;
  for (let i = 0; i < nStones; i++) {
    const a = (i / nStones) * TAU + rnd() * 0.12;
    const r = 1.0 + (rnd() - 0.5) * 0.06;
    const g = blobGeometry(seed * 31 + i, 1, 0.24);
    const sx = 0.2 + rnd() * 0.06;
    const sy = 0.15 + rnd() * 0.07;
    const sz = 0.15 + rnd() * 0.04;
    const col = new THREE.Color(PALETTE.stone).multiplyScalar(0.62 + rnd() * 0.3);
    stamp(g, { color: col, rough: 0.88 });
    g.applyMatrix4(tm(Math.cos(a) * r, sy * 0.55, Math.sin(a) * r, 0, -a + Math.PI / 2 + (rnd() - 0.5) * 0.3, 0, sx, sy, sz));
    // soot on the inner faces
    paint(g, (p, n, c) => {
      const inward = -(n.x * p.x + n.z * p.z) / Math.max(0.001, Math.hypot(p.x, p.z));
      c.multiplyScalar(1 - 0.55 * smoothstep(-0.2, 0.8, inward));
    });
    b.addStamped(g, null, false);
  }
  // ember bed
  {
    const g = blobGeometry(seed + 5, 2, 0.16);
    stamp(g, { color: CHAR, rough: 0.95 });
    g.applyMatrix4(tm(0, 0.02, 0, 0, 0, 0, 0.82, 0.13, 0.82));
    emberize(g, CHAR, (p, n) => {
      const hot = noise3(p.x * 5.0, p.y * 5.0, p.z * 5.0, seed) * 1.4 - 0.25;
      return hot * smoothstep(0.1, 0.8, n.y) * (1 - smoothstep(0.45, 0.85, Math.hypot(p.x, p.z)));
    }, 2.8);
    b.addStamped(g, null, false);
  }
  // charcoal chunks
  for (let i = 0; i < 9; i++) {
    const a = rnd() * TAU;
    const r = 0.25 + rnd() * 0.45;
    const g = blobGeometry(seed * 7 + i, 0, 0.3);
    stamp(g, { color: CHAR, rough: 0.9 });
    const s = 0.06 + rnd() * 0.05;
    g.applyMatrix4(tm(Math.cos(a) * r, 0.1, Math.sin(a) * r, rnd(), rnd() * 3, 0, s * 1.4, s, s));
    emberize(g, CHAR, (p) => noise3(p.x * 30, p.y * 30, p.z * 30, i) * 1.6 - 0.5, 2.2);
    b.addStamped(g, null, false);
  }
  const radial = det(q, 8, 6);
  // crossed base logs
  const bark = new THREE.Color('#3b2618');
  const base: [THREE.Vector3, THREE.Vector3][] = [
    [new THREE.Vector3(-0.78, 0.12, -0.22), new THREE.Vector3(0.74, 0.1, 0.26)],
    [new THREE.Vector3(-0.3, 0.16, 0.74), new THREE.Vector3(0.24, 0.13, -0.76)],
  ];
  for (const [p0, p1] of base) {
    const g = cylinderBetween(p0, p1, 0.095, 0.085, radial, false);
    stamp(g, { color: bark, rough: 0.9, grain: 0.6 });
    emberize(g, bark, (p) => (1 - smoothstep(0.1, 0.55, Math.hypot(p.x, p.z))) * (0.7 + noise3(p.x * 9, p.y * 9, p.z * 9, 3) * 0.6), 2.2);
    b.addStamped(g, null, false);
  }
  // teepee logs
  const n = 6;
  for (let i = 0; i < n; i++) {
    const a = (i / n) * TAU + rnd() * 0.3;
    const r0 = 0.6 + rnd() * 0.1;
    const top = 0.95 + rnd() * 0.25;
    const p0 = new THREE.Vector3(Math.cos(a) * r0, 0.04, Math.sin(a) * r0);
    const p1 = new THREE.Vector3(Math.cos(a + 0.4) * 0.07, top, Math.sin(a + 0.4) * 0.07);
    const g = cylinderBetween(p0, p1, 0.08, 0.06, radial, false);
    stamp(g, { color: bark, rough: 0.9, grain: 0.6 });
    emberize(g, bark, (p) => {
      const charred = smoothstep(0.2, 0.9, p.y);
      const cracks = noise3(p.x * 14, p.y * 14, p.z * 14, i + 7);
      return (1 - smoothstep(0.05, 0.4, p.y)) * 0.9 + charred * smoothstep(0.55, 0.8, cracks) * 0.8;
    }, 2.0);
    b.addStamped(g, null, false);
  }
  const g = b.build();
  if (!g) throw new Error('bonfire body');
  return g;
}

// ── flames ──────────────────────────────────────────────────────────────────

const FLAME_VS = /* glsl */ `
attribute vec2 aSize;
attribute float aSeed;
uniform float uTime;
varying vec2 vUv;
varying float vSeed;
void main() {
  vec4 wc = modelMatrix * vec4(position, 1.0);
  vec2 d = normalize(cameraPosition.xz - wc.xz + vec2(1e-4, 0.0));
  vec3 right = vec3(d.y, 0.0, -d.x);
  float h = aSize.y * (0.86 + 0.14 * sin(uTime * 3.1 + aSeed * 17.0) + 0.06 * sin(uTime * 7.3 + aSeed * 5.0));
  float sway = (sin(uTime * 2.3 + aSeed * 11.0) * 0.07 + sin(uTime * 4.1 + aSeed * 3.0) * 0.03) * uv.y * uv.y;
  vec3 wp = wc.xyz + right * ((uv.x - 0.5) * aSize.x + sway) + vec3(0.0, uv.y * h, 0.0);
  gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
  vUv = uv;
  vSeed = aSeed;
}
`;

const FLAME_FS = /* glsl */ `
uniform float uTime;
uniform float uIntensity;
varying vec2 vUv;
varying float vSeed;
${GLSL_NOISE}
void main() {
  float y = vUv.y;
  float x = (vUv.x - 0.5) * 2.0;
  float t = uTime;
#ifdef ST_LOW
  float n = st_fbm2(vec2(vUv.x * 3.0 + vSeed * 7.0, y * 2.4 - t * 1.7 - vSeed * 3.0));
#else
  float n = st_fbm(vec2(vUv.x * 3.0 + vSeed * 7.0, y * 2.4 - t * 1.7 - vSeed * 3.0));
#endif
  float n2 = st_noise(vec2(vUv.x * 6.5 - vSeed * 4.0, y * 4.5 - t * 2.9));
  // lateral lick grows with height; broad body narrowing to a rounded tip
  float xw = x + (n - 0.5) * 1.2 * y + (n2 - 0.5) * 0.4 * y;
  float w = mix(0.9, 0.14, pow(max(y, 0.0), 1.15)) * (0.72 + 0.28 * smoothstep(0.0, 0.2, y));
  float dx = abs(xw) / max(w, 0.001);
  float body = 1.0 - smoothstep(0.4, 1.0, dx);
  // the upper half breaks up into separate tongues (noise threshold rises with height)
  float tn = n + (n2 - 0.5) * 0.35;
  float tongue = smoothstep(y * 0.9 - 0.28, y * 0.9 + 0.04, tn);
  body *= mix(1.0, tongue, smoothstep(0.15, 0.55, y));
  body *= smoothstep(0.0, 0.08, y) * (1.0 - smoothstep(0.82, 1.0, y));
  float heat = clamp(body * (1.1 - y * 0.85) + (n2 - 0.5) * 0.12, 0.0, 1.0);
  vec3 col = mix(vec3(0.5, 0.05, 0.0), vec3(1.0, 0.3, 0.03), smoothstep(0.0, 0.3, heat));
  col = mix(col, vec3(1.0, 0.58, 0.12), smoothstep(0.3, 0.7, heat));
  col = mix(col, vec3(1.0, 0.8, 0.42), smoothstep(0.75, 1.0, heat));
  float a = body * smoothstep(0.0, 0.2, heat + 0.08);
  if (a < 0.003) discard;
  // Layers overlap additively 3-5 deep around the (log-hidden) core, so the base stays
  // modest; the tongues licking above the logs must outshine the moonlit snow behind.
  float lum = (0.25 + heat * 0.75) * (0.9 + 1.6 * smoothstep(0.15, 0.55, y));
  gl_FragColor = vec4(col * a * uIntensity * lum, 1.0);
  ${GLSL_OUTPUT}
}
`;

function createFlames(q: QualitySettings): { mesh: THREE.Mesh; uniforms: { uIntensity: { value: number } } } {
  const specs: [number, number, number, number][] = [
    // x, z, width, height
    [0, 0, 1.25, 2.15],
    [0.22, 0.12, 0.85, 1.65],
    [-0.24, -0.08, 0.8, 1.55],
    [0.05, -0.26, 0.7, 1.35],
    [-0.1, 0.27, 0.65, 1.2],
  ];
  const n = q.tier === 'low' ? 3 : specs.length;
  const pos: number[] = [];
  const uv: number[] = [];
  const size: number[] = [];
  const seed: number[] = [];
  const idx: number[] = [];
  for (let i = 0; i < n; i++) {
    const [x, z, w, h] = specs[i];
    const s = (i * 0.618 + 0.13) % 1;
    for (const [u, v] of [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
    ]) {
      pos.push(x, 0.12, z);
      uv.push(u, v);
      size.push(w, h);
      seed.push(s);
    }
    const o = i * 4;
    idx.push(o, o + 1, o + 2, o, o + 2, o + 3);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setAttribute('aSize', new THREE.Float32BufferAttribute(size, 2));
  g.setAttribute('aSeed', new THREE.Float32BufferAttribute(seed, 1));
  g.setIndex(idx);
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 1.3, 0), 2.0);
  const uniforms = { uTime: envTime, uIntensity: { value: 1 } };
  const mat = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: FLAME_VS,
    fragmentShader: FLAME_FS,
    defines: q.tier === 'low' ? { ST_LOW: 1 } : {},
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    fog: false,
  });
  const mesh = new THREE.Mesh(g, mat);
  mesh.renderOrder = 3;
  mesh.name = 'flames';
  return { mesh, uniforms };
}

export function createBonfire(q: QualitySettings): BonfireHandle {
  const group = new THREE.Group();
  group.name = 'bonfire';
  const uber = createUberMaterial();
  const body = new THREE.Mesh(bonfireBody(q, 11), uber);
  body.castShadow = q.shadows;
  body.receiveShadow = q.shadows;
  body.name = 'bonfire-body';
  group.add(body);

  const flames = createFlames(q);
  group.add(flames.mesh);

  const embers = createEmitter({
    count: Math.max(16, Math.round(60 * q.particles)),
    seed: rngFrom(404),
    origin: new THREE.Vector3(0, 0.45, 0),
    spawnRadius: 0.45,
    life: [1.2, 2.8],
    rise: [1.0, 2.4],
    spread: 0.25,
    wind: [0.18, 0.06],
    swirl: 0.35,
    size: [0.06, 0.025],
    color0: new THREE.Color(1.0, 0.78, 0.4),
    color1: new THREE.Color(1.0, 0.28, 0.04),
    intensity: 5,
    opacity: 1,
    additive: true,
    shape: 'spark',
    fadeIn: 0.05,
    fadeOut: 0.45,
  });
  embers.points.name = 'embers';
  group.add(embers.points);

  const smoke = createEmitter({
    count: Math.max(8, Math.round(22 * q.particles)),
    seed: rngFrom(405),
    origin: new THREE.Vector3(0, 2.2, 0),
    spawnRadius: 0.25,
    life: [4, 7],
    rise: [0.6, 1.1],
    spread: 0.12,
    wind: [0.35, 0.12],
    swirl: 0.5,
    size: [0.6, 2.6],
    color0: new THREE.Color(0.42, 0.3, 0.24),
    color1: new THREE.Color(0.2, 0.22, 0.3),
    intensity: 1,
    opacity: 0.2,
    additive: false,
    shape: 'smoke',
    fadeIn: 0.15,
    fadeOut: 0.4,
  });
  smoke.points.name = 'bonfire-smoke';
  group.add(smoke.points);

  const pools = new PoolBatch();
  // a touch more yellow than PALETTE.fire: pure orange over blue-lit snow reads pink
  pools.add(0, 0, 5.6, 5.6, '#ffa347', 0.5);
  pools.add(0, 0, 2.6, 2.6, PALETTE.ember, 0.35);
  const poolMat = createPoolMaterial();
  const pool = pools.build(poolMat);
  if (pool) group.add(pool);

  const light = new THREE.PointLight(new THREE.Color('#ffab5c'), 26, 16, 2);
  light.position.set(0, 1.15, 0);
  light.castShadow = false;
  light.name = 'bonfire-light';
  group.add(light);
  const baseIntensity = light.intensity;

  return {
    object: group,
    light,
    update(_dt: number, elapsed: number) {
      setEnvTime(elapsed);
      const t = elapsed;
      const f =
        1 +
        0.1 * Math.sin(t * 13.1) +
        0.07 * Math.sin(t * 7.7 + 1.3) +
        0.05 * Math.sin(t * 23.3 + 0.4) +
        0.04 * Math.sin(t * 3.1 + 2.1);
      light.intensity = baseIntensity * f;
      flames.uniforms.uIntensity.value = 0.92 + 0.12 * f;
      uber.userData.emit.value = 0.85 + 0.25 * f;
      poolMat.opacity = Math.min(1, 0.8 + 0.16 * f);
    },
    dispose() {
      disposeOwned(group);
    },
  };
}

// ── log bench ───────────────────────────────────────────────────────────────

/** Log bench kit for the uber material: seat along X, length 2.2, seat top ≈ 0.45 m. */
export function logBenchGeometry(seed = 1, q?: QualitySettings): THREE.BufferGeometry {
  const rnd = rngFrom(seed);
  const b = new GeoBuilder();
  const radial = q ? det(q, 12, 8) : 12;
  const wood = new THREE.Color('#6b4428').multiplyScalar(0.85 + rnd() * 0.25);
  // seat: log with a flattened top
  const seat = new THREE.CylinderGeometry(0.19, 0.19, 2.2, radial, 1, false);
  const p = seat.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < p.count; i++) if (p.getZ(i) > 0.15) p.setZ(i, 0.15);
  seat.computeVertexNormals();
  const uv = seat.attributes.uv as THREE.BufferAttribute;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, (uv.getY(i) * 2.2) / 1.2, uv.getX(i) * 1.8);
  // cylinder axis Y → X; local +Z (flattened) → +Y
  // cylinder axis Y → X, flattened +Z → +Y (cyclic basis X→Z, Y→X, Z→Y)
  const seatM = new THREE.Matrix4().makeBasis(new THREE.Vector3(0, 0, 1), new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0));
  seatM.setPosition(0, 0.3, 0);
  b.add(seat, { color: wood, rough: 0.8, grain: 1 }, seatM);
  const ends = new THREE.Color('#b58a5a');
  for (const s of [-1, 1]) {
    const cap = stamp(new THREE.CircleGeometry(0.15, radial), { color: ends, rough: 0.85 });
    paint(cap, (pp, _n, c) => {
      const d = Math.hypot(pp.x, pp.y) / 0.15;
      c.multiplyScalar((0.72 + 0.28 * (1 - d)) * (0.88 + 0.12 * Math.sin(d * 22)));
    });
    b.addStamped(cap, tm(s * 1.101, 0.3, 0, 0, (s * Math.PI) / 2, 0), false);
    // cross-log supports
    const sup = new THREE.CylinderGeometry(0.11, 0.11, 0.56, Math.max(6, radial - 4), 1, false);
    b.add(sup, { color: wood.clone().multiplyScalar(0.8), rough: 0.85, grain: 1 }, tm(s * 0.72, 0.11, 0, Math.PI / 2, 0, 0));
    b.add(pillowGeometry(0.22, 0.5, 0.05, { round: 0.06, step: 0.12, seed: seed + s }), SNOW, tm(s * 0.72, 0.2, 0));
    // snow on the seat ends (the middle is brushed off)
    b.add(pillowGeometry(0.42, 0.3, 0.07, { round: 0.08, step: 0.12, seed: seed + 3 + s }), SNOW, tm(s * 0.86, 0.44, 0));
    b.add(moundGeometry(0.28, 0.12, seed + 5 + s, 8, 0.3), SNOW, tm(s * 0.72, 0, 0.18));
  }
  const g = b.build();
  if (!g) throw new Error('bench');
  return g;
}

export function createLogBench(): THREE.Object3D {
  const mesh = new THREE.Mesh(logBenchGeometry(1), getSharedUberMaterial());
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.name = 'log-bench';
  return mesh;
}
