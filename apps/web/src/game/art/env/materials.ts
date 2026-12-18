/**
 * Shared materials and procedural textures for the environment.
 *
 * The "uber" material is a MeshStandardMaterial whose per-vertex `surf`
 * attribute (roughness, metalness, emissive strength, wood-grain weight) lets a
 * whole prop — wood, stone, snow, iron, glowing glass — render in ONE draw call.
 */
import * as THREE from 'three';
import { type QualitySettings, PALETTE, getLightPoolTexture } from '../common';
import { envTime, markShared, tfbm2, tnoise2 } from './util';

// ── textures ────────────────────────────────────────────────────────────────

let grainTex: THREE.DataTexture | null = null;
/** Tileable wood-grain luminance (≈0.7–1.0); grain runs along U. */
export function getGrainTexture(): THREE.Texture {
  if (grainTex) return grainTex;
  const S = 128;
  const data = new Uint8Array(S * S * 4);
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const u = x / S;
      const v = y / S;
      const warp = tfbm2(u, v, 2, 4, 3, 11) * 2.4;
      const ring = 0.5 + 0.5 * Math.sin((v * 9 + warp) * Math.PI * 2);
      const streak = tnoise2(u * 6, v * 48, 6, 48, 5);
      const fleck = tnoise2(u * 32, v * 64, 32, 64, 9);
      let l = 0.8 + 0.12 * Math.pow(ring, 2.5) - 0.1 * streak * streak + 0.05 * fleck;
      l = Math.max(0, Math.min(1, l));
      const b = Math.round(l * 255);
      const i = (y * S + x) * 4;
      data[i] = b;
      data[i + 1] = b;
      data[i + 2] = b;
      data[i + 3] = 255;
    }
  }
  const t = new THREE.DataTexture(data, S, S, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = 4;
  t.needsUpdate = true;
  grainTex = markShared(t);
  return t;
}

let snowNormalTex: THREE.DataTexture | null = null;
/** Tileable snow normal map: soft wind ripples, lumps and fine grains. */
export function getSnowNormalTexture(): THREE.Texture {
  if (snowNormalTex) return snowNormalTex;
  const S = 256;
  const h = new Float32Array(S * S);
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const u = x / S;
      const v = y / S;
      const lumps = tfbm2(u, v, 4, 4, 4, 21);
      const warp = tfbm2(u, v, 3, 3, 2, 5) * 1.6;
      const ripple = Math.sin((u * 5 + v * 2 + warp) * Math.PI * 2) * 0.5 + 0.5;
      const grains = tnoise2(u * 96, v * 96, 96, 96, 3);
      h[y * S + x] = lumps * 0.9 + ripple * ripple * 0.18 + grains * 0.07;
    }
  }
  const data = new Uint8Array(S * S * 4);
  const k = 5.5;
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const xl = h[y * S + ((x - 1 + S) % S)];
      const xr = h[y * S + ((x + 1) % S)];
      const yu = h[((y - 1 + S) % S) * S + x];
      const yd = h[((y + 1) % S) * S + x];
      let nx = (xl - xr) * k;
      let ny = (yu - yd) * k;
      let nz = 1;
      const len = Math.hypot(nx, ny, nz);
      nx /= len;
      ny /= len;
      nz /= len;
      const i = (y * S + x) * 4;
      data[i] = Math.round((nx * 0.5 + 0.5) * 255);
      data[i + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      data[i + 2] = Math.round((nz * 0.5 + 0.5) * 255);
      data[i + 3] = 255;
    }
  }
  const t = new THREE.DataTexture(data, S, S, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = 8;
  t.needsUpdate = true;
  snowNormalTex = markShared(t);
  return t;
}

// ── uber material ───────────────────────────────────────────────────────────

export type UberMaterial = THREE.MeshStandardMaterial & { userData: { emit: { value: number } } };

/** Create an uber material. `userData.emit.value` scales every emissive part (lights on/off). */
export function createUberMaterial(): UberMaterial {
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, metalness: 0 }) as UberMaterial;
  const emit = { value: 1 };
  mat.userData.emit = emit;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uGrainMap = { value: getGrainTexture() };
    shader.uniforms.uEmit = emit;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec4 surf;\nvarying vec4 vSurf;\nvarying vec2 vGrainUv;')
      .replace('#include <uv_vertex>', '#include <uv_vertex>\nvSurf = surf;\nvGrainUv = uv;');
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        '#include <common>\nuniform sampler2D uGrainMap;\nuniform float uEmit;\nvarying vec4 vSurf;\nvarying vec2 vGrainUv;',
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        {
          float stGrain = texture2D(uGrainMap, vGrainUv).r;
          diffuseColor.rgb *= mix(1.0, stGrain * 1.1, vSurf.w);
          diffuseColor.rgb *= 1.0 - step(0.999, vSurf.z) * 0.88;
        }`,
      )
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = vSurf.x;')
      .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = vSurf.y;')
      .replace(
        '#include <emissivemap_fragment>',
        '#include <emissivemap_fragment>\ntotalEmissiveRadiance += vColor.rgb * vSurf.z * uEmit;',
      );
  };
  mat.customProgramCacheKey = () => 'st-uber-1';
  return mat;
}

let sharedUber: UberMaterial | null = null;
/** Shared uber material for static, always-lit props. Never disposed by env handles. */
export function getSharedUberMaterial(): UberMaterial {
  if (!sharedUber) sharedUber = markShared(createUberMaterial());
  return sharedUber;
}

// ── light pools ─────────────────────────────────────────────────────────────

/** Additive vertex-coloured pool material; `opacity` scales the whole batch. */
export function createPoolMaterial(): THREE.MeshBasicMaterial {
  markShared(getLightPoolTexture());
  return new THREE.MeshBasicMaterial({
    map: getLightPoolTexture(),
    vertexColors: true,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    fog: false,
    toneMapped: true,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
}

let sharedPool: THREE.MeshBasicMaterial | null = null;
export function getSharedPoolMaterial(): THREE.MeshBasicMaterial {
  if (!sharedPool) sharedPool = markShared(createPoolMaterial());
  return sharedPool;
}

// ── forest ──────────────────────────────────────────────────────────────────

/** Vertex-coloured foliage; instance colour only tints where `tint` = 1; optional wind sway. */
export function createForestMaterial(q: QualitySettings): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92, metalness: 0 });
  const wind = q.fancyShaders;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = envTime;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float tint;\nuniform float uTime;')
      .replace(
        '#include <color_vertex>',
        `vColor = vec4(1.0);
        vColor.rgb *= color;
        #ifdef USE_INSTANCING_COLOR
          vColor.rgb *= mix(vec3(1.0), instanceColor.rgb, tint);
        #endif`,
      );
    if (wind) {
      shader.vertexShader = shader.vertexShader.replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        #ifdef USE_INSTANCING
        {
          float stPh = dot(instanceMatrix[3].xz, vec2(0.21, 0.17));
          float stH = max(transformed.y - 0.8, 0.0);
          float stS = (sin(uTime * 0.85 + stPh) * 0.6 + sin(uTime * 2.1 + stPh * 2.3) * 0.22) * stH * stH * 0.0022;
          transformed.x += stS;
          transformed.z += stS * 0.55;
        }
        #endif`,
      );
    }
  };
  mat.customProgramCacheKey = () => (wind ? 'st-forest-w' : 'st-forest');
  return mat;
}

// ── ice ─────────────────────────────────────────────────────────────────────

/** Specular IBL multiplier for ice (compensates the engine's low scene.environmentIntensity). */
export const ICE_ENV_BOOST = 2.6;

/** Boost specular IBL reflections of a standard/physical material in-shader (glossy ice, wet surfaces). */
export function applyEnvBoost<T extends THREE.MeshStandardMaterial>(mat: T, boost = ICE_ENV_BOOST): T {
  const uEnvBoost = { value: boost };
  mat.userData.envBoost = uEnvBoost;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uEnvBoost = uEnvBoost;
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uEnvBoost;')
      .replace(
        '#include <lights_fragment_maps>',
        `#include <lights_fragment_maps>
        #if defined( USE_ENVMAP ) && defined( RE_IndirectSpecular )
          radiance *= uEnvBoost;
          #ifdef USE_CLEARCOAT
            clearcoatRadiance *= uEnvBoost;
          #endif
        #endif`,
      );
  };
  mat.customProgramCacheKey = () => 'st-envboost';
  return mat;
}

export interface IceOptions {
  color?: THREE.ColorRepresentation;
  emissive?: THREE.ColorRepresentation;
  emissiveIntensity?: number;
  roughness?: number;
  /** fresnel rim glow strength (fancyShaders only) */
  rim?: number;
  rimColor?: THREE.ColorRepresentation;
  flat?: boolean;
  physical?: boolean;
  map?: THREE.Texture | null;
  emissiveMap?: THREE.Texture | null;
}

/** Glassy ice without transmission: low roughness, clearcoat (non-low), inner glow + fresnel rim. */
export function createIceMaterial(q: QualitySettings, o: IceOptions = {}): THREE.MeshStandardMaterial {
  const params: THREE.MeshStandardMaterialParameters = {
    color: new THREE.Color(o.color ?? PALETTE.ice),
    roughness: o.roughness ?? 0.1,
    metalness: 0,
    emissive: new THREE.Color(o.emissive ?? PALETTE.iceDeep),
    emissiveIntensity: o.emissiveIntensity ?? 0.35,
    flatShading: o.flat ?? true,
    envMapIntensity: 1.6,
  };
  if (o.map) params.map = o.map;
  if (o.emissiveMap) params.emissiveMap = o.emissiveMap;
  const mat =
    (o.physical ?? true) && q.tier !== 'low'
      ? new THREE.MeshPhysicalMaterial({ ...params, clearcoat: 1, clearcoatRoughness: 0.06, ior: 1.31 })
      : new THREE.MeshStandardMaterial(params);
  const rim = q.fancyShaders ? (o.rim ?? 0.9) : 0;
  const uRim = { value: rim };
  const uRimColor = { value: new THREE.Color(o.rimColor ?? PALETTE.auroraTeal) };
  // The engine drives IBL through scene.environmentIntensity (which overrides
  // envMapIntensity), so ice boosts its own specular reflections in-shader.
  const uEnvBoost = { value: ICE_ENV_BOOST };
  mat.userData.rim = uRim;
  mat.userData.envBoost = uEnvBoost;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uRim = uRim;
    shader.uniforms.uRimColor = uRimColor;
    shader.uniforms.uEnvBoost = uEnvBoost;
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uRim;\nuniform vec3 uRimColor;\nuniform float uEnvBoost;')
      .replace(
        '#include <lights_fragment_maps>',
        `#include <lights_fragment_maps>
        #if defined( USE_ENVMAP ) && defined( RE_IndirectSpecular )
          radiance *= uEnvBoost;
          #ifdef USE_CLEARCOAT
            clearcoatRadiance *= uEnvBoost;
          #endif
        #endif`,
      );
    if (rim > 0) {
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
        {
          float stF = 1.0 - abs(dot(normal, normalize(vViewPosition)));
          totalEmissiveRadiance += uRimColor * (stF * stF * stF) * uRim;
        }`,
      );
    }
  };
  mat.customProgramCacheKey = () => (rim > 0 ? 'st-ice-rim' : 'st-ice');
  return mat;
}

