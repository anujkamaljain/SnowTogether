/**
 * GPU-driven particle helpers. Particle state is a pure function of
 * (per-particle seed, shared time) evaluated in the vertex shader, so there is
 * no per-frame CPU work besides updating a few uniforms.
 */
import * as THREE from 'three';
import { GLSL_NOISE, GLSL_OUTPUT } from './glsl';
import { envTime, pointScale, pointScaleHook, type Rng } from './util';

export interface EmitterOptions {
  count: number;
  seed: Rng;
  /** local spawn centre */
  origin: THREE.Vector3;
  /** horizontal spawn disc radius */
  spawnRadius: number;
  /** life range (s) */
  life: [number, number];
  /** vertical speed range (m/s) */
  rise: [number, number];
  /** random horizontal drift speed (m/s) */
  spread: number;
  /** wind drift (m/s), grows with age */
  wind: [number, number];
  /** turbulence amplitude (m) */
  swirl: number;
  /** world size at birth / death (m) */
  size: [number, number];
  color0: THREE.ColorRepresentation;
  color1: THREE.ColorRepresentation;
  /** colour multiplier (HDR for glowing particles) */
  intensity: number;
  opacity: number;
  additive: boolean;
  shape: 'smoke' | 'spark' | 'soft';
  /** fraction of the life used to fade in */
  fadeIn?: number;
  /** fraction of the life where the fade-out starts */
  fadeOut?: number;
}

export interface Emitter {
  points: THREE.Points;
  uniforms: {
    uOpacity: { value: number };
    uIntensity: { value: number };
    uOrigin: { value: THREE.Vector3 };
    uWind: { value: THREE.Vector2 };
  };
}

const EMIT_VS = /* glsl */ `
attribute vec4 aSeed;
uniform float uTime;
uniform float uScale;
uniform vec3 uOrigin;
uniform vec2 uLife;
uniform vec2 uRise;
uniform float uSpread;
uniform vec2 uWind;
uniform float uSwirl;
uniform vec2 uSize;
uniform float uSpawnR;
varying float vAge;
varying float vSeed;
${GLSL_NOISE}
void main() {
  float life = mix(uLife.x, uLife.y, aSeed.w);
  float tl = uTime / life + aSeed.x * 7.0;
  float age = fract(tl);
  float cycle = floor(tl);
  float r1 = st_hash12(vec2(aSeed.y * 113.0, cycle));
  float r2 = st_hash12(vec2(cycle, aSeed.z * 97.0));
  float ang = r1 * 6.2831853;
  float rad = sqrt(r2) * uSpawnR;
  float tt = age * life;
  vec3 p = uOrigin + vec3(cos(ang) * rad, 0.0, sin(ang) * rad);
  p.y += mix(uRise.x, uRise.y, fract(aSeed.z * 3.7 + r1)) * tt;
  float da = ang * 1.7 + r2 * 4.0;
  p.xz += vec2(cos(da), sin(da)) * uSpread * tt;
  p.xz += uWind * tt * age;
  p.x += sin(tt * 2.3 + aSeed.y * 31.0) * uSwirl * age;
  p.z += cos(tt * 1.9 + aSeed.z * 23.0) * uSwirl * age;
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * mv;
  float size = mix(uSize.x, uSize.y, age) * (0.75 + 0.5 * aSeed.y);
  gl_PointSize = clamp(size * uScale / max(-mv.z, 0.1), 1.0, 160.0);
  vAge = age;
  vSeed = aSeed.y;
}
`;

const EMIT_FS = /* glsl */ `
uniform vec3 uColor0;
uniform vec3 uColor1;
uniform float uOpacity;
uniform float uIntensity;
uniform vec2 uFade;
varying float vAge;
varying float vSeed;
${GLSL_NOISE}
void main() {
  vec2 c = gl_PointCoord - 0.5;
  float d = length(c) * 2.0;
  float a;
#if ST_SHAPE == 0
  a = (1.0 - smoothstep(0.15, 1.0, d)) * (0.6 + 0.4 * st_noise(c * 5.0 + vSeed * 40.0 + vAge * 2.0));
#elif ST_SHAPE == 1
  a = exp(-d * d * 7.0) + (1.0 - smoothstep(0.0, 0.35, d)) * 0.6;
#else
  a = 1.0 - smoothstep(0.0, 1.0, d);
  a *= a;
#endif
  float fade = smoothstep(0.0, uFade.x, vAge) * (1.0 - smoothstep(uFade.y, 1.0, vAge));
  a *= fade * uOpacity;
  if (a < 0.002) discard;
  vec3 col = mix(uColor0, uColor1, vAge) * uIntensity;
#if ST_ADDITIVE == 1
  gl_FragColor = vec4(col * a, 1.0);
#else
  gl_FragColor = vec4(col, a);
#endif
  ${GLSL_OUTPUT}
}
`;

export function createEmitter(o: EmitterOptions): Emitter {
  const n = Math.max(1, Math.round(o.count));
  const seeds = new Float32Array(n * 4);
  for (let i = 0; i < n * 4; i++) seeds[i] = o.seed();
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
  geo.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 4));
  geo.boundingSphere = new THREE.Sphere(o.origin.clone(), 30);
  const uniforms = {
    uTime: envTime,
    uScale: pointScale,
    uOrigin: { value: o.origin.clone() },
    uLife: { value: new THREE.Vector2(o.life[0], o.life[1]) },
    uRise: { value: new THREE.Vector2(o.rise[0], o.rise[1]) },
    uSpread: { value: o.spread },
    uWind: { value: new THREE.Vector2(o.wind[0], o.wind[1]) },
    uSwirl: { value: o.swirl },
    uSize: { value: new THREE.Vector2(o.size[0], o.size[1]) },
    uSpawnR: { value: o.spawnRadius },
    uColor0: { value: new THREE.Color(o.color0) },
    uColor1: { value: new THREE.Color(o.color1) },
    uOpacity: { value: o.opacity },
    uIntensity: { value: o.intensity },
    uFade: { value: new THREE.Vector2(o.fadeIn ?? 0.15, o.fadeOut ?? 0.55) },
  };
  const mat = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: EMIT_VS,
    fragmentShader: EMIT_FS,
    defines: { ST_SHAPE: o.shape === 'smoke' ? 0 : o.shape === 'spark' ? 1 : 2, ST_ADDITIVE: o.additive ? 1 : 0 },
    transparent: true,
    depthWrite: false,
    blending: o.additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    fog: false,
  });
  const points = new THREE.Points(geo, mat);
  points.frustumCulled = false;
  points.renderOrder = 3;
  points.onBeforeRender = pointScaleHook;
  return { points, uniforms };
}

// ── string-light bulbs (glow sprites) ───────────────────────────────────────

const BULB_VS = /* glsl */ `
attribute vec3 aColor;
attribute float aPhase;
attribute float aSize;
uniform float uTime;
uniform float uScale;
uniform float uIntensity;
varying vec3 vColor;
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  float ph = aPhase * 6.2831853;
  float mode = fract(aPhase * 7.31);
  float tw = mode < 0.28
    ? 0.25 + 0.75 * smoothstep(0.15, 0.95, 0.5 + 0.5 * sin(uTime * (2.2 + mode * 6.0) + ph))
    : 0.8 + 0.2 * sin(uTime * 1.4 + ph);
  vColor = aColor * tw * uIntensity;
  gl_PointSize = clamp(aSize * uScale / max(-mv.z, 0.1), 2.0, 72.0);
}
`;

const BULB_FS = /* glsl */ `
varying vec3 vColor;
void main() {
  vec2 c = gl_PointCoord - 0.5;
  float d = length(c) * 2.0;
  float core = 1.0 - smoothstep(0.12, 0.38, d);
  float halo = exp(-d * d * 6.0) * 0.5;
  float lum = dot(vColor, vec3(0.3333));
  vec3 col = vColor * (core * 3.0 + halo) + vec3(lum) * core * core * 1.2;
  if (core + halo < 0.01) discard;
  gl_FragColor = vec4(col, 1.0);
  ${GLSL_OUTPUT}
}
`;

export interface BulbData {
  positions: number[];
  colors: number[];
  phases: number[];
  sizes: number[];
}

export function createBulbMaterial(): THREE.ShaderMaterial & { uniforms: { uIntensity: { value: number } } } {
  return new THREE.ShaderMaterial({
    uniforms: { uTime: envTime, uScale: pointScale, uIntensity: { value: 1 } },
    vertexShader: BULB_VS,
    fragmentShader: BULB_FS,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    fog: false,
  }) as THREE.ShaderMaterial & { uniforms: { uIntensity: { value: number } } };
}

export function createBulbPoints(data: BulbData, material: THREE.ShaderMaterial): THREE.Points {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(data.positions, 3));
  geo.setAttribute('aColor', new THREE.Float32BufferAttribute(data.colors, 3));
  geo.setAttribute('aPhase', new THREE.Float32BufferAttribute(data.phases, 1));
  geo.setAttribute('aSize', new THREE.Float32BufferAttribute(data.sizes, 1));
  geo.computeBoundingSphere();
  const pts = new THREE.Points(geo, material);
  pts.renderOrder = 2;
  pts.onBeforeRender = pointScaleHook;
  pts.name = 'bulbs';
  return pts;
}
