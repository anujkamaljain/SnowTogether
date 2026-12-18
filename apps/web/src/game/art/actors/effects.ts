/**
 * Small gameplay FX in at most three draw calls:
 *  1. one GPU particle pool — sparkles (additive HDR) and snow puffs (soft, occluding)
 *  2. confetti — instanced paper / foil quads with an analytic cannon pop, flutter,
 *     tumble and landing (they settle flat on the ground, then shrink away)
 *  3. footprints — instanced boot-print decals in a ring buffer, fading out
 * Everything is spawned once and animated on the GPU; no per-frame allocations.
 */
import * as THREE from 'three';
import { MOON_DIRECTION, type ArtHandle, type QualitySettings } from '../common';
import { TAU, clamp } from './kit';
import { ParticlePool, SHAPE_GLOW, SHAPE_PUFF, SHAPE_SPARKLE } from './particles';

export interface EffectsHandle extends ArtHandle<THREE.Group> {
  /** Burst of twinkling HDR sparkles (default gold, 24). */
  sparkle(position: THREE.Vector3, color?: string, count?: number): void;
  /** Confetti cannon pop that rains over `radius` m (default 6 m, 4000 ms). */
  confetti(center: THREE.Vector3, radius?: number, durationMs?: number): void;
  /** Boot print at ground level; `dir` = facing (rotation.y). */
  footprint(x: number, z: number, dir: number, side: 'L' | 'R'): void;
  /** Soft puff of kicked-up snow. */
  snowPuff(position: THREE.Vector3): void;
}

// ─────────────────────────────── confetti ───────────────────────────────

const CONFETTI_DRAG = 2.6;

const CONFETTI_VERT = /* glsl */ `
uniform float uTime;
attribute vec4 iA; // x0 y0 z0 t0
attribute vec4 iB; // vx vy vz landAge
attribute vec4 iC; // spin axis xyz, spin rate
attribute vec4 iD; // width height groundY life
attribute vec4 iE; // rgb, metal
attribute vec4 iF; // fall speed, phase, flutter amplitude, flutter frequency
varying vec3 vColor;
varying vec3 vNormalW;
varying vec3 vViewW;
varying float vMetal;
#include <fog_pars_vertex>

const float K = ${CONFETTI_DRAG.toFixed(2)};

vec3 rotAxis( vec3 v, vec3 a, float ang ) {
  float c = cos( ang );
  float s = sin( ang );
  return v * c + cross( a, v ) * s + a * dot( a, v ) * ( 1.0 - c );
}

void main() {
  float age = uTime - iA.w;
  float life = iD.w;
  vColor = vec3( 0.0 );
  vNormalW = vec3( 0.0, 1.0, 0.0 );
  vViewW = vec3( 0.0, 1.0, 0.0 );
  vMetal = 0.0;
  if ( age < 0.0 || age > life ) {
    gl_Position = vec4( 0.0, 0.0, 2.0, 1.0 );
    return;
  }
  float landAge = iB.w;
  float t = min( age, landAge );
  float e = ( 1.0 - exp( - K * t ) ) / K;
  float vt = iF.x;
  vec3 p = vec3( iA.x + iB.x * e, iA.y - vt * t + ( iB.y + vt ) * e, iA.z + iB.z * e );
  float fl = iF.z * smoothstep( 0.15, 0.8, t );
  p.x += fl * sin( iF.w * t + iF.y );
  p.z += fl * cos( iF.w * 0.83 * t + iF.y * 1.7 );
  float s = smoothstep( 0.0, 0.06, age ) * ( 1.0 - smoothstep( life - 0.6, life, age ) );
  vec3 lp = vec3( position.x * iD.x, position.y * iD.y, 0.0 ) * s;
  vec3 nrm = vec3( 0.0, 0.0, 1.0 );
  if ( age >= landAge ) {
    float cy = cos( iF.y );
    float sy = sin( iF.y );
    lp = vec3( lp.x * cy - lp.y * sy, 0.0, lp.x * sy + lp.y * cy );
    nrm = vec3( 0.0, 1.0, 0.0 );
    p.y = iD.z + 0.012 + fract( iF.y * 3.1 ) * 0.006;
  } else {
    float ang = iC.w * t + iF.y;
    lp = rotAxis( lp, iC.xyz, ang );
    nrm = rotAxis( nrm, iC.xyz, ang );
  }
  vec4 world = modelMatrix * vec4( p + lp, 1.0 );
  vec4 mvPosition = viewMatrix * world;
  gl_Position = projectionMatrix * mvPosition;
  vNormalW = normalize( mat3( modelMatrix ) * nrm );
  vViewW = cameraPosition - world.xyz;
  vColor = iE.rgb;
  vMetal = iE.w;
  #include <fog_vertex>
}
`;

const CONFETTI_FRAG = /* glsl */ `
uniform vec3 uLightDir;
uniform vec3 uLightColor;
uniform vec3 uAmbient;
varying vec3 vColor;
varying vec3 vNormalW;
varying vec3 vViewW;
varying float vMetal;
#include <fog_pars_fragment>

void main() {
  vec3 n = normalize( vNormalW );
  vec3 v = normalize( vViewW );
  if ( dot( n, v ) < 0.0 ) n = - n;
  float ndl = max( dot( n, uLightDir ), 0.0 );
  vec3 col = vColor * ( uAmbient + uLightColor * ndl * ( 1.0 - 0.5 * vMetal ) );
  // foil: sharp moon highlight + flashes when a piece turns toward the camera
  vec3 h = normalize( uLightDir + v );
  float spec = pow( max( dot( n, h ), 0.0 ), 48.0 );
  float glint = pow( max( dot( n, v ), 0.0 ), 10.0 );
  col += vMetal * ( uLightColor * spec * 3.0 + vColor * glint * 1.4 );
  gl_FragColor = vec4( col, 1.0 );
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  #include <fog_fragment>
}
`;

const CONFETTI_COLORS: [string, number][] = [
  ['#ff3d5a', 0],
  ['#ffc93c', 0],
  ['#2ed573', 0],
  ['#3fa9ff', 0],
  ['#ff6fb5', 0],
  ['#e8ecf5', 0],
  ['#a66bff', 0],
  ['#ff8c2b', 0],
  ['#f6c453', 1],
  ['#dfe7ff', 1],
  ['#ff4d6d', 1],
];

// ─────────────────────────────── footprints ───────────────────────────────

const PRINT_LIFE = 14;
/** quad size (m); the print itself covers ~84% × 92% of it */
const PRINT_QUAD_W = 0.167;
const PRINT_QUAD_L = 0.283;

const FOOT_VERT = /* glsl */ `
uniform float uTime;
uniform float uSerial;
uniform float uCap;
uniform float uLife;
uniform vec2 uSize;
attribute vec4 iA; // x z dir t0
attribute vec2 iB; // side (+1 R, -1 L), serial
varying vec2 vUv;
varying float vAlpha;
#include <fog_pars_vertex>

void main() {
  float age = uTime - iA.w;
  float a = smoothstep( 0.0, 0.12, age ) * ( 1.0 - smoothstep( uLife * 0.55, uLife, age ) );
  // fade the oldest slots before the ring buffer reuses them
  a *= 1.0 - smoothstep( uCap - 40.0, uCap - 2.0, uSerial - iB.y );
  vUv = vec2( 0.0 );
  vAlpha = 0.0;
  if ( age < 0.0 || a <= 0.001 ) {
    gl_Position = vec4( 0.0, 0.0, 2.0, 1.0 );
    return;
  }
  float h = fract( sin( iB.y * 12.9898 ) * 43758.5453 );
  float dir = iA.z + ( h - 0.5 ) * 0.12;
  float sc = 0.94 + 0.12 * fract( h * 7.31 );
  vec2 l = vec2( position.x * uSize.x, position.y * uSize.y ) * sc;
  float c = cos( dir );
  float s = sin( dir );
  vec3 wp = vec3( iA.x + l.x * c + l.y * s, 0.02, iA.y - l.x * s + l.y * c );
  vUv = vec2( iB.x > 0.0 ? uv.x : 1.0 - uv.x, uv.y );
  vAlpha = a;
  vec4 mvPosition = modelViewMatrix * vec4( wp, 1.0 );
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}
`;

const FOOT_FRAG = /* glsl */ `
uniform sampler2D uMap;
uniform vec3 uTint;
uniform vec3 uRim;
varying vec2 vUv;
varying float vAlpha;
#include <fog_pars_fragment>

void main() {
  vec4 m = texture2D( uMap, vUv );
  float f = 1.0;
  #ifdef USE_FOG
    #ifdef FOG_EXP2
      f = exp( - fogDensity * fogDensity * vFogDepth * vFogDepth );
    #else
      f = 1.0 - smoothstep( fogNear, fogFar, vFogDepth );
    #endif
  #endif
  float a = m.r * 0.42 * vAlpha * f;
  // premultiplied: darkened, slightly blue print + a faint lit rim of pushed-up snow
  gl_FragColor = vec4( uTint * a + uRim * ( m.g * vAlpha * f ), a );
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

function smin(a: number, b: number, k: number): number {
  const h = clamp(0.5 + (0.5 * (b - a)) / k, 0, 1);
  return b + (a - b) * h - k * h * (1 - h);
}

function ellipseSdf(px: number, py: number, cx: number, cy: number, rx: number, ry: number): number {
  const x = (px - cx) / rx;
  const y = (py - cy) / ry;
  return (Math.hypot(x, y) - 1) * Math.min(rx, ry);
}

function capsuleSdf(px: number, py: number, ax: number, ay: number, bx: number, by: number, r: number): number {
  const pax = px - ax;
  const pay = py - ay;
  const bax = bx - ax;
  const bay = by - ay;
  const h = clamp((pax * bax + pay * bay) / (bax * bax + bay * bay), 0, 1);
  return Math.hypot(pax - bax * h, pay - bay * h) - r;
}

/** Right boot print (inner side at +u): R = depth, G = pushed-up rim. */
function createFootprintTexture(): THREE.DataTexture {
  const W = 64;
  const H = 128;
  const data = new Uint8Array(W * H * 4);
  for (let j = 0; j < H; j++) {
    for (let i = 0; i < W; i++) {
      const px = ((i + 0.5) / W - 0.5) * PRINT_QUAD_W;
      const py = ((j + 0.5) / H - 0.5) * PRINT_QUAD_L;
      const fore = ellipseSdf(px, py, 0.006, 0.055, 0.068, 0.075);
      const heel = ellipseSdf(px, py, -0.002, -0.082, 0.056, 0.05);
      const arch = capsuleSdf(px, py, -0.012, -0.06, -0.004, 0.03, 0.05);
      const d = smin(smin(fore, heel, 0.025), arch, 0.025);
      const inside = clamp((0.003 - d) / 0.006, 0, 1);
      // chevron lugs, a shallower instep, deeper walls
      const lugT = (py + Math.abs(px) * 0.6) / 0.018;
      const lug = lugT - Math.floor(lugT) < 0.55 ? 1 : 0;
      const instep = 1 - 0.4 * Math.exp(-(((py + 0.025) / 0.022) ** 2));
      const wall = clamp((d + 0.012) / 0.012, 0, 1);
      const depth = inside * clamp((0.68 + 0.26 * lug) * instep + 0.18 * wall, 0, 1);
      const rim = clamp(d / 0.006, 0, 1) * (1 - clamp((d - 0.008) / 0.014, 0, 1));
      const o = (j * W + i) * 4;
      data[o] = Math.round(depth * 255);
      data[o + 1] = Math.round(rim * 255);
      data[o + 2] = 0;
      data[o + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(data, W, H, THREE.RGBAFormat);
  tex.colorSpace = THREE.NoColorSpace;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

/** Ring-buffer dirty range tracker for a set of instanced attributes. */
class DirtyRange {
  private lo = Number.POSITIVE_INFINITY;
  private hi = -1;
  private full = false;
  constructor(private readonly attrs: THREE.BufferAttribute[]) {}
  mark(i: number): void {
    if (i < this.lo) this.lo = i;
    if (i > this.hi) this.hi = i;
  }
  markAll(): void {
    this.full = true;
    this.hi = Math.max(this.hi, 0);
  }
  flush(): void {
    if (this.hi < 0) return;
    for (let k = 0; k < this.attrs.length; k++) {
      const a = this.attrs[k];
      if (this.full) a.clearUpdateRanges();
      else a.addUpdateRange(this.lo * a.itemSize, (this.hi - this.lo + 1) * a.itemSize);
      a.needsUpdate = true;
    }
    this.lo = Number.POSITIVE_INFINITY;
    this.hi = -1;
    this.full = false;
  }
}

function instanced(arr: Float32Array, size: number): THREE.InstancedBufferAttribute {
  const a = new THREE.InstancedBufferAttribute(arr, size);
  a.setUsage(THREE.DynamicDrawUsage);
  return a;
}

export function createEffects(q: QualitySettings): EffectsHandle {
  const object = new THREE.Group();
  object.name = 'effects';
  let time = 0;

  // ── 1. particles ──
  const pool = new ParticlePool(Math.max(512, Math.round(1800 * q.particles)), 'effects-particles');
  object.add(pool.points);
  const sparkleScale = clamp(q.particles * 1.15, 0.45, 1);
  const puffScale = clamp(q.particles * 1.2, 0.5, 1);
  const col = new THREE.Color();

  // ── 2. confetti ──
  const capC = Math.max(150, Math.round(500 * q.particles));
  const plane = new THREE.PlaneGeometry(1, 1);
  const cGeo = new THREE.InstancedBufferGeometry();
  cGeo.setIndex(plane.getIndex());
  cGeo.setAttribute('position', plane.getAttribute('position'));
  cGeo.setAttribute('uv', plane.getAttribute('uv'));
  const cA = new Float32Array(capC * 4);
  const cB = new Float32Array(capC * 4);
  const cC = new Float32Array(capC * 4);
  const cD = new Float32Array(capC * 4);
  const cE = new Float32Array(capC * 4);
  const cF = new Float32Array(capC * 4);
  const cAttrs = [instanced(cA, 4), instanced(cB, 4), instanced(cC, 4), instanced(cD, 4), instanced(cE, 4), instanced(cF, 4)];
  ['iA', 'iB', 'iC', 'iD', 'iE', 'iF'].forEach((name, k) => cGeo.setAttribute(name, cAttrs[k]));
  cGeo.instanceCount = 0;
  const cDirty = new DirtyRange(cAttrs);
  const cUniforms = THREE.UniformsUtils.merge([
    THREE.UniformsLib.fog,
    {
      uTime: { value: 0 },
      uLightDir: { value: MOON_DIRECTION.clone().normalize() },
      uLightColor: { value: new THREE.Color(0.62, 0.68, 0.85) },
      uAmbient: { value: new THREE.Color(0.36, 0.34, 0.42) },
    },
  ]);
  const cMat = new THREE.ShaderMaterial({
    name: 'confetti',
    uniforms: cUniforms,
    vertexShader: CONFETTI_VERT,
    fragmentShader: CONFETTI_FRAG,
    side: THREE.DoubleSide,
    fog: true,
  });
  const cMesh = new THREE.Mesh(cGeo, cMat);
  cMesh.name = 'confetti';
  cMesh.frustumCulled = false;
  cMesh.visible = false;
  object.add(cMesh);
  const confettiColors = CONFETTI_COLORS.map(([hex, metal]) => ({ c: new THREE.Color(hex), metal }));
  let cCursor = 0;
  let cWritten = 0;
  let cAliveUntil = Number.NEGATIVE_INFINITY;

  // ── 3. footprints ──
  const capF = q.tier === 'low' ? 140 : 200;
  const fGeo = new THREE.InstancedBufferGeometry();
  fGeo.setIndex(plane.getIndex());
  fGeo.setAttribute('position', plane.getAttribute('position'));
  fGeo.setAttribute('uv', plane.getAttribute('uv'));
  const fA = new Float32Array(capF * 4);
  const fB = new Float32Array(capF * 2);
  const fAttrs = [instanced(fA, 4), instanced(fB, 2)];
  fGeo.setAttribute('iA', fAttrs[0]);
  fGeo.setAttribute('iB', fAttrs[1]);
  fGeo.instanceCount = 0;
  const fDirty = new DirtyRange(fAttrs);
  const printTex = createFootprintTexture();
  const fUniforms = THREE.UniformsUtils.merge([
    THREE.UniformsLib.fog,
    {
      uTime: { value: 0 },
      uSerial: { value: 0 },
      uCap: { value: capF },
      uLife: { value: PRINT_LIFE },
      uSize: { value: new THREE.Vector2(PRINT_QUAD_W, PRINT_QUAD_L) },
      uMap: { value: null },
      uTint: { value: new THREE.Color(0.035, 0.05, 0.12) },
      uRim: { value: new THREE.Color(0.05, 0.055, 0.07) },
    },
  ]);
  fUniforms.uMap.value = printTex; // (merge clones textures — assign after)
  const fMat = new THREE.ShaderMaterial({
    name: 'footprints',
    uniforms: fUniforms,
    vertexShader: FOOT_VERT,
    fragmentShader: FOOT_FRAG,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    fog: true,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
    blending: THREE.CustomBlending,
    blendEquation: THREE.AddEquation,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneMinusSrcAlphaFactor,
    blendSrcAlpha: THREE.ZeroFactor,
    blendDstAlpha: THREE.OneFactor,
  });
  const fMesh = new THREE.Mesh(fGeo, fMat);
  fMesh.name = 'footprints';
  fMesh.frustumCulled = false;
  fMesh.renderOrder = 1;
  fMesh.visible = false;
  object.add(fMesh);
  let fCursor = 0;
  let fSerial = 0;
  let fAliveUntil = Number.NEGATIVE_INFINITY;

  function sparkle(position: THREE.Vector3, color = '#ffd36b', count = 24): void {
    col.set(color);
    const lum = 0.2126 * col.r + 0.7152 * col.g + 0.0722 * col.b;
    const g = clamp(2.2 / Math.max(lum, 0.05), 1, 9);
    const px = position.x;
    const py = position.y;
    const pz = position.z;
    // soft central flash
    let p = pool.begin();
    p.x = px;
    p.y = py;
    p.z = pz;
    p.life = 0.28;
    p.r = col.r * g * 0.5;
    p.g = col.g * g * 0.5;
    p.b = col.b * g * 0.5;
    p.size = 1.1;
    p.sizeEnd = 1.6;
    p.fadeIn = 0.02;
    p.fadeOut = 0.15;
    pool.commit();
    const nCount = Math.max(4, Math.round(count * sparkleScale));
    for (let i = 0; i < nCount; i++) {
      p = pool.begin();
      const a = Math.random() * TAU;
      const y = -0.25 + Math.random() * 1.1;
      const r = Math.sqrt(Math.max(0, 1 - Math.min(1, y * y)));
      const sp = 1.1 + Math.random() * 2.3;
      p.x = px + (Math.random() - 0.5) * 0.15;
      p.y = py + (Math.random() - 0.5) * 0.15;
      p.z = pz + (Math.random() - 0.5) * 0.15;
      p.vx = Math.cos(a) * r * sp;
      p.vy = y * sp;
      p.vz = Math.sin(a) * r * sp;
      p.drag = 3.2;
      p.gravity = Math.random() < 0.5 ? -0.35 : 1.3;
      p.life = 0.55 + Math.random() * 0.75;
      const w = Math.random() * 0.35; // a touch of white-hot
      const gg = g * (0.75 + Math.random() * 0.5);
      p.r = (col.r + (1 - col.r) * w) * gg;
      p.g = (col.g + (1 - col.g) * w) * gg;
      p.b = (col.b + (1 - col.b) * w) * gg;
      p.size = 0.09 + Math.random() * 0.13;
      p.sizeEnd = 0.3;
      p.twinkle = 0.8;
      p.flash = 1.5;
      p.fadeIn = 0.04;
      p.fadeOut = 0.45;
      p.shape = Math.random() < 0.45 ? SHAPE_SPARKLE : SHAPE_GLOW;
      pool.commit();
    }
  }

  function snowPuff(position: THREE.Vector3): void {
    const px = position.x;
    const py = position.y;
    const pz = position.z;
    const nPuff = Math.max(5, Math.round(11 * puffScale));
    for (let i = 0; i < nPuff; i++) {
      const p = pool.begin();
      const a = Math.random() * TAU;
      const sp = 0.6 + Math.random() * 1.3;
      p.x = px + (Math.random() - 0.5) * 0.16;
      p.y = py + (Math.random() - 0.5) * 0.08;
      p.z = pz + (Math.random() - 0.5) * 0.16;
      p.vx = Math.cos(a) * sp;
      p.vy = 0.6 + Math.random() * 1.2;
      p.vz = Math.sin(a) * sp;
      p.drag = 3.8;
      p.gravity = 2.4;
      p.life = 0.55 + Math.random() * 0.45;
      const b = 0.72 * (0.85 + Math.random() * 0.25); // premultiplied by alpha 0.72
      p.r = 0.55 * b;
      p.g = 0.6 * b;
      p.b = 0.74 * b;
      p.alpha = 0.72;
      p.size = 0.22 + Math.random() * 0.22;
      p.sizeEnd = 2.0;
      p.fadeIn = 0.06;
      p.fadeOut = 0.25;
      p.shape = SHAPE_PUFF;
      pool.commit();
    }
    const nGlint = Math.max(2, Math.round(5 * puffScale));
    for (let i = 0; i < nGlint; i++) {
      const p = pool.begin();
      const a = Math.random() * TAU;
      const sp = 0.5 + Math.random() * 1.2;
      p.x = px;
      p.y = py + 0.05;
      p.z = pz;
      p.vx = Math.cos(a) * sp;
      p.vy = 1 + Math.random() * 1.4;
      p.vz = Math.sin(a) * sp;
      p.drag = 2.5;
      p.gravity = 2.0;
      p.life = 0.4 + Math.random() * 0.35;
      p.r = 1.5;
      p.g = 1.65;
      p.b = 2.0;
      p.size = 0.06 + Math.random() * 0.04;
      p.sizeEnd = 0.5;
      p.twinkle = 1;
      p.flash = 0.5;
      p.shape = SHAPE_SPARKLE;
      pool.commit();
    }
  }

  function confetti(center: THREE.Vector3, radius = 6, durationMs = 4000): void {
    const cx = center.x;
    const cy = center.y;
    const cz = center.z;
    const R = Math.max(0.5, radius);
    const D = Math.max(1.5, durationMs / 1000);
    const count = clamp(Math.round(capC * 0.62 * clamp(R / 8, 0.6, 1.5)), 40, capC);
    const pops = D > 2.5 ? 3 : 2;
    const K = CONFETTI_DRAG;
    const ground = cy + 0.012;
    for (let i = 0; i < count; i++) {
      const s = cCursor;
      cCursor = (cCursor + 1) % capC;
      if (cCursor === 0) cDirty.markAll();
      cWritten++;
      const tp = (i % pops) * 0.32 + Math.random() * 0.08;
      const t0 = time + tp;
      const a = Math.random() * TAU;
      const rs = R * 0.1 * Math.sqrt(Math.random());
      const x0 = cx + Math.cos(a) * rs;
      const z0 = cz + Math.sin(a) * rs;
      const y0 = cy + 0.5 + Math.random() * 0.5;
      const a2 = Math.random() * TAU;
      const rt = R * 0.95 * Math.sqrt(Math.random());
      const vx = Math.cos(a2) * rt * K;
      const vz = Math.sin(a2) * rt * K;
      const h = 2.5 + 1.5 * Math.random();
      const vt = 0.85 + 0.75 * Math.random();
      const vy = K * h - vt;
      // landing age: y(t) = y0 − vt·t + (vy + vt)(1 − e^(−Kt))/K = ground (Newton from the descent)
      const tApex = Math.log((vy + vt) / vt) / K;
      const yApex = y0 - vt * tApex + ((vy + vt) * (1 - Math.exp(-K * tApex))) / K;
      let t = tApex + Math.max(0, yApex - ground) / vt;
      for (let it = 0; it < 6; it++) {
        const e = Math.exp(-K * t);
        const f = y0 - vt * t + ((vy + vt) * (1 - e)) / K - ground;
        const df = -vt + (vy + vt) * e;
        t -= f / Math.min(df, -0.05);
      }
      const land = Math.max(0.1, t);
      const life = Math.max(0.8, D - tp + Math.random() * 0.5);
      const ct = Math.random() * 2 - 1;
      const phi = Math.random() * TAU;
      const st = Math.sqrt(1 - ct * ct);
      const pick = confettiColors[Math.floor(Math.random() * confettiColors.length)];
      const strip = Math.random() < 0.3;
      const o = s * 4;
      cA[o] = x0;
      cA[o + 1] = y0;
      cA[o + 2] = z0;
      cA[o + 3] = t0;
      cB[o] = vx;
      cB[o + 1] = vy;
      cB[o + 2] = vz;
      cB[o + 3] = land;
      cC[o] = st * Math.cos(phi);
      cC[o + 1] = ct;
      cC[o + 2] = st * Math.sin(phi);
      cC[o + 3] = (6 + Math.random() * 8) * (Math.random() < 0.5 ? -1 : 1);
      cD[o] = strip ? 0.022 + Math.random() * 0.008 : 0.034 + Math.random() * 0.016;
      cD[o + 1] = strip ? 0.11 + Math.random() * 0.04 : 0.055 + Math.random() * 0.03;
      cD[o + 2] = cy;
      cD[o + 3] = life;
      const shade = pick.metal ? 1 : 0.82 + Math.random() * 0.18;
      cE[o] = pick.c.r * shade;
      cE[o + 1] = pick.c.g * shade;
      cE[o + 2] = pick.c.b * shade;
      cE[o + 3] = pick.metal;
      cF[o] = vt;
      cF[o + 1] = Math.random() * TAU;
      cF[o + 2] = 0.1 + Math.random() * 0.2;
      cF[o + 3] = 3 + Math.random() * 3.5;
      cDirty.mark(s);
      if (t0 + life > cAliveUntil) cAliveUntil = t0 + life;
    }
    cGeo.instanceCount = Math.min(cWritten, capC);
    cMesh.visible = true;
  }

  function footprint(x: number, z: number, dir: number, side: 'L' | 'R'): void {
    const s = fCursor;
    fCursor = (fCursor + 1) % capF;
    fSerial++;
    fA[s * 4] = x;
    fA[s * 4 + 1] = z;
    fA[s * 4 + 2] = dir;
    fA[s * 4 + 3] = time;
    fB[s * 2] = side === 'L' ? -1 : 1;
    fB[s * 2 + 1] = fSerial;
    fDirty.mark(s);
    fUniforms.uSerial.value = fSerial;
    fGeo.instanceCount = Math.min(fSerial, capF);
    fAliveUntil = time + PRINT_LIFE;
    fMesh.visible = true;
  }

  return {
    object,
    sparkle,
    confetti,
    footprint,
    snowPuff,
    update(_dt: number, elapsed: number) {
      time = elapsed;
      pool.update(elapsed);
      cUniforms.uTime.value = elapsed;
      cDirty.flush();
      cMesh.visible = elapsed < cAliveUntil;
      fUniforms.uTime.value = elapsed;
      fDirty.flush();
      fMesh.visible = fSerial > 0 && elapsed < fAliveUntil;
    },
    dispose() {
      object.remove(pool.points, cMesh, fMesh);
      pool.dispose();
      cGeo.dispose();
      cMat.dispose();
      fGeo.dispose();
      fMat.dispose();
      printTex.dispose();
      plane.dispose();
    },
  };
}
