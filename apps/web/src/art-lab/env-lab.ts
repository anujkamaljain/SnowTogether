/**
 * Environment lab: standalone preview of the village / arena environments.
 *   /env-lab.html?scene=village|arena&q=low|medium|high[&bloom=0|1][&cam=1-5][&demo=1]
 *   (demo=1 starts with owner names + gifts in the village, a live scoreboard in the arena)
 * Keys: 1-5 camera presets · B bloom · R reset camera · Space pause
 *   village: L lights · N owner names · G gifts · H highlight
 *   arena:   S scoreboard demo · T team colours
 */
import '@fontsource-variable/fredoka';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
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
import { ARENA_MAP, TEAM_COLORS, VILLAGE_MAP } from '@snowtogether/shared';
import { MOON_DIRECTION, PALETTE, QUALITY_PRESETS, type QualityTier } from '../game/art/common';
import {
  type ArenaEnvHandle,
  type ScoreboardData,
  type VillageEnvHandle,
  buildArenaEnvironment,
  buildVillageEnvironment,
  createEnvironmentTexture,
} from '../game/art/env';

type SceneId = 'village' | 'arena';

const params = new URLSearchParams(location.search);
const sceneId: SceneId = params.get('scene') === 'arena' ? 'arena' : 'village';
const tierParam = params.get('q');
const tier: QualityTier = tierParam === 'low' || tierParam === 'medium' || tierParam === 'high' ? tierParam : 'high';
const q = QUALITY_PRESETS[tier];
let bloomOn = params.has('bloom') ? params.get('bloom') !== '0' : q.bloom;
const demo = params.get('demo') === '1';

const app = document.getElementById('app') as HTMLDivElement;
const hud = document.getElementById('hud') as HTMLDivElement;
const nav = document.getElementById('nav') as HTMLDivElement;

for (const s of ['village', 'arena'] as SceneId[]) {
  for (const t of ['low', 'medium', 'high'] as QualityTier[]) {
    const a = document.createElement('a');
    a.href = `?scene=${s}&q=${t}`;
    a.textContent = `${s} · ${t}`;
    if (s === sceneId && t === tier) a.className = 'on';
    nav.appendChild(a);
  }
}

// ── renderer / scene (mirrors the game engine's setup) ──
const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance', stencil: false });
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.shadowMap.enabled = q.shadows;
renderer.shadowMap.type = THREE.PCFShadowMap; // PCFSoftShadowMap is deprecated in r187
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, q.maxPixelRatio));
renderer.info.autoReset = false;
app.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(PALETTE.fog);
scene.fog = new THREE.FogExp2(PALETTE.fog, sceneId === 'village' ? 0.0105 : 0.0088);

const hemi = new THREE.HemisphereLight(PALETTE.hemiSky, PALETTE.hemiGround, 0.95);
scene.add(hemi);
const moon = new THREE.DirectionalLight(PALETTE.moonlight, 1.55);
moon.position.copy(MOON_DIRECTION).multiplyScalar(60);
scene.add(moon, moon.target);
const SHADOW_EXTENT = 26;
if (q.shadows) {
  moon.castShadow = true;
  moon.shadow.mapSize.set(q.shadowMapSize, q.shadowMapSize);
  const sc = moon.shadow.camera;
  sc.left = -SHADOW_EXTENT;
  sc.right = SHADOW_EXTENT;
  sc.top = SHADOW_EXTENT;
  sc.bottom = -SHADOW_EXTENT;
  sc.near = 1;
  sc.far = 140;
  sc.updateProjectionMatrix();
  moon.shadow.bias = -0.0006;
  moon.shadow.normalBias = 0.035;
  moon.shadow.radius = 2;
}

const camera = new THREE.PerspectiveCamera(55, 1, 0.1, 600);
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.08;
controls.maxPolarAngle = Math.PI * 0.495;
controls.minDistance = 1.5;
controls.maxDistance = 140;

const tEnv0 = performance.now();
const envTex = createEnvironmentTexture(renderer);
scene.environment = envTex;
scene.environmentIntensity = 0.32;
const envMs = performance.now() - tEnv0;

// ── environment ──
const tBuild0 = performance.now();
let village: VillageEnvHandle | null = null;
let arena: ArenaEnvHandle | null = null;
if (sceneId === 'village') {
  village = buildVillageEnvironment(VILLAGE_MAP, q);
  scene.add(village.object);
} else {
  arena = buildArenaEnvironment(ARENA_MAP, q);
  scene.add(arena.object);
}
const buildMs = performance.now() - tBuild0;
const env = (village ?? arena) as VillageEnvHandle | ArenaEnvHandle;

// ── camera presets ──
type Preset = [THREE.Vector3Tuple, THREE.Vector3Tuple];
const presets: Preset[] = (() => {
  if (sceneId === 'arena') {
    return [
      [
        [0, 20, 40],
        [0, 1, -2],
      ],
      [
        [0, 5.5, -7],
        [0, 4.5, -23],
      ],
      [
        [6.5, 4, 8.5],
        [0, 2.4, 0],
      ],
      [
        [-11, 4.5, 7],
        [-19.5, 0.6, 1],
      ],
      [
        [14, 3.5, -2],
        [12, 0.8, -9],
      ],
    ];
  }
  const c0 = VILLAGE_MAP.cabins[0];
  const bf = VILLAGE_MAP.bonfire;
  const k = VILLAGE_MAP.kiosk;
  const toward = (x: number, z: number, d: number, h: number): THREE.Vector3Tuple => {
    const l = Math.hypot(x, z) || 1;
    return [x - (x / l) * d, h, z - (z / l) * d];
  };
  return [
    [
      [0, 16, 36],
      [0, 2, 0],
    ],
    [toward(c0.x, c0.z, 10, 3.2), [c0.x, 2.4, c0.z]],
    [toward(bf.x, bf.z, 7.5, 2.6), [bf.x, 1, bf.z]],
    [
      [0, 3.2, -10.5],
      [0, 2.6, -20],
    ],
    [toward(k.x, k.z, 7, 2.4), [k.x, 1.6, k.z]],
  ];
})();
const applyPreset = (i: number) => {
  const p = presets[i];
  if (!p) return;
  camera.position.set(...p[0]);
  controls.target.set(...p[1]);
  controls.update();
};
applyPreset(Math.max(0, Math.min(presets.length - 1, (Number(params.get('cam')) || 1) - 1)));

// ── post-processing (same chain as the engine on medium/high) ──
let composer: EffectComposer | null = null;
const setupPost = () => {
  composer?.dispose();
  composer = null;
  if (!bloomOn) {
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.0;
    return;
  }
  renderer.toneMapping = THREE.NoToneMapping;
  const c = new EffectComposer(renderer, { frameBufferType: THREE.HalfFloatType, multisampling: tier === 'high' ? 4 : 0 });
  c.addPass(new RenderPass(scene, camera));
  const bloom = new BloomEffect({
    mipmapBlur: true,
    luminanceThreshold: 0.92,
    luminanceSmoothing: 0.3,
    intensity: 1.15,
    radius: 0.72,
    levels: tier === 'high' ? 7 : 5,
  });
  const vignette = new VignetteEffect({ offset: 0.32, darkness: 0.5 });
  const tone = new ToneMappingEffect({ mode: ToneMappingMode.ACES_FILMIC });
  c.addPass(new EffectPass(camera, bloom, vignette, tone));
  if (tier !== 'high') c.addPass(new EffectPass(camera, new SMAAEffect()));
  composer = c;
  resize();
};

function resize(): void {
  const w = Math.max(1, app.clientWidth);
  const h = Math.max(1, app.clientHeight);
  camera.aspect = w / h;
  camera.fov = w < h ? 68 : 55;
  camera.updateProjectionMatrix();
  renderer.setSize(w, h, false);
  composer?.setSize(w, h, false);
}
window.addEventListener('resize', resize);
resize();
setupPost();

// ── demo state + keys ──
let paused = false;
let litMode = 0;
let namesOn = demo;
let gifts = demo ? 6 : 0;
let highlight = false;
let boardMode = demo ? 1 : 0;
let teamMode = 0;
let timerMs = 120000;
const NAMES = ['Aurora', 'Benji', 'Chloé', 'Dmitri'];
const demoBoard = (): ScoreboardData =>
  boardMode === 0
    ? { left: null, right: null, timeLeftMs: null, label: 'Waiting for players' }
    : {
        label: 'Snowball Showdown',
        left: { name: 'Frost Foxes', score: 7 + (boardMode === 2 ? 3 : 0), color: teamMode === 1 ? TEAM_COLORS[1] : TEAM_COLORS[0] },
        right: { name: 'Ice Owls', score: 5, color: teamMode === 1 ? TEAM_COLORS[0] : TEAM_COLORS[1] },
        timeLeftMs: timerMs,
      };

const applyVillage = () => {
  if (!village) return;
  village.cabins.forEach((c, i) => {
    c.setLit(litMode === 0 ? true : litMode === 1 ? i % 2 === 0 : false);
    c.setOwnerName(namesOn ? (NAMES[i] ?? null) : null);
  });
  village.kiosk.setGiftCount(gifts);
  village.kiosk.setHighlight(highlight);
  village.portal.setHighlight(highlight);
};
const applyArena = () => {
  if (!arena) return;
  arena.setScoreboard(demoBoard());
  if (teamMode === 0) arena.setTeamColors(TEAM_COLORS[0], TEAM_COLORS[1]);
  else if (teamMode === 1) arena.setTeamColors(TEAM_COLORS[1], TEAM_COLORS[0]);
  else arena.setTeamColors(TEAM_COLORS[0], null);
};
applyVillage();
applyArena();

window.addEventListener('keydown', (e) => {
  const k = e.key.toLowerCase();
  if (k >= '1' && k <= '5') applyPreset(Number(k) - 1);
  else if (k === 'b') {
    bloomOn = !bloomOn;
    setupPost();
  } else if (k === 'r') applyPreset(0);
  else if (k === ' ') paused = !paused;
  else if (k === 'l') litMode = (litMode + 1) % 3;
  else if (k === 'n') namesOn = !namesOn;
  else if (k === 'g') gifts = (gifts + 1) % 13;
  else if (k === 'h') highlight = !highlight;
  else if (k === 's') {
    boardMode = (boardMode + 1) % 3;
    timerMs = 120000;
  } else if (k === 't') teamMode = (teamMode + 1) % 3;
  else return;
  applyVillage();
  applyArena();
});

// ── stats ──
let sceneCalls = 0;
let sceneTris = 0;
let scenePoints = 0;
scene.onAfterRender = () => {
  sceneCalls = renderer.info.render.calls;
  sceneTris = renderer.info.render.triangles;
  scenePoints = renderer.info.render.points;
};
let fpsFrames = 0;
let fpsTime = 0;
let fps = 0;
let frameMs = 0;

const clock = new THREE.Clock();
let elapsed = 0;
const help =
  sceneId === 'village'
    ? '[1-5] cams  [B] bloom  [L] lights  [N] names  [G] gifts  [H] highlight  [space] pause'
    : '[1-5] cams  [B] bloom  [S] scoreboard  [T] team colours  [space] pause';

function frame(): void {
  requestAnimationFrame(frame);
  const rawDt = clock.getDelta();
  const dt = Math.min(rawDt, 1 / 20);
  if (!paused) elapsed += dt;
  const t0 = performance.now();
  controls.update();
  if (arena && boardMode > 0 && !paused) {
    timerMs = Math.max(0, timerMs - dt * 1000);
    arena.setScoreboard(demoBoard());
  }
  env.update?.(paused ? 0 : dt, elapsed);
  env.snowfall.setCenter(camera.position.x, camera.position.z);
  if (moon.castShadow) {
    const texel = (SHADOW_EXTENT * 2) / q.shadowMapSize;
    const fx = Math.round(controls.target.x / texel) * texel;
    const fz = Math.round(controls.target.z / texel) * texel;
    moon.target.position.set(fx, 0, fz);
    moon.position.set(fx + MOON_DIRECTION.x * 60, MOON_DIRECTION.y * 60, fz + MOON_DIRECTION.z * 60);
    moon.target.updateMatrixWorld();
  }
  renderer.info.reset();
  if (composer) composer.render(dt);
  else renderer.render(scene, camera);
  frameMs = frameMs * 0.9 + (performance.now() - t0) * 0.1;

  fpsFrames++;
  fpsTime += rawDt;
  if (fpsTime >= 0.5) updateHud();
}

function updateHud(): void {
  fps = fpsFrames / Math.max(1e-3, fpsTime);
  fpsFrames = 0;
  fpsTime = 0;
  const info = renderer.info;
  const post = info.render.calls - sceneCalls;
  hud.textContent = [
    `scene ${sceneId} · q ${tier} · bloom ${bloomOn ? 'on' : 'off'} · shadows ${q.shadows ? 'on' : 'off'}`,
    `fps ${fps.toFixed(1)} · cpu ${frameMs.toFixed(2)} ms`,
    `draw calls ${sceneCalls} (scene + shadow)${post > 0 ? ` + ${post} post` : ''}`,
    `triangles ${(sceneTris / 1000).toFixed(1)}k · points ${(scenePoints / 1000).toFixed(1)}k`,
    `programs ${info.programs?.length ?? 0} · geometries ${info.memory.geometries} · textures ${info.memory.textures}`,
    `build ${buildMs.toFixed(0)} ms · env map ${envMs.toFixed(0)} ms`,
    help,
  ].join('\n');
}

requestAnimationFrame(frame);

// expose for console debugging
(window as unknown as { envLab: unknown }).envLab = { renderer, scene, camera, controls, env };
