/**
 * Renderer + post-processing + frame loop.
 *  - Medium/High: HDR half-float composer → mipmap bloom → vignette → ACES
 *    tone mapping (+ MSAA on high, SMAA on medium).
 *  - Low: direct rendering with renderer tone mapping and native MSAA.
 *  - Dynamic resolution keeps the frame time in budget on phones.
 */
import * as THREE from 'three';
import {
  BloomEffect,
  EffectComposer,
  EffectPass,
  RenderPass,
  SMAAEffect,
  ToneMappingEffect,
  ToneMappingMode,
  VignetteEffect,
} from 'postprocessing';
import { QUALITY_PRESETS } from './art/common';
import type { QualitySettings, QualityTier } from './art/common';
import { ResolutionGovernor } from './ResolutionGovernor';

export type FrameFn = (dt: number, elapsed: number) => void;

/**
 * A single NaN/Inf texel in the HDR buffer (one bad shader pixel on one GPU)
 * would otherwise be smeared by the mipmap blur into large black blocks.
 * Sanitise what the bloom reads; the main image is unaffected.
 */
function guardBloomInput(bloom: BloomEffect): void {
  const mat = bloom.luminancePass.fullscreenMaterial as THREE.ShaderMaterial;
  const read = 'vec4 texel=texture2D(inputBuffer,vUv);';
  if (!mat.fragmentShader.includes(read)) return; // library changed; nothing to patch
  mat.fragmentShader = mat.fragmentShader.replace(
    read,
    `${read}texel.rgb=clamp(texel.rgb,0.0,1e4);if(any(isnan(texel.rgb)))texel.rgb=vec3(0.0);`,
  );
  mat.needsUpdate = true;
}

export class Engine {
  readonly renderer: THREE.WebGLRenderer;
  readonly camera: THREE.PerspectiveCamera;
  quality: QualitySettings;
  scene: THREE.Scene = new THREE.Scene();
  private composer: EffectComposer | null = null;
  private renderPass: RenderPass | null = null;
  private bloom: BloomEffect | null = null;
  private frameFns = new Set<FrameFn>();
  private running = false;
  private raf = 0;
  private lastTime = 0;
  private elapsed = 0;
  private resizeObs: ResizeObserver;
  /** Dynamic resolution (see ResolutionGovernor). */
  private readonly governor = new ResolutionGovernor(
    () => this.resize(),
    () => this.onOverBudget?.(),
  );
  /** extra bloom boost (fireworks flash etc.) */
  bloomBoost = 0;
  /**
   * Called when the device stays over budget even after dynamic resolution
   * did what it could (GPU at the resolution floor, or a busy CPU).
   */
  onOverBudget: (() => void) | null = null;

  constructor(
    readonly canvas: HTMLCanvasElement,
    tier: QualityTier,
  ) {
    this.quality = QUALITY_PRESETS[tier];
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: tier === 'low',
      powerPreference: 'high-performance',
      alpha: false,
      stencil: false,
      depth: true,
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    // The composer renders several passes per frame; count them all.
    this.renderer.info.autoReset = false;
    this.camera = new THREE.PerspectiveCamera(55, 1, 0.1, 600);
    this.applyQuality(tier);
    this.resizeObs = new ResizeObserver(() => this.resize());
    this.resizeObs.observe(canvas.parentElement ?? canvas);
    document.addEventListener('visibilitychange', this.onVisibility);
    canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      this.stop();
    });
    canvas.addEventListener('webglcontextrestored', () => this.start());
  }

  get tier(): QualityTier {
    return this.quality.tier;
  }

  /** Median frame rate of the last measurement window. */
  get fps(): number {
    return this.governor.fps;
  }

  /** Median CPU time per frame (ms) of the last measurement window. */
  get cpuMs(): number {
    return this.governor.cpuMs;
  }

  applyQuality(tier: QualityTier): void {
    this.quality = QUALITY_PRESETS[tier];
    const q = this.quality;
    this.renderer.shadowMap.enabled = q.shadows;
    this.renderer.shadowMap.needsUpdate = true;
    this.governor.reset(Math.min(window.devicePixelRatio || 1, q.maxPixelRatio), performance.now());
    this.composer?.dispose();
    this.composer = null;
    this.renderPass = null;
    this.bloom = null;
    if (q.bloom) {
      this.renderer.toneMapping = THREE.NoToneMapping;
      const composer = new EffectComposer(this.renderer, {
        frameBufferType: THREE.HalfFloatType,
        multisampling: tier === 'high' ? 4 : 0,
      });
      this.renderPass = new RenderPass(this.scene, this.camera);
      composer.addPass(this.renderPass);
      this.bloom = new BloomEffect({
        mipmapBlur: true,
        luminanceThreshold: 0.92,
        luminanceSmoothing: 0.3,
        intensity: 1.15,
        radius: 0.72,
        levels: tier === 'high' ? 7 : 5,
      });
      guardBloomInput(this.bloom);
      const vignette = new VignetteEffect({ offset: 0.32, darkness: 0.5 });
      const tone = new ToneMappingEffect({ mode: ToneMappingMode.ACES_FILMIC });
      composer.addPass(new EffectPass(this.camera, this.bloom, vignette, tone));
      if (tier !== 'high') composer.addPass(new EffectPass(this.camera, new SMAAEffect()));
      this.composer = composer;
    } else {
      this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
      this.renderer.toneMappingExposure = 1.0;
    }
    this.resize();
  }

  setScene(scene: THREE.Scene): void {
    this.scene = scene;
    if (this.renderPass) this.renderPass.mainScene = scene;
  }

  addFrame(fn: FrameFn): () => void {
    this.frameFns.add(fn);
    return () => this.frameFns.delete(fn);
  }

  resize(): void {
    const parent = this.canvas.parentElement ?? this.canvas;
    const w = Math.max(1, parent.clientWidth);
    const h = Math.max(1, parent.clientHeight);
    this.camera.aspect = w / h;
    // Wider FOV in portrait so phones still see enough of the world.
    this.camera.fov = w < h ? 68 : 55;
    this.camera.updateProjectionMatrix();
    this.renderer.setPixelRatio(this.governor.ratio);
    this.renderer.setSize(w, h, false);
    this.composer?.setSize(w, h, false);
  }

  private onVisibility = () => {
    if (document.hidden) this.stop();
    else this.start();
  };

  start(): void {
    if (this.running) return;
    this.running = true;
    this.lastTime = performance.now();
    this.governor.resume(this.lastTime);
    const loop = (now: number) => {
      if (!this.running) return;
      this.raf = requestAnimationFrame(loop);
      this.frame(now);
    };
    this.raf = requestAnimationFrame(loop);
  }

  stop(): void {
    this.running = false;
    cancelAnimationFrame(this.raf);
  }

  private frame(now: number): void {
    const t0 = performance.now();
    const interval = Math.max(0, now - this.lastTime);
    // Clamp so a hitch or a background tab never produces a huge step.
    const dt = Math.min(interval / 1000, 1 / 20);
    this.lastTime = now;
    this.elapsed += dt;
    this.renderer.info.reset();
    for (const fn of this.frameFns) fn(dt, this.elapsed);
    if (this.bloom) this.bloom.intensity = 1.15 + this.bloomBoost;
    if (this.composer) this.composer.render(dt);
    else this.renderer.render(this.scene, this.camera);
    this.governor.sample(interval, performance.now() - t0, now);
  }

  /** Compile shaders up-front to avoid hitches when new things appear. */
  async precompile(scene: THREE.Scene): Promise<void> {
    try {
      await this.renderer.compileAsync(scene, this.camera);
    } catch {
      this.renderer.compile(scene, this.camera);
    }
  }

  dispose(): void {
    this.stop();
    this.resizeObs.disconnect();
    document.removeEventListener('visibilitychange', this.onVisibility);
    this.composer?.dispose();
    this.renderer.dispose();
  }
}
