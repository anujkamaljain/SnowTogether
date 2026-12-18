/**
 * Art conventions shared by every procedural art module.
 *
 * World units: meters. Y is up. Ground plane is y = 0 inside the play area.
 * Model forward is local +Z; rotation.y = dir (see packages/shared/src/maps.ts).
 *
 * Rendering pipeline (owned by the Engine, not by art modules):
 *  - WebGLRenderer, physically-correct lighting (three r187 defaults),
 *    outputColorSpace = SRGB, ACES Filmic tone mapping.
 *  - Lights: one HemisphereLight + one shadow-casting DirectionalLight (the
 *    moon, coming from MOON_DIRECTION) + scene.environment (PMREM) for PBR
 *    reflections. Fog: FogExp2 in the scene's horizon colour.
 *  - Post-processing (medium/high tier): HDR half-float buffer → mipmap bloom
 *    (luminance threshold ≈ 1.0) → tone mapping → SMAA/MSAA. Low tier renders
 *    straight to screen without post-processing.
 *
 * Rules for art modules:
 *  - Use MeshStandardMaterial / MeshPhysicalMaterial for solid surfaces.
 *  - Anything that should GLOW: emissive colour with emissiveIntensity 2–8 (HDR)
 *    so bloom picks it up; non-glowing surfaces must stay below luminance 1.
 *  - Real lights are expensive on phones. An art module may add at most ONE
 *    PointLight (no shadows) and only where stated in its brief. Fake the rest
 *    with emissive materials + additive "light pool" decals on the snow.
 *  - Custom ShaderMaterials must output linear HDR colour and end with
 *      #include <tonemapping_fragment>
 *      #include <colorspace_fragment>
 *    Set `fog: false` unless the shader includes the fog chunks.
 *  - Merge static geometry (BufferGeometryUtils.mergeGeometries) per material;
 *    use InstancedMesh for repeated props. No per-frame allocations.
 *  - castShadow on major solid props only when quality.shadows is true;
 *    receiveShadow on ground and big surfaces.
 *  - Generate textures procedurally (CanvasTexture / DataTexture), once, and
 *    cache them. No external asset files — everything is original.
 *  - Scale detail with QualitySettings (particles, detail, density).
 */
import * as THREE from 'three';
import { mulberry32 } from '@snowtogether/shared';

export type QualityTier = 'low' | 'medium' | 'high';

export interface QualitySettings {
  tier: QualityTier;
  shadows: boolean;
  shadowMapSize: number;
  /** multiplier for particle counts (snow, embers, smoke, fireworks) */
  particles: number;
  /** multiplier for geometry tessellation (segments) */
  detail: number;
  /** multiplier for decorative instance counts (forest trees, rocks, bulbs) */
  density: number;
  bloom: boolean;
  maxPixelRatio: number;
  /** allow costlier shader features (sparkle, multi-layer aurora, soft particles) */
  fancyShaders: boolean;
}

export const QUALITY_PRESETS: Readonly<Record<QualityTier, QualitySettings>> = {
  low: {
    tier: 'low',
    shadows: false,
    shadowMapSize: 512,
    particles: 0.35,
    detail: 0.55,
    density: 0.45,
    bloom: false,
    maxPixelRatio: 1.25,
    fancyShaders: false,
  },
  medium: {
    tier: 'medium',
    shadows: true,
    shadowMapSize: 1024,
    particles: 0.65,
    detail: 0.8,
    density: 0.7,
    bloom: true,
    maxPixelRatio: 1.6,
    fancyShaders: true,
  },
  high: {
    tier: 'high',
    shadows: true,
    shadowMapSize: 2048,
    particles: 1,
    detail: 1,
    density: 1,
    bloom: true,
    maxPixelRatio: 2,
    fancyShaders: true,
  },
};

/** Every art module returns one of these. */
export interface ArtHandle<T extends THREE.Object3D = THREE.Object3D> {
  readonly object: T;
  /** dt and elapsed are in seconds. */
  update?(dt: number, elapsed: number): void;
  dispose?(): void;
}

/** Twilight winter-festival palette (sRGB hex). */
export const PALETTE = {
  skyTop: '#070b26',
  skyMid: '#18245e',
  skyHorizon: '#4a4f9c',
  horizonGlow: '#f39a6b',
  fog: '#26336e',
  moon: '#eef3ff',
  moonlight: '#c4d4ff',
  hemiSky: '#8ea6ff',
  hemiGround: '#d9e3ff',

  snow: '#eef3ff',
  snowShadow: '#b8c6ea',
  path: '#c3cde6',
  ice: '#a9dcff',
  iceDeep: '#4f8fd6',

  pine: '#1d4a38',
  pineLight: '#2e6b50',
  bark: '#4a3121',
  wood: '#7a4a2a',
  woodDark: '#4a2c17',
  stone: '#7d8597',
  roofSnow: '#f4f8ff',

  windowGlow: '#ffb547',
  fire: '#ff8a2b',
  ember: '#ffcf6b',
  gold: '#f6c453',
  red: '#e63950',
  green: '#2ecc71',
  candyWhite: '#fff7f2',

  auroraGreen: '#39ffa5',
  auroraTeal: '#2de2e6',
  auroraViolet: '#a66bff',

  teamA: '#ff4d6d',
  teamB: '#38b6ff',
} as const;

/** Direction pointing TOWARD the moon (light comes from here). */
export const MOON_DIRECTION = new THREE.Vector3(0.5, 0.62, 0.45).normalize();

/** Seeded PRNG for deterministic decoration. */
export function seeded(seed: number): () => number {
  return mulberry32(seed);
}

/** Dispose geometries, materials and textures below an object. */
export function disposeObject(root: THREE.Object3D): void {
  const seen = new Set<unknown>();
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (mesh.geometry && !seen.has(mesh.geometry)) {
      seen.add(mesh.geometry);
      mesh.geometry.dispose();
    }
    const mat = (mesh as { material?: THREE.Material | THREE.Material[] }).material;
    const mats = Array.isArray(mat) ? mat : mat ? [mat] : [];
    for (const m of mats) {
      if (seen.has(m)) continue;
      seen.add(m);
      for (const v of Object.values(m as unknown as Record<string, unknown>)) {
        if (v instanceof THREE.Texture && !seen.has(v)) {
          seen.add(v);
          v.dispose();
        }
      }
      m.dispose();
    }
  });
}

/** Shared light-pool texture (soft radial gradient) for fake lights on snow. */
let lightPoolTex: THREE.Texture | null = null;
export function getLightPoolTexture(): THREE.Texture {
  if (lightPoolTex) return lightPoolTex;
  const size = 128;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d')!;
  const grd = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  grd.addColorStop(0, 'rgba(255,255,255,1)');
  grd.addColorStop(0.35, 'rgba(255,255,255,0.45)');
  grd.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grd;
  g.fillRect(0, 0, size, size);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  lightPoolTex = t;
  return t;
}

/** Additive glowing decal on the ground that fakes a warm light pool. */
export function createLightPool(color: THREE.ColorRepresentation, radius: number, intensity = 0.6): THREE.Mesh {
  const mat = new THREE.MeshBasicMaterial({
    map: getLightPoolTexture(),
    color: new THREE.Color(color).multiplyScalar(intensity),
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    fog: false,
    toneMapped: true,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(radius * 2, radius * 2), mat);
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.y = 0.03;
  mesh.renderOrder = 1;
  return mesh;
}
