/**
 * Scene orchestration: lighting rig, fog, PMREM environment, the two
 * environments (village / arena, built lazily and cached), the Christmas
 * tree, arena gift field and the shared festival FX layers.
 */
import * as THREE from 'three';
import { ARENA_MAP, VILLAGE_MAP } from '@snowtogether/shared';
import { MOON_DIRECTION, PALETTE, QUALITY_PRESETS } from './art/common';
import type { QualitySettings, QualityTier } from './art/common';
import { buildArenaEnvironment, buildVillageEnvironment, createEnvironmentTexture } from './art/env';
import type { ArenaEnvHandle, VillageEnvHandle } from './art/env';
import { createChristmasTree, createEffects, createFireworks, createGiftField } from './art/actors';
import type { ChristmasTreeHandle, EffectsHandle, FireworksHandle, GiftFieldHandle } from './art/actors';
import type { Engine } from './Engine';

export type WorldMode = 'village' | 'arena';

const SHADOW_EXTENT = 26;

export class World {
  readonly scene = new THREE.Scene();
  readonly actors = new THREE.Group();
  readonly hemi: THREE.HemisphereLight;
  readonly moon: THREE.DirectionalLight;
  q: QualitySettings;
  mode: WorldMode = 'village';
  village: VillageEnvHandle | null = null;
  arena: ArenaEnvHandle | null = null;
  tree: ChristmasTreeHandle | null = null;
  gifts: GiftFieldHandle | null = null;
  fireworks!: FireworksHandle;
  effects!: EffectsHandle;
  private envTex: THREE.Texture | null = null;
  private readonly baseHemiSky = new THREE.Color(PALETTE.hemiSky);
  private readonly flashColor = new THREE.Color();
  private flash = 0;
  private readonly tmp = new THREE.Vector3();
  /** Called when a firework bursts (distance from the show centre). */
  onBoom: ((distance: number) => void) | null = null;
  onLaunch: (() => void) | null = null;

  constructor(private readonly engine: Engine) {
    this.q = engine.quality;
    const s = this.scene;
    s.background = new THREE.Color(PALETTE.fog);
    s.fog = new THREE.FogExp2(PALETTE.fog, 0.0105);

    this.hemi = new THREE.HemisphereLight(PALETTE.hemiSky, PALETTE.hemiGround, 0.95);
    s.add(this.hemi);

    this.moon = new THREE.DirectionalLight(PALETTE.moonlight, 1.55);
    this.moon.position.copy(MOON_DIRECTION).multiplyScalar(60);
    s.add(this.moon, this.moon.target);
    this.configureShadows();

    s.add(this.actors);
    this.buildShared();
    this.envTex = createEnvironmentTexture(engine.renderer);
    s.environment = this.envTex;
    s.environmentIntensity = 0.32;
    engine.setScene(s);
  }

  private configureShadows(): void {
    const q = this.q;
    const m = this.moon;
    m.castShadow = q.shadows;
    if (!q.shadows) return;
    m.shadow.mapSize.set(q.shadowMapSize, q.shadowMapSize);
    const cam = m.shadow.camera;
    cam.left = -SHADOW_EXTENT;
    cam.right = SHADOW_EXTENT;
    cam.top = SHADOW_EXTENT;
    cam.bottom = -SHADOW_EXTENT;
    cam.near = 1;
    cam.far = 140;
    cam.updateProjectionMatrix();
    m.shadow.bias = -0.0006;
    m.shadow.normalBias = 0.035;
    m.shadow.radius = 2;
    m.shadow.map?.dispose();
    (m.shadow as { map: THREE.WebGLRenderTarget | null }).map = null;
  }

  private buildShared(): void {
    this.fireworks = createFireworks(this.q);
    this.fireworks.onFlash = (color, strength) => {
      this.flashColor.copy(color);
      this.flash = Math.min(1.6, this.flash + strength);
    };
    this.fireworks.onBurst = (d) => this.onBoom?.(d);
    this.fireworks.onLaunch = () => this.onLaunch?.();
    this.effects = createEffects(this.q);
    this.scene.add(this.fireworks.object, this.effects.object);
  }

  private disposeShared(): void {
    this.fireworks.stop();
    this.scene.remove(this.fireworks.object, this.effects.object);
    this.fireworks.dispose?.();
    this.effects.dispose?.();
  }

  /** Lazily build the environment for a mode and make it the active one. */
  setMode(mode: WorldMode): void {
    this.mode = mode;
    if (mode === 'village') {
      if (!this.village) {
        this.village = buildVillageEnvironment(VILLAGE_MAP, this.q);
        this.tree = createChristmasTree(this.q);
        this.tree.object.position.set(VILLAGE_MAP.tree.x, 0, VILLAGE_MAP.tree.z);
      }
      if (this.arena) this.scene.remove(this.arena.object);
      if (this.gifts) this.scene.remove(this.gifts.object);
      this.scene.add(this.village.object, this.tree!.object);
      (this.scene.fog as THREE.FogExp2).density = 0.0105;
    } else {
      if (!this.arena) {
        this.arena = buildArenaEnvironment(ARENA_MAP, this.q);
        this.gifts = createGiftField(this.q);
      }
      if (this.village) this.scene.remove(this.village.object);
      if (this.tree) this.scene.remove(this.tree.object);
      this.scene.add(this.arena.object, this.gifts!.object);
      (this.scene.fog as THREE.FogExp2).density = 0.0088;
    }
    this.fireworks.stop();
  }

  /** Rebuild all art for a new quality tier (keeps the current mode). */
  setQuality(tier: QualityTier): void {
    this.q = QUALITY_PRESETS[tier];
    this.disposeEnv();
    this.disposeShared();
    this.configureShadows();
    this.buildShared();
    this.setMode(this.mode);
  }

  private disposeEnv(): void {
    for (const h of [this.village, this.arena, this.tree, this.gifts]) {
      if (!h) continue;
      this.scene.remove(h.object);
      h.dispose?.();
    }
    this.village = null;
    this.arena = null;
    this.tree = null;
    this.gifts = null;
  }

  /** Keep the shadow frustum + snowfall centred on what the camera looks at. */
  update(dt: number, elapsed: number, focus: THREE.Vector3, camera: THREE.Camera): void {
    const env = this.mode === 'village' ? this.village : this.arena;
    env?.update?.(dt, elapsed);
    if (env) env.snowfall.setCenter(camera.position.x, camera.position.z);
    if (this.mode === 'village') this.tree?.update?.(dt, elapsed);
    else this.gifts?.update?.(dt, elapsed);
    this.fireworks.update?.(dt, elapsed);
    this.effects.update?.(dt, elapsed);

    if (this.moon.castShadow) {
      // Texel snapping avoids shadow shimmer while the camera moves.
      const texel = (SHADOW_EXTENT * 2) / this.q.shadowMapSize;
      const fx = Math.round(focus.x / texel) * texel;
      const fz = Math.round(focus.z / texel) * texel;
      this.moon.target.position.set(fx, 0, fz);
      this.tmp.copy(MOON_DIRECTION).multiplyScalar(60);
      this.moon.position.set(fx + this.tmp.x, this.tmp.y, fz + this.tmp.z);
      this.moon.target.updateMatrixWorld();
    }

    // Firework flashes tint the ambient light briefly.
    if (this.flash > 0.001) {
      this.flash *= Math.exp(-dt * 5.5);
      this.hemi.color.copy(this.baseHemiSky).lerp(this.flashColor, Math.min(0.55, this.flash * 0.35));
      this.hemi.intensity = 0.95 + this.flash * 0.9;
      this.engine.bloomBoost = this.flash * 0.45;
    } else if (this.flash !== 0) {
      this.flash = 0;
      this.hemi.color.copy(this.baseHemiSky);
      this.hemi.intensity = 0.95;
      this.engine.bloomBoost = 0;
    }
  }

  dispose(): void {
    this.disposeEnv();
    this.disposeShared();
    this.envTex?.dispose();
  }
}
