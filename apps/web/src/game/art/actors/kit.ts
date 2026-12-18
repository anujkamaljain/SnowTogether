/**
 * Internal toolkit shared by the actor art modules (characters, ornaments, tree, gifts, FX).
 * Not part of the public API — see index.ts.
 *
 *  - GeoBuilder: merges many procedural parts into ONE BufferGeometry carrying
 *    vertex colour, a secondary pattern colour, per-vertex PBR parameters and
 *    (optionally) skin weights. One geometry + one material = one draw call.
 *  - createKitMaterial: MeshStandard/MeshPhysical "uber" material that reads those
 *    per-vertex parameters (roughness, metalness, HDR emissive, fuzzy rim light),
 *    a pattern mask, and AO packed into the normal map alpha.
 *  - Procedural textures (generated once, cached): fabric detail atlas, pine
 *    needles, gift-wrap patterns, glow / sparkle / ring / starburst sprites.
 */
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { PALETTE, seeded } from '../common';

export const TAU = Math.PI * 2;

// ── math ────────────────────────────────────────────────────────────────────

export function clamp(x: number, a: number, b: number): number {
  return x < a ? a : x > b ? b : x;
}
export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}
export function smoothstep(e0: number, e1: number, x: number): number {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
}
/** Frame-rate independent exponential approach. */
export function damp(current: number, target: number, lambda: number, dt: number): number {
  return current + (target - current) * (1 - Math.exp(-lambda * dt));
}
export function fract(x: number): number {
  return x - Math.floor(x);
}
/** Cheap deterministic hash → [0,1). */
export function hash1(n: number): number {
  return fract(Math.sin(n * 127.1 + 311.7) * 43758.5453123);
}
/** Smooth 1D value noise, periodic over `period` integer steps. */
export function noise1(x: number, period = 1024, seed = 0): number {
  const i = Math.floor(x);
  const f = x - i;
  const a = hash1(((i % period) + period) % period + seed * 101.3);
  const b = hash1((((i + 1) % period) + period) % period + seed * 101.3);
  const u = f * f * (3 - 2 * f);
  return a + (b - a) * u;
}

/** sRGB hex → linear working-space colour. */
export function lin(hex: THREE.ColorRepresentation): THREE.Color {
  return new THREE.Color(hex);
}

// ── geometry builder ────────────────────────────────────────────────────────

export type ColorSource =
  | THREE.ColorRepresentation
  | 'attr'
  /** p, n = transformed position / normal; uv = the part's own (un-remapped) UV */
  | ((p: THREE.Vector3, n: THREE.Vector3, out: THREE.Color, uv: THREE.Vector2) => void);

export interface SkinSample {
  i0: number;
  i1: number;
  /** weight of i1 (i0 gets 1 - w1) */
  w1: number;
}
export type SkinSource = number | ((p: THREE.Vector3, out: SkinSample) => void);

export interface PartSpec {
  color: ColorSource;
  /** Pattern colour used where the material's mask is white. Defaults to `color`. */
  color2?: ColorSource;
  rough?: number;
  metal?: number;
  /** HDR emissive multiplier of the surface colour (2–8 glows with bloom). */
  emis?: number;
  /** Fuzzy rim / sheen amount. */
  rim?: number;
  /** Remap the part's own UVs (u, v) → final UVs. */
  uv?: (u: number, v: number, out: THREE.Vector2) => void;
  skin?: SkinSource;
  /** Optional per-vertex override of (rough, metal, emis, rim). */
  pbr?: (p: THREE.Vector3, n: THREE.Vector3, out: THREE.Vector4) => void;
}

const _p = new THREE.Vector3();
const _n = new THREE.Vector3();
const _c = new THREE.Color();
const _c2 = new THREE.Color();
const _uv = new THREE.Vector2();
const _uvRaw = new THREE.Vector2();
const _pbr = new THREE.Vector4();
const _skin: SkinSample = { i0: 0, i1: 0, w1: 0 };

function resolveColor(src: ColorSource, geo: THREE.BufferGeometry, i: number, out: THREE.Color): void {
  if (typeof src === 'function') {
    src(_p, _n, out, _uvRaw);
  } else if (src === 'attr') {
    const ca = geo.getAttribute('color');
    if (ca) out.setRGB(ca.getX(i), ca.getY(i), ca.getZ(i));
    else out.setRGB(1, 1, 1);
  } else {
    out.set(src);
  }
}

/**
 * Accumulates procedural parts (any three geometry) into one indexed geometry with
 * attributes: position, normal, uv, color, color2, pbr(vec4) [, skinIndex, skinWeight].
 */
export class GeoBuilder {
  private P: number[] = [];
  private N: number[] = [];
  private UV: number[] = [];
  private C: number[] = [];
  private C2: number[] = [];
  private PBR: number[] = [];
  private SI: number[] = [];
  private SW: number[] = [];
  private I: number[] = [];
  private count = 0;

  constructor(readonly skinned = false) {}

  get vertexCount(): number {
    return this.count;
  }

  /** Adds `geo` (consumed & disposed) transformed by `matrix`. */
  add(geo: THREE.BufferGeometry, spec: PartSpec, matrix?: THREE.Matrix4): this {
    if (matrix) geo.applyMatrix4(matrix);
    if (!geo.getAttribute('normal')) geo.computeVertexNormals();
    const pos = geo.getAttribute('position');
    const nor = geo.getAttribute('normal');
    const uv = geo.getAttribute('uv');
    const base = this.count;
    const rough = spec.rough ?? 0.7;
    const metal = spec.metal ?? 0;
    const emis = spec.emis ?? 0;
    const rim = spec.rim ?? 0.3;
    const constColor = typeof spec.color !== 'function' && spec.color !== 'attr';
    if (constColor) _c.set(spec.color as THREE.ColorRepresentation);
    const c2src = spec.color2 ?? spec.color;
    const constColor2 = typeof c2src !== 'function' && c2src !== 'attr';
    if (constColor2) _c2.set(c2src as THREE.ColorRepresentation);
    const constSkin = typeof spec.skin === 'number' ? spec.skin : -1;

    for (let i = 0; i < pos.count; i++) {
      _p.fromBufferAttribute(pos, i);
      _n.fromBufferAttribute(nor, i).normalize();
      this.P.push(_p.x, _p.y, _p.z);
      this.N.push(_n.x, _n.y, _n.z);
      if (uv) _uv.set(uv.getX(i), uv.getY(i));
      else _uv.set(0, 0);
      _uvRaw.copy(_uv);
      if (spec.uv) spec.uv(_uv.x, _uv.y, _uv);
      this.UV.push(_uv.x, _uv.y);
      if (!constColor) resolveColor(spec.color, geo, i, _c);
      if (!constColor2) resolveColor(c2src, geo, i, _c2);
      this.C.push(_c.r, _c.g, _c.b);
      this.C2.push(_c2.r, _c2.g, _c2.b);
      _pbr.set(rough, metal, emis, rim);
      if (spec.pbr) spec.pbr(_p, _n, _pbr);
      this.PBR.push(_pbr.x, _pbr.y, _pbr.z, _pbr.w);
      if (this.skinned) {
        if (constSkin >= 0) {
          _skin.i0 = constSkin;
          _skin.i1 = constSkin;
          _skin.w1 = 0;
        } else if (typeof spec.skin === 'function') {
          spec.skin(_p, _skin);
        } else {
          _skin.i0 = 0;
          _skin.i1 = 0;
          _skin.w1 = 0;
        }
        this.SI.push(_skin.i0, _skin.i1, 0, 0);
        this.SW.push(1 - _skin.w1, _skin.w1, 0, 0);
      }
    }
    const index = geo.getIndex();
    if (index) {
      for (let i = 0; i < index.count; i++) this.I.push(base + index.getX(i));
    } else {
      for (let i = 0; i < pos.count; i++) this.I.push(base + i);
    }
    this.count += pos.count;
    geo.dispose();
    return this;
  }

  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.P, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.N, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.UV, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.C, 3));
    g.setAttribute('color2', new THREE.Float32BufferAttribute(this.C2, 3));
    g.setAttribute('pbr', new THREE.Float32BufferAttribute(this.PBR, 4));
    if (this.skinned) {
      g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(this.SI, 4));
      g.setAttribute('skinWeight', new THREE.Float32BufferAttribute(this.SW, 4));
    }
    g.setIndex(this.count > 65535 ? new THREE.Uint32BufferAttribute(this.I, 1) : new THREE.Uint16BufferAttribute(this.I, 1));
    g.computeBoundingBox();
    g.computeBoundingSphere();
    return g;
  }
}

// ── geometry helpers ────────────────────────────────────────────────────────

/** Segment count scaled by quality detail (never below `min`). */
export function seg(n: number, detail: number, min = 3): number {
  return Math.max(min, Math.round(n * detail));
}

/** Smooth (Catmull-Rom) lathe around +Y from [radius, y] control points. */
export function lathe(profile: [number, number][], radial: number, samples = 0): THREE.BufferGeometry {
  let pts = profile.map(([r, y]) => new THREE.Vector2(Math.max(r, 0), y));
  if (samples > pts.length) {
    const curve = new THREE.SplineCurve(pts);
    pts = curve.getPoints(samples - 1).map((v) => new THREE.Vector2(Math.max(v.x, 0), v.y));
  }
  return new THREE.LatheGeometry(pts, radial);
}

export interface TubeOptions {
  radius: number | ((t: number) => number);
  /** cross-section aspect (width multiplier along the frame normal) */
  aspect?: number | ((t: number) => number);
  radial?: number;
  segments?: number;
  capStart?: boolean;
  capEnd?: boolean;
  /** fixed "up" for the frame (avoids Frenet twisting on planar curves) */
  up?: THREE.Vector3;
}

/**
 * Tube with variable radius along a curve. UV: u = t along the length, v = around.
 * Optional end caps (fan). Indexed.
 */
export function tube(curve: THREE.Curve<THREE.Vector3>, o: TubeOptions): THREE.BufferGeometry {
  const radial = o.radial ?? 8;
  const segments = o.segments ?? 24;
  const P: number[] = [];
  const N: number[] = [];
  const UV: number[] = [];
  const I: number[] = [];
  const rad = typeof o.radius === 'function' ? o.radius : () => o.radius as number;
  const asp = o.aspect === undefined ? () => 1 : typeof o.aspect === 'function' ? o.aspect : () => o.aspect as number;
  const frames = curve.computeFrenetFrames(segments, false);
  const pt = new THREE.Vector3();
  const nrm = new THREE.Vector3();
  const bin = new THREE.Vector3();
  const tmp = new THREE.Vector3();
  for (let i = 0; i <= segments; i++) {
    const t = i / segments;
    curve.getPointAt(t, pt);
    if (o.up) {
      const tan = frames.tangents[i];
      bin.crossVectors(tan, o.up);
      if (bin.lengthSq() < 1e-8) bin.set(1, 0, 0);
      bin.normalize();
      nrm.crossVectors(bin, tan).normalize();
    } else {
      nrm.copy(frames.normals[i]);
      bin.copy(frames.binormals[i]);
    }
    const r = rad(t);
    const a = asp(t);
    for (let j = 0; j <= radial; j++) {
      const ang = (j / radial) * TAU;
      const cs = Math.cos(ang);
      const sn = Math.sin(ang);
      tmp.copy(nrm).multiplyScalar(cs * r * a).addScaledVector(bin, sn * r);
      P.push(pt.x + tmp.x, pt.y + tmp.y, pt.z + tmp.z);
      // normal of an elliptic section
      tmp.copy(nrm).multiplyScalar(cs / Math.max(a, 1e-3)).addScaledVector(bin, sn).normalize();
      N.push(tmp.x, tmp.y, tmp.z);
      UV.push(t, j / radial);
    }
  }
  for (let i = 0; i < segments; i++) {
    for (let j = 0; j < radial; j++) {
      const a = i * (radial + 1) + j;
      const b = (i + 1) * (radial + 1) + j;
      I.push(a, b, a + 1, b, b + 1, a + 1);
    }
  }
  const addCap = (end: boolean) => {
    const t = end ? 1 : 0;
    curve.getPointAt(t, pt);
    const tan = curve.getTangentAt(t, new THREE.Vector3());
    if (!end) tan.negate();
    const center = P.length / 3;
    P.push(pt.x, pt.y, pt.z);
    N.push(tan.x, tan.y, tan.z);
    UV.push(t, 0.5);
    const ring = end ? segments * (radial + 1) : 0;
    const start = P.length / 3;
    for (let j = 0; j <= radial; j++) {
      const k = ring + j;
      P.push(P[k * 3], P[k * 3 + 1], P[k * 3 + 2]);
      N.push(tan.x, tan.y, tan.z);
      UV.push(t, j / radial);
    }
    for (let j = 0; j < radial; j++) {
      if (end) I.push(center, start + j, start + j + 1);
      else I.push(center, start + j + 1, start + j);
    }
  };
  if (o.capStart) addCap(false);
  if (o.capEnd) addCap(true);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(N, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(UV, 2));
  g.setIndex(I);
  return g;
}

/** Catmull-Rom curve through points. */
export function curveOf(points: [number, number, number][], tension = 0.5): THREE.CatmullRomCurve3 {
  return new THREE.CatmullRomCurve3(
    points.map(([x, y, z]) => new THREE.Vector3(x, y, z)),
    false,
    'catmullrom',
    tension,
  );
}

export function ellipsoid(rx: number, ry: number, rz: number, w: number, h: number): THREE.BufferGeometry {
  const g = new THREE.SphereGeometry(1, w, h);
  g.scale(rx, ry, rz);
  return g;
}

export function roundedBox(w: number, h: number, d: number, segments: number, radius: number): THREE.BufferGeometry {
  return new RoundedBoxGeometry(w, h, d, segments, radius);
}

/** 5-point (or n-point) star outline. */
export function starShape(outer: number, inner: number, points = 5): THREE.Shape {
  const s = new THREE.Shape();
  for (let i = 0; i < points * 2; i++) {
    const r = i % 2 === 0 ? outer : inner;
    const a = (i / (points * 2)) * TAU + Math.PI / 2;
    const x = Math.cos(a) * r;
    const y = Math.sin(a) * r;
    if (i === 0) s.moveTo(x, y);
    else s.lineTo(x, y);
  }
  s.closePath();
  return s;
}

/** Plump heart outline centred near the origin, ~size wide. */
export function heartShape(size: number): THREE.Shape {
  const s = new THREE.Shape();
  const k = size / 2;
  s.moveTo(0, -0.95 * k);
  s.bezierCurveTo(-0.35 * k, -0.62 * k, -1.0 * k, -0.25 * k, -1.0 * k, 0.28 * k);
  s.bezierCurveTo(-1.0 * k, 0.78 * k, -0.42 * k, 0.98 * k, 0, 0.55 * k);
  s.bezierCurveTo(0.42 * k, 0.98 * k, 1.0 * k, 0.78 * k, 1.0 * k, 0.28 * k);
  s.bezierCurveTo(1.0 * k, -0.25 * k, 0.35 * k, -0.62 * k, 0, -0.95 * k);
  return s;
}

/** Matrix from position / euler / scale (allocation is fine: build-time only). */
export function mat(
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
  return new THREE.Matrix4().compose(
    new THREE.Vector3(x, y, z),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz, order)),
    new THREE.Vector3(sx, sy, sz),
  );
}

/** Displace vertices along their normal by f(p) (build-time). */
export function displace(geo: THREE.BufferGeometry, f: (p: THREE.Vector3) => number): THREE.BufferGeometry {
  const pos = geo.getAttribute('position');
  const nor = geo.getAttribute('normal');
  const p = new THREE.Vector3();
  const n = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    p.fromBufferAttribute(pos, i);
    n.fromBufferAttribute(nor, i);
    p.addScaledVector(n, f(p));
    pos.setXYZ(i, p.x, p.y, p.z);
  }
  geo.computeVertexNormals();
  return geo;
}

// ── uber material ───────────────────────────────────────────────────────────

/** Shared rim-light tint (moonlit sky). */
export const KIT_RIM_COLOR = { value: new THREE.Color(PALETTE.moonlight).multiplyScalar(0.42) };

export interface KitMaterialOptions {
  physical?: boolean;
  normalMap?: THREE.Texture | null;
  normalScale?: number;
  /** AO stored in the normal map's alpha: strength 0..1 */
  ao?: number;
  /** Pattern mask (R channel) → mix(color, color2). */
  mask?: THREE.Texture | null;
  rim?: number;
  side?: THREE.Side;
  transparent?: boolean;
  opacity?: number;
  clearcoat?: number;
  clearcoatRoughness?: number;
  sheen?: number;
  sheenColor?: THREE.ColorRepresentation;
  sheenRoughness?: number;
  iridescence?: number;
  envMapIntensity?: number;
  /** Instanced gift variant (per-instance wrap/ribbon/motif colours + pattern cell). */
  giftInstanced?: boolean;
  /** Snow glints on bright (snowy) vertex colours — costs a hash per pixel. */
  glints?: boolean;
  skinning?: boolean;
}

const KIT_VERTEX_PARS = /* glsl */ `
attribute vec4 pbr;
attribute vec3 color2;
varying vec4 vKitPbr;
varying vec3 vKitColor2;
#ifdef KIT_GIFT
attribute vec3 iWrap;
attribute vec3 iRibbon;
attribute vec3 iMotif;
attribute vec4 iCell;
varying float vKitGlow;
#endif
#ifdef KIT_GLINTS
varying vec3 vKitWorld;
#endif
`;

const KIT_VERTEX_MAIN = /* glsl */ `
vKitPbr = pbr;
vKitColor2 = color2;
#ifdef KIT_GIFT
  vColor = vec4( mix( iRibbon, iWrap, color.r ), 1.0 );
  vKitColor2 = mix( iRibbon, iMotif, color.r );
  #ifdef USE_MAP
    vMapUv = iCell.xy + uv * iCell.z;
  #endif
  vKitGlow = iCell.w;
#endif
`;

const KIT_FRAG_PARS = /* glsl */ `
varying vec4 vKitPbr;
varying vec3 vKitColor2;
uniform vec3 uKitRimColor;
uniform float uKitRim;
uniform float uKitAo;
#ifdef KIT_GIFT
varying float vKitGlow;
#endif
#ifdef KIT_GLINTS
varying vec3 vKitWorld;
uniform float uKitTime;
float kitHash( vec3 p ) {
  p = fract( p * 0.3183099 + 0.1 );
  p *= 17.0;
  return fract( p.x * p.y * p.z * ( p.x + p.y + p.z ) );
}
#endif
`;

/**
 * MeshStandard/MeshPhysical material reading the GeoBuilder attributes.
 * Program variants are selected with defines so three's program cache stays correct.
 */
export function createKitMaterial(o: KitMaterialOptions = {}): THREE.MeshStandardMaterial {
  const params: THREE.MeshPhysicalMaterialParameters = {
    color: 0xffffff,
    vertexColors: true,
    roughness: 1,
    metalness: 1,
    side: o.side ?? THREE.FrontSide,
    transparent: o.transparent ?? false,
    opacity: o.opacity ?? 1,
    envMapIntensity: o.envMapIntensity ?? 1,
  };
  if (o.normalMap) {
    params.normalMap = o.normalMap;
    params.normalScale = new THREE.Vector2(o.normalScale ?? 1, o.normalScale ?? 1);
  }
  if (o.mask) params.map = o.mask;
  let mat: THREE.MeshStandardMaterial;
  if (o.physical) {
    const pp: THREE.MeshPhysicalMaterialParameters = { ...params };
    if (o.clearcoat) {
      pp.clearcoat = o.clearcoat;
      pp.clearcoatRoughness = o.clearcoatRoughness ?? 0.08;
    }
    if (o.sheen) {
      pp.sheen = o.sheen;
      pp.sheenColor = new THREE.Color(o.sheenColor ?? 0xffffff);
      pp.sheenRoughness = o.sheenRoughness ?? 0.6;
    }
    if (o.iridescence) {
      pp.iridescence = o.iridescence;
      pp.iridescenceIOR = 1.32;
      pp.iridescenceThicknessMinimum = 180;
      pp.iridescenceThicknessMaximum = 520;
    }
    mat = new THREE.MeshPhysicalMaterial(pp);
  } else {
    mat = new THREE.MeshStandardMaterial(params);
  }
  const defines: Record<string, string> = {};
  if (o.mask) defines.KIT_MASK = '';
  if (o.normalMap && (o.ao ?? 0) > 0) defines.KIT_AO = '';
  if (o.giftInstanced) defines.KIT_GIFT = '';
  if (o.glints) defines.KIT_GLINTS = '';
  mat.defines = { ...(mat.defines ?? {}), ...defines };
  const rim = o.rim ?? 1;
  const ao = o.ao ?? 0;
  const glintTime = { value: 0 };
  mat.userData.kitTime = glintTime;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uKitRimColor = KIT_RIM_COLOR;
    shader.uniforms.uKitRim = { value: rim };
    shader.uniforms.uKitAo = { value: ao };
    shader.uniforms.uKitTime = glintTime;
    let vs = shader.vertexShader;
    vs = vs.replace('#include <common>', '#include <common>\n' + KIT_VERTEX_PARS);
    vs = vs.replace('#include <color_vertex>', '#include <color_vertex>\n' + KIT_VERTEX_MAIN);
    vs = vs.replace(
      '#include <project_vertex>',
      `#include <project_vertex>
#ifdef KIT_GLINTS
  vKitWorld = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz;
#endif`,
    );
    shader.vertexShader = vs;

    let fs = shader.fragmentShader;
    fs = fs.replace('#include <common>', '#include <common>\n' + KIT_FRAG_PARS);
    fs = fs.replace(
      '#include <map_fragment>',
      `#ifdef KIT_MASK
  float kitMask = texture2D( map, vMapUv ).r;
#else
  float kitMask = 0.0;
  #include <map_fragment>
#endif`,
    );
    fs = fs.replace(
      '#include <color_fragment>',
      `#if defined( USE_COLOR ) || defined( USE_COLOR_ALPHA )
  diffuseColor.rgb *= mix( vColor.rgb, vKitColor2, kitMask );
#endif`,
    );
    fs = fs.replace(
      '#include <roughnessmap_fragment>',
      '#include <roughnessmap_fragment>\n  roughnessFactor *= vKitPbr.x;',
    );
    fs = fs.replace(
      '#include <metalnessmap_fragment>',
      '#include <metalnessmap_fragment>\n  metalnessFactor *= vKitPbr.y;',
    );
    fs = fs.replace(
      '#include <emissivemap_fragment>',
      `#include <emissivemap_fragment>
  totalEmissiveRadiance += diffuseColor.rgb * vKitPbr.z;
#ifdef KIT_GIFT
  totalEmissiveRadiance += diffuseColor.rgb * vKitGlow;
#endif
#ifdef KIT_GLINTS
  {
    float snowy = smoothstep( 0.55, 0.8, min( diffuseColor.r, min( diffuseColor.g, diffuseColor.b ) ) );
    float h = kitHash( floor( vKitWorld * 55.0 ) );
    float facing = dot( normalize( vViewPosition ), vec3( 0.57, 0.62, 0.53 ) );
    float tw = step( 0.985, h ) * pow( max( 0.0, sin( h * 921.0 + facing * 40.0 + uKitTime * 1.7 ) ), 12.0 );
    totalEmissiveRadiance += vec3( 3.2 * tw * snowy );
  }
#endif`,
    );
    fs = fs.replace(
      '#include <aomap_fragment>',
      `#include <aomap_fragment>
#ifdef KIT_AO
  {
    float kitAo = mix( 1.0, texture2D( normalMap, vNormalMapUv ).a, uKitAo );
    reflectedLight.indirectDiffuse *= kitAo;
    reflectedLight.indirectSpecular *= kitAo;
    reflectedLight.directDiffuse *= mix( 1.0, kitAo, 0.55 );
  }
#endif`,
    );
    fs = fs.replace(
      '#include <opaque_fragment>',
      `{
    float kitFres = 1.0 - saturate( dot( normal, normalize( vViewPosition ) ) );
    kitFres *= kitFres * kitFres;
    outgoingLight += uKitRimColor * ( uKitRim * vKitPbr.w * kitFres ) * ( 0.45 + 0.55 * diffuseColor.rgb );
  }
  #include <opaque_fragment>`,
    );
    shader.fragmentShader = fs;
  };
  const key = 'kit2|' + Object.keys(defines).sort().join(',');
  mat.customProgramCacheKey = () => key;
  return mat;
}

// ── procedural textures ─────────────────────────────────────────────────────

function makeCanvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const g = c.getContext('2d')!;
  return [c, g];
}

/** Height field → RGBA (tangent-space normal in RGB, cavity AO in A). */
function heightToNormalAO(
  H: Float32Array,
  w: number,
  h: number,
  strengthAt: (y: number) => number,
  aoAt: (y: number) => number,
  bandRows = 0,
): Uint8Array {
  const out = new Uint8Array(w * h * 4);
  const at = (x: number, y: number) => H[y * w + ((x + w) % w)];
  for (let y = 0; y < h; y++) {
    let y0 = y - 1;
    let y1 = y + 1;
    if (bandRows > 0) {
      const band = Math.floor(y / bandRows);
      y0 = Math.max(band * bandRows, y0);
      y1 = Math.min(band * bandRows + bandRows - 1, y1);
    } else {
      y0 = (y0 + h) % h;
      y1 = y1 % h;
    }
    const s = strengthAt(y);
    const aoK = aoAt(y);
    for (let x = 0; x < w; x++) {
      const dx = (at(x + 1, y) - at(x - 1, y)) * 0.5 * s;
      const dy = ((H[y1 * w + x] - H[y0 * w + x]) / Math.max(1, y1 - y0)) * s;
      let nx = -dx;
      let ny = -dy;
      let nz = 1;
      const l = Math.hypot(nx, ny, nz);
      nx /= l;
      ny /= l;
      nz /= l;
      const o = (y * w + x) * 4;
      out[o] = Math.round((nx * 0.5 + 0.5) * 255);
      out[o + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      out[o + 2] = Math.round((nz * 0.5 + 0.5) * 255);
      const hv = clamp(H[y * w + x], 0, 1);
      out[o + 3] = Math.round(clamp(1 - aoK * (1 - hv), 0, 1) * 255);
    }
  }
  return out;
}

function dataTex(data: Uint8Array, w: number, h: number): THREE.DataTexture {
  const t = new THREE.DataTexture(data, w, h, THREE.RGBAFormat, THREE.UnsignedByteType);
  t.wrapS = THREE.RepeatWrapping;
  t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = 4;
  t.needsUpdate = true;
  return t;
}

/** Fabric detail atlas bands (rows of 128 px in a 256×640 texture). */
export const FABRIC = { quilt: 0, knit: 1, fur: 2, grain: 3, flat: 4 } as const;
export type FabricBand = (typeof FABRIC)[keyof typeof FABRIC];
const FAB_W = 256;
const FAB_BAND = 128;
const FAB_H = FAB_BAND * 5;

/** v coordinate of t∈[0,1] inside a fabric band (with a mip-safe margin). */
export function fabricV(band: FabricBand, t: number): number {
  const m = 4 / FAB_H;
  return (band * FAB_BAND) / FAB_H + m + clamp(t, 0, 1) * (FAB_BAND / FAB_H - 2 * m);
}
/**
 * UV remapper into a fabric band: repeats `ru` times along u (hardware wrap) and
 * `rv` times along v (mirrored inside the band, so no seam smears).
 */
export function fabricUV(band: FabricBand, ru = 1, rv = 1, flip = false): (u: number, v: number, out: THREE.Vector2) => void {
  return (u, v, out) => {
    const uu = flip ? v : u;
    const vv = flip ? u : v;
    const t = rv === 1 ? vv : 1 - Math.abs(1 - 2 * fract((vv * rv) / 2));
    out.set(uu * ru, fabricV(band, t));
  };
}

let fabricTex: THREE.DataTexture | null = null;
/** 256×640 RGBA: quilting, knit, fur, grain, flat (normal RGB + AO alpha). */
export function getFabricAtlas(): THREE.DataTexture {
  if (fabricTex) return fabricTex;
  const W = FAB_W;
  const H = new Float32Array(W * FAB_H);
  const rnd = seeded(77231);
  // band 0 — quilted puffer channels with stitched seams
  for (let y = 0; y < FAB_BAND; y++) {
    const fy = ((y + 0.5) / FAB_BAND) * 5;
    const f = fract(fy);
    const puff = Math.pow(Math.sin(Math.PI * f), 0.55);
    const seamDist = Math.min(f, 1 - f) * (FAB_BAND / 5);
    for (let x = 0; x < W; x++) {
      let h = 0.08 + 0.92 * puff;
      if (seamDist < 1.8 && x % 8 < 5) h -= 0.1;
      h += 0.045 * Math.sin((x / W) * TAU * 4 + fy * 2.3) * puff;
      h += 0.03 * Math.sin((x / W) * TAU * 9 - fy * 5.1) * puff;
      H[y * W + x] = h;
    }
  }
  // band 1 — knit: columns of V stitches
  const COLS = 16;
  const ROWS = 11;
  for (let y = 0; y < FAB_BAND; y++) {
    const ly = ((y + 0.5) / FAB_BAND) * ROWS;
    const fy = fract(ly);
    for (let x = 0; x < W; x++) {
      const lx = fract(((x + 0.5) / W) * COLS);
      const c = lx * 2 - 1;
      const legX = 0.1 + 0.55 * fy;
      const d = Math.abs(Math.abs(c) - legX);
      let h = Math.exp(-(d * d) / 0.035) * (0.55 + 0.45 * Math.sin(Math.PI * fy));
      h *= smoothstep(1.0, 0.78, Math.abs(c));
      h += 0.06 * hash1(x * 13 + y * 7);
      H[(FAB_BAND + y) * W + x] = h;
    }
  }
  // band 2 — fur / fluff: soft clumps and strands
  {
    const o = FAB_BAND * 2;
    for (let y = 0; y < FAB_BAND; y++) for (let x = 0; x < W; x++) H[(o + y) * W + x] = 0.25;
    for (let i = 0; i < 1500; i++) {
      const cx = rnd() * W;
      const cy = 4 + rnd() * (FAB_BAND - 8);
      const r = 1.6 + rnd() * 3.6;
      const hv = 0.45 + rnd() * 0.55;
      const ang = rnd() * TAU;
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      const R = Math.ceil(r * 2.2);
      for (let dy = -R; dy <= R; dy++) {
        const yy = Math.round(cy + dy);
        if (yy < 0 || yy >= FAB_BAND) continue;
        for (let dx = -R; dx <= R; dx++) {
          const xx = (((Math.round(cx + dx)) % W) + W) % W;
          const u = (dx * ca + dy * sa) / (r * 2.0);
          const v = (-dx * sa + dy * ca) / (r * 0.8);
          const q = u * u + v * v;
          if (q > 1) continue;
          const val = hv * (1 - q);
          const k = (o + yy) * W + xx;
          if (val > H[k]) H[k] = val;
        }
      }
    }
  }
  // band 3 — fine grain / twill
  {
    const o = FAB_BAND * 3;
    for (let y = 0; y < FAB_BAND; y++) {
      for (let x = 0; x < W; x++) {
        const tw = 0.5 + 0.5 * Math.sin(((x + y) / 8) * TAU);
        H[(o + y) * W + x] = 0.45 + 0.18 * tw + 0.22 * hash1(x * 3.1 + y * 17.7);
      }
    }
  }
  // band 4 — flat
  {
    const o = FAB_BAND * 4;
    for (let y = 0; y < FAB_BAND; y++) for (let x = 0; x < W; x++) H[(o + y) * W + x] = 1;
  }
  const strength = [3.2, 4.2, 3.0, 1.2, 0];
  const aoS = [0.75, 0.6, 0.55, 0.25, 0];
  const data = heightToNormalAO(
    H,
    W,
    FAB_H,
    (y) => strength[Math.min(4, Math.floor(y / FAB_BAND))],
    (y) => aoS[Math.min(4, Math.floor(y / FAB_BAND))],
    FAB_BAND,
  );
  fabricTex = dataTex(data, W, FAB_H);
  return fabricTex;
}

let needleTex: THREE.DataTexture | null = null;
/** Tileable pine-needle normal map (RGB) + AO (A), needles running along +v. */
export function getNeedleTexture(): THREE.DataTexture {
  if (needleTex) return needleTex;
  const S = 256;
  const H = new Float32Array(S * S).fill(0.18);
  const rnd = seeded(5521);
  for (let i = 0; i < 1900; i++) {
    const x0 = rnd() * S;
    const y0 = rnd() * S;
    const ang = Math.PI / 2 + (rnd() - 0.5) * 1.1;
    const len = 9 + rnd() * 16;
    const hv = 0.5 + rnd() * 0.5;
    const ca = Math.cos(ang);
    const sa = Math.sin(ang);
    for (let t = 0; t < len; t += 0.5) {
      const fx = x0 + ca * t;
      const fy = y0 + sa * t;
      const taper = 1 - (t / len) * 0.35;
      for (let w = -1; w <= 1; w++) {
        const xx = ((Math.round(fx + w * sa) % S) + S) % S;
        const yy = ((Math.round(fy - w * ca) % S) + S) % S;
        const val = hv * taper * (w === 0 ? 1 : 0.6);
        const k = yy * S + xx;
        if (val > H[k]) H[k] = val;
      }
    }
  }
  const data = heightToNormalAO(H, S, S, () => 2.6, () => 0.7);
  needleTex = dataTex(data, S, S);
  return needleTex;
}

// gift-wrap pattern atlas (mask in R: white = motif)
const PAT_GRID = 4;
export const GIFT_PATTERN_COUNT = 12;
let patternTex: THREE.CanvasTexture | null = null;

/** UV rect [u0, v0, size] of a pattern cell (with mip-safe margin). */
export function giftPatternCell(i: number): [number, number, number] {
  const cx = i % PAT_GRID;
  const cy = Math.floor(i / PAT_GRID);
  const m = 0.035;
  const size = (1 - 2 * m) / PAT_GRID;
  return [(cx + m) / PAT_GRID, 1 - (cy + 1 - m) / PAT_GRID, size];
}

export function getGiftPatternAtlas(): THREE.CanvasTexture {
  if (patternTex) return patternTex;
  const C = 128;
  const [cv, g] = makeCanvas(C * PAT_GRID, C * PAT_GRID);
  g.fillStyle = '#000';
  g.fillRect(0, 0, cv.width, cv.height);
  const star = (x: number, y: number, r: number) => {
    g.beginPath();
    for (let i = 0; i < 10; i++) {
      const rr = i % 2 === 0 ? r : r * 0.45;
      const a = (i / 10) * TAU - Math.PI / 2;
      if (i === 0) g.moveTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr);
      else g.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr);
    }
    g.closePath();
    g.fill();
  };
  const flake = (x: number, y: number, r: number) => {
    g.lineWidth = r * 0.16;
    g.lineCap = 'round';
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * TAU;
      const ex = x + Math.cos(a) * r;
      const ey = y + Math.sin(a) * r;
      g.beginPath();
      g.moveTo(x, y);
      g.lineTo(ex, ey);
      const mx = x + Math.cos(a) * r * 0.55;
      const my = y + Math.sin(a) * r * 0.55;
      g.moveTo(mx, my);
      g.lineTo(mx + Math.cos(a + 0.7) * r * 0.3, my + Math.sin(a + 0.7) * r * 0.3);
      g.moveTo(mx, my);
      g.lineTo(mx + Math.cos(a - 0.7) * r * 0.3, my + Math.sin(a - 0.7) * r * 0.3);
      g.stroke();
    }
  };
  const heart = (x: number, y: number, r: number) => {
    g.beginPath();
    g.moveTo(x, y + r * 0.9);
    g.bezierCurveTo(x - r * 1.2, y + r * 0.1, x - r * 0.7, y - r * 0.9, x, y - r * 0.3);
    g.bezierCurveTo(x + r * 0.7, y - r * 0.9, x + r * 1.2, y + r * 0.1, x, y + r * 0.9);
    g.fill();
  };
  const tree = (x: number, y: number, r: number) => {
    g.beginPath();
    g.moveTo(x, y - r);
    g.lineTo(x + r * 0.7, y + r * 0.6);
    g.lineTo(x - r * 0.7, y + r * 0.6);
    g.closePath();
    g.fill();
    g.fillRect(x - r * 0.12, y + r * 0.6, r * 0.24, r * 0.3);
  };
  const rnd = seeded(4242);
  for (let i = 0; i < PAT_GRID * PAT_GRID; i++) {
    const ox = (i % PAT_GRID) * C;
    const oy = Math.floor(i / PAT_GRID) * C;
    g.save();
    g.beginPath();
    g.rect(ox, oy, C, C);
    g.clip();
    g.fillStyle = '#fff';
    g.strokeStyle = '#fff';
    switch (i) {
      case 0: // plain
        break;
      case 1: // diagonal stripes
        g.lineWidth = 11;
        for (let k = -C; k < C * 2; k += 26) {
          g.beginPath();
          g.moveTo(ox + k, oy);
          g.lineTo(ox + k + C, oy + C);
          g.stroke();
        }
        break;
      case 2: // polka dots
        for (let yy = 0; yy < 4; yy++)
          for (let xx = 0; xx < 4; xx++) {
            g.beginPath();
            g.arc(ox + 16 + xx * 32 + (yy % 2) * 16, oy + 16 + yy * 32, 7, 0, TAU);
            g.fill();
          }
        break;
      case 3: // stars
        for (let yy = 0; yy < 3; yy++)
          for (let xx = 0; xx < 3; xx++) star(ox + 22 + xx * 42 + (yy % 2) * 12, oy + 22 + yy * 42, 12);
        break;
      case 4: // snowflakes
        for (let yy = 0; yy < 3; yy++)
          for (let xx = 0; xx < 3; xx++) flake(ox + 22 + xx * 42 + (yy % 2) * 10, oy + 22 + yy * 42, 13);
        break;
      case 5: // tartan checks
        g.globalAlpha = 0.55;
        for (let k = 8; k < C; k += 32) {
          g.fillRect(ox + k, oy, 12, C);
          g.fillRect(ox, oy + k, C, 12);
        }
        g.globalAlpha = 1;
        for (let k = 20; k < C; k += 32) {
          g.fillRect(ox + k, oy, 2, C);
          g.fillRect(ox, oy + k, C, 2);
        }
        break;
      case 6: // chevrons
        g.lineWidth = 7;
        for (let yy = -1; yy < 6; yy++) {
          g.beginPath();
          for (let xx = 0; xx <= 8; xx++) g.lineTo(ox + xx * 16, oy + yy * 24 + (xx % 2 ? 10 : 0));
          g.stroke();
        }
        break;
      case 7: // pinstripes + dots
        for (let k = 6; k < C; k += 16) g.fillRect(ox + k, oy, 3, C);
        for (let k = 0; k < 10; k++) {
          g.beginPath();
          g.arc(ox + 14 + (k % 4) * 32, oy + 12 + Math.floor(k / 4) * 46, 4, 0, TAU);
          g.fill();
        }
        break;
      case 8: // hearts
        for (let yy = 0; yy < 3; yy++)
          for (let xx = 0; xx < 3; xx++) heart(ox + 22 + xx * 42 + (yy % 2) * 10, oy + 22 + yy * 42, 11);
        break;
      case 9: // little trees
        for (let yy = 0; yy < 3; yy++)
          for (let xx = 0; xx < 3; xx++) tree(ox + 22 + xx * 42 + (yy % 2) * 12, oy + 20 + yy * 42, 14);
        break;
      case 10: // candy swirl bands
        g.lineWidth = 8;
        for (let k = -C; k < C * 2; k += 22) {
          g.beginPath();
          g.moveTo(ox + k, oy);
          g.lineTo(ox + k - C * 0.6, oy + C);
          g.stroke();
        }
        g.lineWidth = 2;
        for (let k = -C; k < C * 2; k += 22) {
          g.beginPath();
          g.moveTo(ox + k + 11, oy);
          g.lineTo(ox + k + 11 - C * 0.6, oy + C);
          g.stroke();
        }
        break;
      case 11: // confetti dots
        for (let k = 0; k < 46; k++) {
          g.beginPath();
          g.arc(ox + 6 + rnd() * (C - 12), oy + 6 + rnd() * (C - 12), 2 + rnd() * 3.5, 0, TAU);
          g.fill();
        }
        break;
      default: // wide bands
        for (let k = 0; k < C; k += 32) g.fillRect(ox, oy + k, C, 12);
        break;
    }
    g.restore();
  }
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.NoColorSpace;
  t.anisotropy = 4;
  t.generateMipmaps = true;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  patternTex = t;
  return t;
}

let glowTex: THREE.CanvasTexture | null = null;
/** Soft radial glow (white, alpha falloff) for halos and light sprites. */
export function getGlowTexture(): THREE.CanvasTexture {
  if (glowTex) return glowTex;
  const S = 128;
  const [cv, g] = makeCanvas(S, S);
  const grd = g.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
  grd.addColorStop(0, 'rgba(255,255,255,1)');
  grd.addColorStop(0.18, 'rgba(255,255,255,0.75)');
  grd.addColorStop(0.45, 'rgba(255,255,255,0.22)');
  grd.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grd;
  g.fillRect(0, 0, S, S);
  glowTex = new THREE.CanvasTexture(cv);
  glowTex.colorSpace = THREE.SRGBColorSpace;
  return glowTex;
}

let burstTex: THREE.CanvasTexture | null = null;
/** Starburst halo (core glow + long rays) for the tree topper. */
export function getStarburstTexture(): THREE.CanvasTexture {
  if (burstTex) return burstTex;
  const S = 256;
  const [cv, g] = makeCanvas(S, S);
  const c = S / 2;
  const grd = g.createRadialGradient(c, c, 0, c, c, c);
  grd.addColorStop(0, 'rgba(255,255,255,0.9)');
  grd.addColorStop(0.12, 'rgba(255,255,255,0.45)');
  grd.addColorStop(0.4, 'rgba(255,255,255,0.08)');
  grd.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grd;
  g.fillRect(0, 0, S, S);
  g.globalCompositeOperation = 'lighter';
  const rays = 12;
  for (let i = 0; i < rays; i++) {
    const a = (i / rays) * TAU;
    const long = i % 3 === 0 ? 0.98 : i % 3 === 1 ? 0.62 : 0.45;
    const wdt = i % 3 === 0 ? 0.035 : 0.025;
    g.save();
    g.translate(c, c);
    g.rotate(a);
    const lg = g.createLinearGradient(0, 0, c * long, 0);
    lg.addColorStop(0, 'rgba(255,255,255,0.7)');
    lg.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = lg;
    g.beginPath();
    g.moveTo(0, -S * wdt);
    g.lineTo(c * long, 0);
    g.lineTo(0, S * wdt);
    g.closePath();
    g.fill();
    g.restore();
  }
  burstTex = new THREE.CanvasTexture(cv);
  burstTex.colorSpace = THREE.SRGBColorSpace;
  return burstTex;
}

let ringTex: THREE.CanvasTexture | null = null;
/** Glowing ring (white) with soft inner/outer falloff. */
export function getRingTexture(): THREE.CanvasTexture {
  if (ringTex) return ringTex;
  const S = 128;
  const [cv, g] = makeCanvas(S, S);
  const img = g.createImageData(S, S);
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const dx = (x + 0.5) / S - 0.5;
      const dy = (y + 0.5) / S - 0.5;
      const r = Math.hypot(dx, dy) * 2;
      const ring = Math.exp(-Math.pow((r - 0.78) / 0.07, 2));
      const glow = Math.exp(-Math.pow((r - 0.78) / 0.22, 2)) * 0.35;
      const inner = smoothstep(0.8, 0.0, r) * 0.1;
      const a = clamp(ring + glow + inner, 0, 1) * smoothstep(1.0, 0.94, r);
      const o = (y * S + x) * 4;
      img.data[o] = img.data[o + 1] = img.data[o + 2] = 255;
      img.data[o + 3] = Math.round(a * 255);
    }
  }
  g.putImageData(img, 0, 0);
  ringTex = new THREE.CanvasTexture(cv);
  ringTex.colorSpace = THREE.SRGBColorSpace;
  return ringTex;
}

let blobTex: THREE.CanvasTexture | null = null;
/** Soft dark contact-shadow blob (alpha). */
export function getBlobShadowTexture(): THREE.CanvasTexture {
  if (blobTex) return blobTex;
  const S = 64;
  const [cv, g] = makeCanvas(S, S);
  const grd = g.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
  grd.addColorStop(0, 'rgba(0,0,0,1)');
  grd.addColorStop(0.45, 'rgba(0,0,0,0.65)');
  grd.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = grd;
  g.fillRect(0, 0, S, S);
  blobTex = new THREE.CanvasTexture(cv);
  return blobTex;
}

/** Release every cached texture (only call when no actor uses them any more). */
export function disposeKitTextures(): void {
  for (const t of [fabricTex, needleTex, patternTex, glowTex, burstTex, ringTex, blobTex]) t?.dispose();
  fabricTex = needleTex = null;
  patternTex = glowTex = burstTex = ringTex = blobTex = null;
}

let propMaterial: THREE.MeshStandardMaterial | null = null;
/** Shared kit material for static props that may carry gift-wrap patterns. */
export function getPropMaterial(): THREE.MeshStandardMaterial {
  if (!propMaterial) propMaterial = createKitMaterial({ mask: getGiftPatternAtlas(), rim: 1 });
  return propMaterial;
}

// ── wrapped gift parts (shared by gifts.ts and christmasTree.ts) ────────────

export interface GiftStyle {
  wrap: THREE.Color;
  motif: THREE.Color;
  ribbon: THREE.Color;
  pattern: number;
  foil: boolean;
}

const WRAPS: [string, string, string][] = [
  // wrap, motif, ribbon
  ['#c8102e', '#f6c453', '#f6c453'],
  ['#1e7a46', '#f4f1ea', '#d7263d'],
  ['#1f4e9e', '#dfe8ff', '#cfd6e0'],
  ['#e0a526', '#b3122e', '#b3122e'],
  ['#f4f1ea', '#d7263d', '#2a9d5c'],
  ['#6b3fa0', '#f6c453', '#f6c453'],
  ['#13827a', '#fff3d6', '#f4f1ea'],
  ['#e85a8c', '#ffffff', '#ffffff'],
  ['#b07a4a', '#f4f1ea', '#d7263d'],
  ['#0f2a5c', '#f6c453', '#d7263d'],
  ['#d7263d', '#ffffff', '#1e7a46'],
  ['#2e8b57', '#f6c453', '#f6c453'],
];

/** Deterministic festive wrap style from a seed. */
export function giftStyleFromSeed(seed: number): GiftStyle {
  const r = seeded(seed * 9301 + 49297);
  const w = WRAPS[Math.floor(r() * WRAPS.length) % WRAPS.length];
  const pattern = 1 + Math.floor(r() * (GIFT_PATTERN_COUNT - 1));
  return {
    wrap: lin(w[0]),
    motif: lin(w[1]),
    ribbon: lin(w[2]),
    pattern: r() < 0.12 ? 0 : pattern,
    foil: r() < 0.2,
  };
}

/**
 * Adds a wrapped present (box + satin ribbon cross + bow) to a builder.
 * Box base sits at y = 0 of `m`. When `instanced` is true, colours encode the
 * part (white = wrap, black = ribbon) and UVs stay 0..1 for the instanced shader.
 */
export function addGiftParts(
  b: GeoBuilder,
  w: number,
  h: number,
  d: number,
  style: GiftStyle,
  m: THREE.Matrix4,
  detail: number,
  instanced = false,
): void {
  const s = Math.min(w, d);
  const wrapC = instanced ? new THREE.Color(1, 1, 1) : style.wrap;
  const motifC = instanced ? new THREE.Color(1, 1, 1) : style.motif;
  const ribC = instanced ? new THREE.Color(0, 0, 0) : style.ribbon;
  const cell = giftPatternCell(instanced ? 0 : style.pattern);
  const cellUV = instanced
    ? undefined
    : (u: number, v: number, out: THREE.Vector2) => out.set(cell[0] + u * cell[2], cell[1] + v * cell[2]);
  const seg = detail > 0.7 ? 2 : 1;
  const local = new THREE.Matrix4();
  const at = (x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) =>
    local.copy(m).multiply(mat(x, y, z, rx, ry, rz, sx, sy, sz));
  // box
  b.add(roundedBox(w, h, d, seg, Math.min(0.035, s * 0.06)), {
    color: wrapC,
    color2: motifC,
    rough: style.foil && !instanced ? 0.28 : 0.55,
    metal: style.foil && !instanced ? 0.55 : 0,
    rim: 0.35,
    uv: cellUV,
  }, at(0, h / 2, 0));
  // ribbon bands
  const rw = s * 0.16;
  const rib = { color: ribC, rough: 0.3, metal: 0.15, rim: 0.6 };
  b.add(new THREE.BoxGeometry(w + 0.012, h + 0.012, rw), rib, at(0, h / 2, 0));
  b.add(new THREE.BoxGeometry(rw, h + 0.012, d + 0.012), rib, at(0, h / 2, 0));
  // bow: two loops, knot, two tails
  const lr = s * 0.17;
  const lt = s * 0.032;
  const tor = (sx: number) => new THREE.TorusGeometry(lr, lt, 6, Math.max(10, Math.round(16 * detail)));
  b.add(tor(1), rib, at(-lr * 0.85, h + lr * 0.62, 0, 0, 0.35, 0.62, 1, 1, 0.42));
  b.add(tor(-1), rib, at(lr * 0.85, h + lr * 0.62, 0, 0, -0.35, -0.62, 1, 1, 0.42));
  b.add(ellipsoid(lr * 0.36, lr * 0.3, lr * 0.36, 10, 8), rib, at(0, h + lr * 0.22, 0));
  b.add(new THREE.BoxGeometry(rw * 0.85, 0.008, lr * 1.6), rib, at(-lr * 0.4, h + 0.008, lr * 0.55, 0.08, 0.5, 0));
  b.add(new THREE.BoxGeometry(rw * 0.85, 0.008, lr * 1.6), rib, at(lr * 0.4, h + 0.008, lr * 0.55, 0.08, -0.5, 0));
}
