/**
 * GPU snowfall: every flake's position is a function of its seed and time,
 * wrapped into a 70 × 36 × 70 m box that follows the camera/player. Wind is
 * integrated on the CPU into a single offset uniform (no per-particle work).
 */
import * as THREE from 'three';
import type { ArtHandle, QualitySettings } from '../common';
import { GLSL_OUTPUT } from './glsl';
import { clamp, disposeOwned, envTime, pointScale, pointScaleHook, rngFrom, setEnvTime } from './util';

export interface SnowfallHandle extends ArtHandle<THREE.Points> {
  setCenter(x: number, z: number): void;
  setIntensity(v: number): void;
}

const BOX = new THREE.Vector3(70, 36, 70);

const SNOW_VS = /* glsl */ `
attribute vec4 aSeed;
uniform float uTime;
uniform float uScale;
uniform vec3 uCenter;
uniform vec3 uBox;
uniform vec2 uWind;
uniform float uSize;
uniform float uFar;
varying float vAlpha;
void main() {
  vec3 boxMin = vec3(uCenter.x - uBox.x * 0.5, -1.5, uCenter.z - uBox.z * 0.5);
  float speed = mix(0.55, 1.3, aSeed.w);
  vec3 p = aSeed.xyz * uBox;
  p.y -= uTime * speed;
  p.xz += uWind;
  float ph = aSeed.x * 61.0 + aSeed.z * 17.0;
  float fr = mix(0.5, 1.6, fract(aSeed.w * 13.7));
  float amp = mix(0.1, 0.42, fract(aSeed.y * 7.3));
  p.x += sin(uTime * fr + ph) * amp;
  p.z += cos(uTime * fr * 0.83 + ph * 1.3) * amp;
  p.y += sin(uTime * fr * 1.7 + ph) * 0.05;
  p = boxMin + mod(p - boxMin, uBox);
  vec4 mv = viewMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * mv;
  float dist = -mv.z;
  float size = uSize * mix(0.55, 1.45, fract(aSeed.x * 31.7)) * uScale / max(dist, 0.05);
  float a = smoothstep(0.35, 1.8, dist) * (1.0 - smoothstep(uFar * 0.6, uFar, length(mv.xyz)));
  if (size < 1.6) {
    a *= size / 1.6;
    size = 1.6;
  }
  gl_PointSize = min(size, 56.0);
  vAlpha = a;
}
`;

const SNOW_FS = /* glsl */ `
uniform vec3 uColor;
uniform float uOpacity;
varying float vAlpha;
void main() {
  vec2 c = gl_PointCoord - 0.5;
  float d = length(c) * 2.0;
  float a = (1.0 - smoothstep(0.3, 1.0, d)) * vAlpha * uOpacity;
  if (a < 0.004) discard;
  gl_FragColor = vec4(uColor, a);
  ${GLSL_OUTPUT}
}
`;

export function createSnowfall(q: QualitySettings): SnowfallHandle {
  const count = Math.max(800, Math.round(9000 * q.particles));
  const rnd = rngFrom(9001);
  const seeds = new Float32Array(count * 4);
  for (let i = 0; i < count * 4; i++) seeds[i] = rnd();
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(count * 3), 3));
  geo.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 4));
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e4);

  const uniforms = {
    uTime: envTime,
    uScale: pointScale,
    uCenter: { value: new THREE.Vector3() },
    uBox: { value: BOX.clone() },
    uWind: { value: new THREE.Vector2() },
    uSize: { value: 0.03 },
    uFar: { value: 34 },
    uColor: { value: new THREE.Color(0.86, 0.9, 1.0) },
    uOpacity: { value: 0.9 },
  };
  const mat = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: SNOW_VS,
    fragmentShader: SNOW_FS,
    transparent: true,
    depthWrite: false,
    fog: false,
  });
  const points = new THREE.Points(geo, mat);
  points.frustumCulled = false;
  points.renderOrder = 5;
  points.name = 'snowfall';
  points.onBeforeRender = pointScaleHook;

  const wind = uniforms.uWind.value;
  let intensity = 1;

  return {
    object: points,
    setCenter(x: number, z: number) {
      uniforms.uCenter.value.set(x, 0, z);
    },
    setIntensity(v: number) {
      intensity = clamp(v, 0, 1);
      geo.setDrawRange(0, Math.round(count * intensity));
      points.visible = intensity > 0.001;
    },
    update(dt: number, elapsed: number) {
      setEnvTime(elapsed);
      const d = Math.min(dt, 0.1);
      // gusty wind, integrated into a wrapped offset (seamless thanks to the box modulo)
      const wx = 0.75 + Math.sin(elapsed * 0.21) * 0.45 + Math.sin(elapsed * 0.63 + 1.3) * 0.15;
      const wz = 0.25 + Math.cos(elapsed * 0.17) * 0.3;
      wind.x = (wind.x + wx * d) % BOX.x;
      wind.y = (wind.y + wz * d) % BOX.z;
    },
    dispose() {
      disposeOwned(points);
    },
  };
}
