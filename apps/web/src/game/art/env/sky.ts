/**
 * Blue-hour twilight sky: gradient dome with a warm western afterglow, twinkling
 * stars, animated aurora curtains in the north and an HDR moon with a halo.
 * Also builds the PMREM environment map used for PBR reflections.
 */
import * as THREE from 'three';
import { type ArtHandle, type QualitySettings, MOON_DIRECTION, PALETTE } from '../common';
import { GLSL_NOISE, GLSL_OUTPUT } from './glsl';
import { TAU, disposeOwned, envTime, rngFrom, setEnvTime } from './util';

export interface SkyHandle extends ArtHandle<THREE.Group> {}

const DOME_R = 380;

/** Shared sky gradient (linear colours in, linear colour out). */
const SKY_GRADIENT = /* glsl */ `
uniform vec3 uTop;
uniform vec3 uMid;
uniform vec3 uHorizon;
uniform vec3 uGlow;
uniform vec3 uAurora;
uniform vec3 uMoonDir;
uniform vec3 uMoonTint;
vec3 st_sky(vec3 d) {
  float h = max(d.y, 0.0);
  vec3 col = mix(uHorizon, uMid, smoothstep(0.0, 0.32, h));
  col = mix(col, uTop, smoothstep(0.25, 0.95, h));
  vec2 hd = normalize(d.xz + vec2(1e-5));
  float west = max(-hd.x, 0.0);
  float north = max(-hd.y, 0.0);
  // warm afterglow low in the west, magenta transition above it
  col += uGlow * exp(-h * 10.0) * (0.06 + 0.85 * west * west * west) * 0.6;
  col += uGlow * vec3(0.85, 0.45, 0.9) * exp(-h * 3.5) * west * west * 0.1;
  // faint aurora light low in the north
  col += uAurora * exp(-abs(h - 0.2) * 6.0) * north * north * 0.05;
  // moon scattering
  float md = max(dot(d, uMoonDir), 0.0);
  col += uMoonTint * (pow(md, 10.0) * 0.05 + pow(md, 90.0) * 0.12);
  return col;
}
`;

const DOME_VS = /* glsl */ `
varying vec3 vDir;
#include <fog_pars_vertex>
void main() {
  vDir = position;
  vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}
`;

const DOME_FS = /* glsl */ `
uniform vec3 uFogLin;
varying vec3 vDir;
#include <common>
#include <fog_pars_fragment>
#include <dithering_pars_fragment>
${SKY_GRADIENT}
void main() {
  vec3 d = normalize(vDir);
  vec3 col = st_sky(d);
  float fogF = 1.0 - smoothstep(-0.02, 0.12, d.y);
  #ifndef USE_FOG
    col = mix(col, uFogLin, fogF);
  #endif
  gl_FragColor = vec4(col, 1.0);
  ${GLSL_OUTPUT}
  #ifdef USE_FOG
    // same colour space handling as three's fog so the horizon meets fogged terrain seamlessly
    gl_FragColor.rgb = mix(gl_FragColor.rgb, fogColor, fogF);
  #endif
  #include <dithering_fragment>
}
`;

const STAR_VS = /* glsl */ `
attribute float aSize;
attribute float aBright;
attribute float aPhase;
attribute vec3 aColor;
uniform float uTime;
uniform float uDpr;
varying vec3 vCol;
void main() {
  vec3 d = normalize(position);
  float sp = 0.8 + fract(aPhase * 7.13) * 2.8;
  float tw = 0.62 + 0.38 * sin(uTime * sp + aPhase * 6.2831853);
  tw *= 0.85 + 0.15 * sin(uTime * sp * 2.7 + aPhase * 17.0);
  vCol = aColor * aBright * tw * smoothstep(0.03, 0.3, d.y);
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  gl_PointSize = aSize * uDpr;
}
`;

const STAR_FS = /* glsl */ `
varying vec3 vCol;
void main() {
  vec2 c = gl_PointCoord - 0.5;
  float d2 = dot(c, c) * 4.0;
  float a = exp(-d2 * 4.5);
  gl_FragColor = vec4(vCol * a, 1.0);
  ${GLSL_OUTPUT}
}
`;

const MOON_VS = /* glsl */ `
uniform vec3 uCenter;
uniform float uSize;
varying vec2 vUv;
void main() {
  vUv = position.xy;
  vec4 mv = modelViewMatrix * vec4(uCenter, 1.0);
  mv.xy += position.xy * uSize;
  gl_Position = projectionMatrix * mv;
}
`;

const MOON_FS = /* glsl */ `
uniform vec3 uMoon;
uniform vec3 uHalo;
uniform float uDiscR;
varying vec2 vUv;
${GLSL_NOISE}
void main() {
  float r = length(vUv);
  float disc = 1.0 - smoothstep(uDiscR * 0.97, uDiscR, r);
  vec2 p = vUv / uDiscR;
  float m = st_fbm(p * 1.7 + vec2(3.1, 1.3));
  float craters = st_noise(p * 6.0 + 7.0);
  float limb = sqrt(max(1.0 - dot(p, p), 0.0));
  vec3 surface = uMoon * (0.72 + 0.28 * limb) * (1.0 - 0.24 * smoothstep(0.48, 0.68, m)) * (0.94 + 0.06 * craters);
  float rr = max(r - uDiscR, 0.0);
  float halo = (exp(-rr * 10.0) * 0.32 + exp(-rr * 2.6) * 0.1) * (1.0 - smoothstep(0.55, 1.0, r));
  vec3 col = surface * disc + uHalo * halo * (1.0 - disc);
  gl_FragColor = vec4(col, 1.0);
  ${GLSL_OUTPUT}
}
`;

const AURORA_VS = /* glsl */ `
attribute float aLayer;
attribute float aFade;
varying vec2 vUv;
varying float vLayer;
varying float vFade;
void main() {
  vUv = uv;
  vLayer = aLayer;
  vFade = aFade;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
}
`;

const AURORA_FS = /* glsl */ `
uniform float uTime;
uniform vec3 uC1;
uniform vec3 uC2;
uniform vec3 uC3;
uniform float uIntensity;
varying vec2 vUv;
varying float vLayer;
varying float vFade;
${GLSL_NOISE}
void main() {
  float t = uTime;
  float x = vUv.x;
  float edge = 0.05 + 0.07 * st_noise(vec2(x * 1.3 - t * 0.04, vLayer * 3.1));
  float yy = (vUv.y - edge) / (1.0 - edge);
  float rays = st_noise(vec2(x * 21.0 + t * 0.32 + vLayer * 17.0, t * 0.12 + vLayer));
  rays = 0.3 + 0.7 * rays * rays;
#ifdef ST_FANCY
  rays *= 0.65 + 0.7 * st_noise(vec2(x * 57.0 - t * 0.55, yy * 0.6 + vLayer * 5.0));
  float waves = st_fbm(vec2(x * 2.1 - t * 0.06, vLayer * 5.0 + t * 0.02));
#else
  float waves = st_fbm2(vec2(x * 2.1 - t * 0.06, vLayer * 5.0 + t * 0.02));
#endif
  float inside = step(0.0, yy);
  float body = smoothstep(0.0, 0.05, yy) * pow(clamp(1.0 - yy, 0.0, 1.0), 1.35) * inside;
  float fringe = exp(-max(yy, 0.0) * 16.0) * smoothstep(-0.02, 0.0, yy) * 0.9;
  float I = (body + fringe) * rays * (0.2 + 1.3 * waves * waves) * vFade;
  vec3 col = mix(uC1, uC2, smoothstep(0.15, 0.55, yy));
  col = mix(col, uC3, smoothstep(0.5, 1.0, yy));
  col += vec3(0.7, 0.12, 0.45) * fringe * 0.35;
  gl_FragColor = vec4(col * I * uIntensity, 1.0);
  ${GLSL_OUTPUT}
}
`;

function linear(hex: string): THREE.Color {
  return new THREE.Color(hex);
}

function gradientUniforms(): Record<string, THREE.IUniform> {
  return {
    uTop: { value: linear(PALETTE.skyTop) },
    uMid: { value: linear(PALETTE.skyMid) },
    uHorizon: { value: linear(PALETTE.skyHorizon) },
    uGlow: { value: linear(PALETTE.horizonGlow) },
    uAurora: { value: linear(PALETTE.auroraGreen) },
    uMoonDir: { value: MOON_DIRECTION.clone() },
    uMoonTint: { value: new THREE.Color(0.55, 0.65, 1.0) },
  };
}

function buildStars(q: QualitySettings): THREE.Points {
  const count = Math.max(400, Math.round(1500 * q.particles));
  const rnd = rngFrom(4242);
  const pos = new Float32Array(count * 3);
  const size = new Float32Array(count);
  const bright = new Float32Array(count);
  const phase = new Float32Array(count);
  const col = new Float32Array(count * 3);
  const minY = Math.sin(THREE.MathUtils.degToRad(5));
  const v = new THREE.Vector3();
  const warm = new THREE.Color(1.0, 0.82, 0.66);
  const cool = new THREE.Color(0.72, 0.82, 1.0);
  const c = new THREE.Color();
  let i = 0;
  while (i < count) {
    const y = minY + (1 - minY) * rnd();
    const a = rnd() * TAU;
    const rr = Math.sqrt(1 - y * y);
    v.set(Math.cos(a) * rr, y, Math.sin(a) * rr);
    if (v.dot(MOON_DIRECTION) > 0.996) continue;
    pos[i * 3] = v.x * 360;
    pos[i * 3 + 1] = v.y * 360;
    pos[i * 3 + 2] = v.z * 360;
    const r = rnd();
    size[i] = 1.1 + 2.4 * Math.pow(r, 5);
    bright[i] = 0.18 + 0.75 * Math.pow(rnd(), 3) + (r > 0.985 ? 1.4 : 0);
    phase[i] = rnd();
    c.copy(cool).lerp(warm, Math.pow(rnd(), 2.5));
    col[i * 3] = c.r;
    col[i * 3 + 1] = c.g;
    col[i * 3 + 2] = c.b;
    i++;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
  geo.setAttribute('aBright', new THREE.BufferAttribute(bright, 1));
  geo.setAttribute('aPhase', new THREE.BufferAttribute(phase, 1));
  geo.setAttribute('aColor', new THREE.BufferAttribute(col, 3));
  const dpr = typeof window !== 'undefined' ? Math.min(window.devicePixelRatio || 1, q.maxPixelRatio) : 1;
  const mat = new THREE.ShaderMaterial({
    uniforms: { uTime: envTime, uDpr: { value: dpr } },
    vertexShader: STAR_VS,
    fragmentShader: STAR_FS,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    fog: false,
  });
  const pts = new THREE.Points(geo, mat);
  pts.frustumCulled = false;
  pts.renderOrder = -9;
  pts.name = 'stars';
  return pts;
}

interface AuroraLayer {
  center: number;
  span: number;
  base: number;
  height: number;
  dist: number;
  fold: number;
  power: number;
}

function buildAurora(q: QualitySettings): THREE.Mesh {
  const layers: AuroraLayer[] = q.fancyShaders
    ? [
        { center: 0, span: 150, base: 15, height: 27, dist: 300, fold: 38, power: 1.0 },
        { center: -32, span: 105, base: 22, height: 21, dist: 270, fold: 28, power: 0.62 },
        { center: 38, span: 85, base: 11, height: 18, dist: 330, fold: 24, power: 0.5 },
      ]
    : [{ center: 0, span: 140, base: 15, height: 27, dist: 300, fold: 34, power: 1.0 }];
  const cols = q.fancyShaders ? 72 : 44;
  const pos: number[] = [];
  const uv: number[] = [];
  const layerA: number[] = [];
  const fadeA: number[] = [];
  const idx: number[] = [];
  const D = THREE.MathUtils.degToRad;
  layers.forEach((L, li) => {
    const base0 = pos.length / 3;
    const spanR = D(L.span);
    for (let i = 0; i <= cols; i++) {
      const t = i / cols;
      const az = D(L.center) + (t - 0.5) * spanR;
      const r = L.dist + L.fold * Math.sin(t * TAU * 1.3 + li * 1.7) + L.fold * 0.4 * Math.sin(t * TAU * 3.1 + li);
      const e0 = D(L.base + 3.5 * Math.sin(t * TAU * 0.8 + li * 2.0));
      const e1 = e0 + D(L.height * (0.8 + 0.2 * Math.sin(t * 7.0 + li)));
      for (const e of [e0, e1]) {
        // north is −Z, azimuth increases toward east (+X)
        pos.push(Math.sin(az) * Math.cos(e) * r, Math.sin(e) * r, -Math.cos(az) * Math.cos(e) * r);
      }
      const u = t * spanR * 3.0 + li * 7.3;
      uv.push(u, 0, u, 1);
      const fade = Math.sin(Math.PI * t) ** 0.7 * L.power;
      layerA.push(li, li);
      fadeA.push(fade, fade);
    }
    for (let i = 0; i < cols; i++) {
      const a = base0 + i * 2;
      idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
    }
  });
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setAttribute('aLayer', new THREE.Float32BufferAttribute(layerA, 1));
  geo.setAttribute('aFade', new THREE.Float32BufferAttribute(fadeA, 1));
  geo.setIndex(idx);
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: envTime,
      uC1: { value: linear(PALETTE.auroraGreen) },
      uC2: { value: linear(PALETTE.auroraTeal) },
      uC3: { value: linear(PALETTE.auroraViolet) },
      uIntensity: { value: q.fancyShaders ? 1.9 : 1.6 },
    },
    defines: q.fancyShaders ? { ST_FANCY: '' } : {},
    vertexShader: AURORA_VS,
    fragmentShader: AURORA_FS,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    fog: false,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = -8;
  mesh.name = 'aurora';
  return mesh;
}

function buildMoon(): THREE.Mesh {
  const geo = new THREE.PlaneGeometry(2, 2);
  const discAngle = THREE.MathUtils.degToRad(1.7);
  const dist = 350;
  const discR = Math.tan(discAngle) * dist;
  const size = discR * 6.5;
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uCenter: { value: MOON_DIRECTION.clone().multiplyScalar(dist) },
      uSize: { value: size },
      uDiscR: { value: discR / size },
      uMoon: { value: linear(PALETTE.moon).multiplyScalar(3.2) },
      uHalo: { value: new THREE.Color(0.42, 0.52, 0.95) },
    },
    vertexShader: MOON_VS,
    fragmentShader: MOON_FS,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    fog: false,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = -7;
  mesh.name = 'moon';
  return mesh;
}

export function createSky(q: QualitySettings): SkyHandle {
  const group = new THREE.Group();
  group.name = 'env-sky';

  const domeMat = new THREE.ShaderMaterial({
    uniforms: THREE.UniformsUtils.merge([
      THREE.UniformsLib.fog,
      gradientUniforms(),
      { uFogLin: { value: linear(PALETTE.fog) } },
    ]),
    vertexShader: DOME_VS,
    fragmentShader: DOME_FS,
    side: THREE.BackSide,
    depthWrite: false,
    fog: true,
    dithering: q.tier === 'low',
  });
  const dome = new THREE.Mesh(new THREE.SphereGeometry(DOME_R, 48, 24), domeMat);
  dome.frustumCulled = false;
  dome.renderOrder = -10;
  dome.name = 'sky-dome';
  group.add(dome);

  group.add(buildStars(q));
  group.add(buildAurora(q));
  group.add(buildMoon());

  return {
    object: group,
    update(_dt: number, elapsed: number) {
      setEnvTime(elapsed);
    },
    dispose() {
      disposeOwned(group);
    },
  };
}

const ENV_FS = /* glsl */ `
uniform vec3 uFogLin;
uniform vec3 uSnow;
varying vec3 vDir;
${SKY_GRADIENT}
void main() {
  vec3 d = normalize(vDir);
  vec3 sky = st_sky(d) * 1.25;
  vec3 ground = uSnow * (0.06 + 0.05 * smoothstep(-0.5, 0.0, d.y));
  vec3 col = d.y > 0.0 ? sky : ground;
  col = mix(col, uFogLin * 1.2, exp(-abs(d.y) * 16.0) * 0.65);
  float md = max(dot(d, uMoonDir), 0.0);
  col += vec3(0.85, 0.9, 1.0) * (pow(md, 1400.0) * 22.0 + pow(md, 40.0) * 0.08);
  gl_FragColor = vec4(col, 1.0);
}
`;

const ENV_VS = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = position;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

/** PMREM of a simple twilight gradient (no stars) for PBR reflections. */
export function createEnvironmentTexture(renderer: THREE.WebGLRenderer): THREE.Texture {
  const scene = new THREE.Scene();
  const geo = new THREE.SphereGeometry(50, 48, 24);
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      ...gradientUniforms(),
      uFogLin: { value: linear(PALETTE.fog) },
      uSnow: { value: linear(PALETTE.snow) },
    },
    vertexShader: ENV_VS,
    fragmentShader: ENV_FS,
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    toneMapped: false,
  });
  scene.add(new THREE.Mesh(geo, mat));
  const pmrem = new THREE.PMREMGenerator(renderer);
  const rt = pmrem.fromScene(scene, 0.015, 0.1, 100);
  pmrem.dispose();
  geo.dispose();
  mat.dispose();
  rt.texture.name = 'env-twilight-pmrem';
  return rt.texture;
}
