/**
 * Actors lab: standalone preview of the avatars, Christmas tree, gifts, fireworks & FX.
 *   /actors-lab.html?q=low|medium|high[&bloom=0|1]
 * Keys: B bloom · Space pause · F fireworks · L late-join show · C confetti · P parade
 *       E emote · T tree celebrate · H highlight next slot
 * Click an ornament slot on the tree to highlight it and hang the selected icon's ornament.
 * The renderer / lights / post chain mirror the game engine (bloom tiers: HalfFloat composer,
 * NoToneMapping + ACES in post; low tier: renderer ACES, no bloom).
 */
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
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
import { AVATARS, EMOTE_IDS, ORNAMENT_IDS, TEAM_COLORS, type EmoteId, type OrnamentId } from '@snowtogether/shared';
import { MOON_DIRECTION, PALETTE, QUALITY_PRESETS, type QualityTier } from '../game/art/common';
import {
  type AvatarHandle,
  createAvatar,
  createChristmasTree,
  createEffects,
  createFireworks,
  createGiftField,
  renderOrnamentIcons,
} from '../game/art/actors';

const params = new URLSearchParams(location.search);
const tierParam = params.get('q');
const tier: QualityTier = tierParam === 'low' || tierParam === 'medium' || tierParam === 'high' ? tierParam : 'high';
const q = QUALITY_PRESETS[tier];
let bloomOn = params.has('bloom') ? params.get('bloom') !== '0' : q.bloom;

const app = document.getElementById('app') as HTMLDivElement;
const hud = document.getElementById('hud') as HTMLDivElement;
const panel = document.getElementById('panel') as HTMLDivElement;
const iconBar = document.getElementById('icons') as HTMLDivElement;

// ── renderer / scene ──
const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance', stencil: false });
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.shadowMap.enabled = q.shadows;
renderer.shadowMap.type = THREE.PCFShadowMap; // PCFSoftShadowMap is deprecated in r187 (PCF + shadow.radius)
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, q.maxPixelRatio));
renderer.info.autoReset = false;
app.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(PALETTE.fog);
scene.fog = new THREE.FogExp2(PALETTE.fog, 0.012);

const HEMI_BASE = new THREE.Color(PALETTE.hemiSky);
const hemi = new THREE.HemisphereLight(PALETTE.hemiSky, PALETTE.hemiGround, 0.95);
scene.add(hemi);
const moon = new THREE.DirectionalLight(PALETTE.moonlight, 1.55);
moon.position.copy(MOON_DIRECTION).multiplyScalar(50);
moon.target.position.set(0, 0, -3);
scene.add(moon, moon.target);
if (q.shadows) {
  moon.castShadow = true;
  moon.shadow.mapSize.set(q.shadowMapSize, q.shadowMapSize);
  const sc = moon.shadow.camera;
  sc.left = -20;
  sc.right = 20;
  sc.top = 20;
  sc.bottom = -20;
  sc.near = 1;
  sc.far = 120;
  sc.updateProjectionMatrix();
  moon.shadow.bias = -0.0006;
  moon.shadow.normalBias = 0.035;
  moon.shadow.radius = 2;
}

{
  const pmrem = new THREE.PMREMGenerator(renderer);
  const room = new RoomEnvironment();
  scene.environment = pmrem.fromScene(room, 0.04).texture;
  scene.environmentIntensity = 0.3;
  room.dispose();
  pmrem.dispose();
}

const ground = new THREE.Mesh(
  new THREE.CircleGeometry(90, 72).rotateX(-Math.PI / 2),
  new THREE.MeshStandardMaterial({ color: PALETTE.snow, roughness: 0.93, metalness: 0 }),
);
ground.name = 'ground';
ground.receiveShadow = q.shadows;
scene.add(ground);

const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 400);
camera.position.set(0, 3.8, 17);
const controls = new OrbitControls(camera, renderer.domElement);
controls.target.set(0, 4.2, -4);
controls.enableDamping = true;
controls.dampingFactor = 0.08;
controls.maxPolarAngle = Math.PI * 0.495;
controls.minDistance = 1.2;
controls.maxDistance = 120;

// ── post-processing (same chain as the engine on medium/high) ──
let composer: EffectComposer | null = null;
let bloom: BloomEffect | null = null;
function setupPost(): void {
  composer?.dispose();
  composer = null;
  bloom = null;
  if (!bloomOn) {
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1;
    return;
  }
  renderer.toneMapping = THREE.NoToneMapping;
  const c = new EffectComposer(renderer, { frameBufferType: THREE.HalfFloatType, multisampling: tier === 'high' ? 4 : 0 });
  c.addPass(new RenderPass(scene, camera));
  bloom = new BloomEffect({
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
}

function resize(): void {
  const w = Math.max(1, app.clientWidth);
  const h = Math.max(1, app.clientHeight);
  camera.aspect = w / h;
  camera.fov = w < h ? 66 : 50;
  camera.updateProjectionMatrix();
  renderer.setSize(w, h, false);
  composer?.setSize(w, h, false);
}
window.addEventListener('resize', resize);
resize();
setupPost();

// ── actors ──
const tBuild0 = performance.now();
const TREE_POS = new THREE.Vector3(0, 0, -8);
const tree = createChristmasTree(q);
tree.object.position.copy(TREE_POS);
scene.add(tree.object);

const gifts = createGiftField(q);
scene.add(gifts.object);

const fireworks = createFireworks(q);
scene.add(fireworks.object);

const effects = createEffects(q);
scene.add(effects.object);

interface LabAvatar {
  h: AvatarHandle;
  i: number;
  preset: number;
  speed: number;
  stage: number;
}
const avatars: LabAvatar[] = AVATARS.map((preset, i) => {
  const h = createAvatar(preset, q);
  scene.add(h.object);
  return { h, i, preset: i, speed: 0, stage: -1 };
});
const buildMs = performance.now() - tBuild0;

// ── state ──
type Motion = 'cycle' | 'idle' | 'walk' | 'run';
let motion: Motion = 'cycle';
let parade = false;
let paradeTheta = 0;
let celebrating = false;
let teams = false;
let paused = false;
let elapsed = 0;
let emoteIdx = 0;
let highlight: number | null = null;
let selectedOrnament: OrnamentId | null = null;
let fillTimer = -1;
let fillNext = 0;
let festive = 0.6;
const ROW_Z = 3;
const PARADE_R = 6.2;
const SPEED: Record<Exclude<Motion, 'cycle'>, number> = { idle: 0, walk: 2.6, run: 6.2 };
const tmpV = new THREE.Vector3();
const tmpV2 = new THREE.Vector3();

// fireworks → lighting flash (same response as the game world) + counters
let flash = 0;
const flashColor = new THREE.Color();
let launches = 0;
let booms = 0;
let lastBoom = 0;
fireworks.onFlash = (c, s) => {
  flash = Math.min(1.6, flash + s);
  flashColor.copy(c);
};
fireworks.onBurst = (d) => {
  booms++;
  lastBoom = d;
};
fireworks.onLaunch = () => {
  launches++;
};

let prints = 0;
for (const a of avatars) {
  a.h.onFootstep = (side, pos) => {
    if (!parade) return; // walking in place in the row: no prints
    effects.footprint(pos.x, pos.z, a.h.object.rotation.y, side);
    prints++;
    if (a.speed > 4.5 && Math.random() < 0.4) effects.snowPuff(tmpV2.set(pos.x, 0.12, pos.z));
  };
}

const randomOrnament = (): OrnamentId => ORNAMENT_IDS[Math.floor(Math.random() * ORNAMENT_IDS.length)];

function randomFill(): void {
  for (let s = 0; s < 12; s++) tree.setSlot(s, Math.random() < 0.85 ? randomOrnament() : null, true);
}
function clearTree(): void {
  fillTimer = -1;
  for (let s = 0; s < 12; s++) tree.setSlot(s, null, false);
}

let unclaimed: string[] = [];
function resetGifts(dropIn: boolean): void {
  const list: { giftId: string; x: number; z: number; claimed: boolean }[] = [];
  for (let i = 0; i < 10; i++) {
    const row = Math.floor(i / 4);
    list.push({ giftId: `g${i}`, x: 8.6 + (i % 4) * 1.35 + (row % 2) * 0.6, z: -6.2 + row * 1.7, claimed: false });
  }
  gifts.setGifts(list, dropIn);
  unclaimed = list.map((g) => g.giftId);
}

function claimOne(): void {
  if (!unclaimed.length) {
    resetGifts(true);
    return;
  }
  const id = unclaimed.splice(Math.floor(Math.random() * unclaimed.length), 1)[0];
  const a = avatars[Math.floor(Math.random() * avatars.length)];
  gifts.claim(id, a.h.object.position.clone().setY(1.1), TEAM_COLORS[a.i % 2]);
}

const FW_CENTER = new THREE.Vector3(0, 0, -30);
function startShow(lateMs: number, durationMs = 12000, intensity = 1): void {
  fireworks.show(Math.floor(Math.random() * 1e9), {
    center: FW_CENTER,
    radius: 20,
    durationMs,
    startAtMs: performance.now() - lateMs,
    intensity,
  });
}

function emoteAll(e: EmoteId): void {
  for (const a of avatars) a.h.playEmote(e);
}

function setHighlight(slot: number | null): void {
  highlight = slot;
  tree.highlightSlot(slot);
}

// ── UI ──
function section(title: string): HTMLDivElement {
  const h = document.createElement('h3');
  h.textContent = title;
  panel.appendChild(h);
  const row = document.createElement('div');
  row.className = 'row';
  panel.appendChild(row);
  return row;
}
function button(row: HTMLElement, label: string, fn: (b: HTMLButtonElement) => void, title?: string): HTMLButtonElement {
  const b = document.createElement('button');
  b.textContent = label;
  if (title) b.title = title;
  b.onclick = () => fn(b);
  row.appendChild(b);
  return b;
}

{
  const row = section('Quality');
  for (const t of ['low', 'medium', 'high'] as QualityTier[]) {
    const a = document.createElement('a');
    a.href = `?q=${t}${params.has('bloom') ? `&bloom=${params.get('bloom')}` : ''}`;
    a.textContent = t;
    if (t === tier) a.className = 'on';
    row.appendChild(a);
  }
  const bb = button(row, 'bloom', (b) => {
    bloomOn = !bloomOn;
    b.classList.toggle('on', bloomOn);
    setupPost();
  });
  bb.classList.toggle('on', bloomOn);
}
{
  const row = section('Avatars');
  const motionButtons: HTMLButtonElement[] = [];
  for (const m of ['cycle', 'idle', 'walk', 'run'] as Motion[]) {
    const b = button(row, m, () => {
      motion = m;
      for (const x of motionButtons) x.classList.toggle('on', x === b);
    });
    if (m === motion) b.classList.add('on');
    motionButtons.push(b);
  }
  button(row, 'parade', (b) => {
    parade = !parade;
    b.classList.toggle('on', parade);
  }, 'walk around the tree, leaving footprints (P)');
  const row2 = section('Emotes');
  for (const e of EMOTE_IDS) button(row2, e, () => emoteAll(e));
  const row3 = section('Avatar state');
  button(row3, 'celebrate', (b) => {
    celebrating = !celebrating;
    b.classList.toggle('on', celebrating);
    for (const a of avatars) a.h.setCelebrating(celebrating);
  });
  button(row3, 'team colours', (b) => {
    teams = !teams;
    b.classList.toggle('on', teams);
    for (const a of avatars) a.h.setTeamColor(teams ? TEAM_COLORS[a.i % 2] : null);
  });
  button(row3, 'swap presets', () => {
    for (const a of avatars) {
      a.preset = (a.preset + 1) % AVATARS.length;
      a.h.setPreset(AVATARS[a.preset]);
    }
  });
}
{
  const row = section('Tree');
  button(row, 'random fill', () => {
    fillTimer = -1;
    randomFill();
  });
  button(row, 'fill one by one', () => {
    clearTree();
    fillNext = 0;
    fillTimer = 0;
  });
  button(row, 'clear', clearTree);
  button(row, 'highlight', () => setHighlight(highlight === null ? 0 : highlight >= 11 ? null : highlight + 1), 'cycle slot highlight (H)');
  button(row, 'celebrate', () => tree.celebrate(), '(T)');
  const label = document.createElement('label');
  label.textContent = 'festive';
  const slider = document.createElement('input');
  slider.type = 'range';
  slider.min = '0';
  slider.max = '1';
  slider.step = '0.01';
  slider.value = String(festive);
  slider.oninput = () => {
    festive = Number(slider.value);
    tree.setFestiveLevel(festive);
  };
  label.appendChild(slider);
  row.appendChild(label);
}
{
  const row = section('Gifts');
  button(row, 'drop in', () => resetGifts(true));
  button(row, 'claim one', claimOne);
  button(row, 'pulse', () => {
    if (unclaimed.length) gifts.pulse(unclaimed[Math.floor(Math.random() * unclaimed.length)]);
  });
  button(row, 'clear', () => {
    gifts.clear();
    unclaimed = [];
  });
}
{
  const row = section('Fireworks');
  button(row, 'show 12s', () => startShow(0), '(F)');
  button(row, 'small 7s', () => startShow(0, 7000, 0.6));
  button(row, 'late join −5s', () => startShow(5000), 'starts 5 s into a 12 s show (L)');
  button(row, 'starts in 2s', () => startShow(-2000));
  button(row, 'burst', () => {
    const c = ['#ff4d6d', '#38b6ff', '#ffd166', '#9b5cff'][Math.floor(Math.random() * 4)];
    fireworks.burst(tmpV.set((Math.random() - 0.5) * 16, 16 + Math.random() * 6, -24), c);
  });
  button(row, 'stop', () => fireworks.stop());
}
{
  const row = section('Effects');
  button(row, 'sparkle', () => {
    for (const a of avatars) effects.sparkle(a.h.headAnchor.getWorldPosition(tmpV), a.i % 2 ? '#9fe6ff' : '#ffd36b', 24);
  });
  button(row, 'confetti', () => effects.confetti(tmpV.set(0, 0, ROW_Z), 9, 4500), '(C)');
  button(row, 'snow puffs', () => {
    for (const a of avatars) effects.snowPuff(tmpV.copy(a.h.object.position).setY(0.15));
  });
  button(row, 'footprints', () => {
    // a short trail across the front of the row
    for (let k = 0; k < 16; k++) effects.footprint(-6 + k * 0.42, ROW_Z + 2.2 + (k % 2 ? 0.12 : -0.12), Math.PI / 2, k % 2 ? 'R' : 'L');
  });
}
{
  const row = section('View');
  const views: [string, THREE.Vector3Tuple, THREE.Vector3Tuple][] = [
    ['overview', [0, 3.8, 17], [0, 4.2, -4]],
    ['avatars', [0, 1.5, 8.2], [0, 0.95, ROW_Z]],
    ['faces', [1.2, 1.35, 5.1], [1.2, 1.15, ROW_Z]],
    ['tree', [0, 5.2, 5], [0, 4.6, -8]],
    ['gifts', [10.5, 3.2, 3], [10.4, 0.6, -4.5]],
    ['sky', [0, 3, 18], [0, 13, -24]],
  ];
  for (const [name, p, t] of views) {
    button(row, name, () => {
      camera.position.set(...p);
      controls.target.set(...t);
    });
  }
  button(row, 'pause', (b) => {
    paused = !paused;
    b.classList.toggle('on', paused);
  }, '(Space)');
}

// ornament icon strip
const iconEls = new Map<OrnamentId, HTMLImageElement>();
renderOrnamentIcons(renderer, 128)
  .then((icons) => {
    iconBar.textContent = '';
    for (const id of ORNAMENT_IDS) {
      const img = new Image();
      img.src = icons[id];
      img.title = `${id} — click, then click a tree slot`;
      img.alt = id;
      img.onclick = () => {
        selectedOrnament = selectedOrnament === id ? null : id;
        for (const [k, el] of iconEls) el.classList.toggle('on', k === selectedOrnament);
        if (selectedOrnament && highlight !== null) tree.setSlot(highlight, selectedOrnament, true);
      };
      iconEls.set(id, img);
      iconBar.appendChild(img);
    }
  })
  .catch((err) => {
    iconBar.textContent = `icon render failed: ${String(err)}`;
  });

// click a tree slot → highlight + hang the selected (or a random) ornament
const raycaster = new THREE.Raycaster();
const ndc = new THREE.Vector2();
let downX = 0;
let downY = 0;
renderer.domElement.addEventListener('pointerdown', (e) => {
  downX = e.clientX;
  downY = e.clientY;
});
renderer.domElement.addEventListener('pointerup', (e) => {
  if (Math.hypot(e.clientX - downX, e.clientY - downY) > 6) return;
  const r = renderer.domElement.getBoundingClientRect();
  ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  raycaster.setFromCamera(ndc, camera);
  const slot = tree.pickSlot(raycaster);
  if (slot === null) return;
  tree.setSlot(slot, selectedOrnament ?? randomOrnament(), true);
  setHighlight(slot);
});

window.addEventListener('keydown', (e) => {
  if (e.target instanceof HTMLInputElement) return;
  switch (e.key.toLowerCase()) {
    case 'b':
      bloomOn = !bloomOn;
      setupPost();
      break;
    case ' ':
      paused = !paused;
      e.preventDefault();
      break;
    case 'f':
      startShow(0);
      break;
    case 'l':
      startShow(5000);
      break;
    case 'c':
      effects.confetti(tmpV.set(0, 0, ROW_Z), 9, 4500);
      break;
    case 'p':
      parade = !parade;
      break;
    case 'e':
      emoteAll(EMOTE_IDS[emoteIdx++ % EMOTE_IDS.length]);
      break;
    case 't':
      tree.celebrate();
      break;
    case 'h':
      setHighlight(highlight === null ? 0 : highlight >= 11 ? null : highlight + 1);
      break;
  }
});

// initial state
randomFill();
tree.setFestiveLevel(festive);
resetGifts(true);

// ── per-frame ──
function targetSpeed(a: LabAvatar): number {
  if (motion !== 'cycle') return SPEED[motion];
  // idle → walk → run → idle + emote, staggered per avatar
  const t = (elapsed + a.i * 0.75) % 12;
  const stage = Math.floor(t / 3);
  if (stage !== a.stage) {
    if (stage === 3 && a.stage === 2) a.h.playEmote(EMOTE_IDS[(Math.floor(elapsed / 12) + a.i) % EMOTE_IDS.length]);
    a.stage = stage;
  }
  return stage === 1 ? SPEED.walk : stage === 2 ? SPEED.run : 0;
}

function updateActors(dt: number): void {
  if (parade) {
    const s = 2.6 + 3.6 * (0.5 - 0.5 * Math.cos(elapsed * 0.5));
    paradeTheta += (s / PARADE_R) * dt;
    for (const a of avatars) {
      const th = paradeTheta + (a.i / avatars.length) * Math.PI * 2;
      a.speed = s;
      a.h.object.position.set(TREE_POS.x + Math.sin(th) * PARADE_R, 0, TREE_POS.z + Math.cos(th) * PARADE_R);
      a.h.object.rotation.y = Math.atan2(Math.cos(th), -Math.sin(th));
      a.h.setMotion(a.speed);
      a.h.update?.(dt, elapsed);
    }
  } else {
    for (const a of avatars) {
      const target = targetSpeed(a);
      a.speed += (target - a.speed) * (1 - Math.exp(-dt * 4));
      a.h.object.position.set((a.i - (avatars.length - 1) / 2) * 1.8, 0, ROW_Z);
      a.h.object.rotation.y = 0;
      a.h.setMotion(a.speed);
      a.h.update?.(dt, elapsed);
    }
  }
  if (fillTimer >= 0) {
    fillTimer += dt;
    if (fillTimer > 0.35) {
      fillTimer = 0;
      tree.setSlot(fillNext, randomOrnament(), true);
      tree.setFestiveLevel(Math.max(festive, (fillNext + 1) / 12));
      fillNext++;
      if (fillNext >= 12) fillTimer = -1;
    }
  }
  tree.update?.(dt, elapsed);
  gifts.update?.(dt, elapsed);
  fireworks.update?.(dt, elapsed);
  effects.update?.(dt, elapsed);
}

function renderables(root: THREE.Object3D): number {
  let n = 0;
  root.traverseVisible((o) => {
    if ((o as THREE.Mesh).isMesh || (o as THREE.Points).isPoints || (o as THREE.Sprite).isSprite) n++;
  });
  return n;
}

const timer = new THREE.Timer();
timer.connect(document);
let frames = 0;
let fpsTime = 0;
let fps = 0;
let counts = '';
let calls = 0;
let tris = 0;

renderer.setAnimationLoop((time) => {
  timer.update(time);
  const dt = Math.min(timer.getDelta(), 1 / 20);
  if (!paused) {
    elapsed += dt;
    updateActors(dt);
  }
  controls.update();

  // fireworks flash → hemisphere tint + bloom boost (mirrors World.ts)
  flash *= Math.exp(-dt * 5.5);
  hemi.color.copy(HEMI_BASE).lerp(flashColor, Math.min(0.55, flash * 0.35));
  hemi.intensity = 0.95 + flash * 0.9;
  if (bloom) bloom.intensity = 1.15 + flash * 0.45;

  renderer.info.reset();
  if (composer) composer.render(dt);
  else renderer.render(scene, camera);
  calls = renderer.info.render.calls;
  tris = renderer.info.render.triangles;

  frames++;
  fpsTime += dt;
  if (fpsTime >= 0.5) {
    fps = frames / fpsTime;
    frames = 0;
    fpsTime = 0;
    let av = 0;
    for (const a of avatars) av += renderables(a.h.object);
    counts =
      `renderables: avatars ${av} (${(av / avatars.length).toFixed(1)}/avatar) · tree ${renderables(tree.object)}` +
      ` · gifts ${renderables(gifts.object)} · fireworks ${renderables(fireworks.object)} · fx ${renderables(effects.object)}`;
    hud.textContent =
      `actors lab · ${tier}${bloomOn ? ' · bloom' : ''}${paused ? ' · PAUSED' : ''}\n` +
      `fps ${fps.toFixed(0)} · draw calls ${calls} (incl. shadow + post) · tris ${(tris / 1000).toFixed(0)}k\n` +
      `${counts}\n` +
      `build ${buildMs.toFixed(0)} ms · fireworks: launches ${launches} booms ${booms} (last ${lastBoom.toFixed(1)} m) · prints ${prints}\n` +
      `keys: B bloom · Space pause · F show · L late join · C confetti · P parade · E emote · T celebrate · H highlight`;
  }
});
