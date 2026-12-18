/**
 * Snow terrain for both maps. The play areas are perfectly flat (y = 0);
 * beyond them the snow rolls into drifts and rises toward the forest/hills so
 * the far terrain dissolves into the fog colour at the horizon.
 *
 * Village: trodden paths are baked into a top-down canvas splat; frozen pond
 * with glossy cracked ice and a snowy rim. Arena: packed-snow festival field
 * with team tints, crisp painted markings and snow beyond.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { ArenaMapDef, PathDef, VillageMapDef } from '@snowtogether/shared';
import { type ArtHandle, type QualitySettings, MOON_DIRECTION, PALETTE } from '../common';
import { applyEnvBoost, getSharedUberMaterial, getSnowNormalTexture } from './materials';
import {
  GeoBuilder,
  TAU,
  canvasTexture,
  disposeOwned,
  fbm2,
  makeCanvas,
  noise2,
  rngFrom,
  smoothstep,
  type Rng,
} from './util';

// ── height functions ────────────────────────────────────────────────────────

function driftHeight(x: number, z: number, d: number): number {
  if (d <= 0) return 0;
  const t = smoothstep(0, 12, d);
  const drift = (fbm2(x * 0.045 + 3.7, z * 0.045 - 1.3, 3, 17) - 0.45) * 2.4 + (noise2(x * 0.14, z * 0.14, 23) - 0.5) * 0.55;
  const rise = 16 * smoothstep(8, 130, d);
  return t * (0.35 + Math.max(drift, -0.25)) + rise;
}

/** Village terrain height (flat inside r = 30). */
export function villageGroundHeight(x: number, z: number): number {
  return driftHeight(x, z, Math.hypot(x, z) - 30);
}

/** Arena terrain height (flat over the plaza: play rect + margins + stage). */
export function arenaGroundHeight(x: number, z: number): number {
  const ex = Math.abs(x) - 28;
  const ez = z < 0 ? -z - 29 : z - 24;
  const d = Math.hypot(Math.max(ex, 0), Math.max(ez, 0)) + Math.min(Math.max(ex, ez), 0);
  return driftHeight(x, z, d);
}

// ── terrain mesh ────────────────────────────────────────────────────────────

interface SplatFrame {
  /** half extent of the splat in metres (covers [-E, E]²) */
  E: number;
  cx: number;
  cz: number;
}

function terrainGeometry(
  heightAt: (x: number, z: number) => number,
  innerR: number,
  q: QualitySettings,
  frame: SplatFrame,
): THREE.BufferGeometry {
  const segs = Math.max(64, Math.round((128 * q.detail) / 8) * 8);
  const radii: number[] = [0];
  for (let r = 4; r < innerR; r += 4) radii.push(r);
  radii.push(innerR);
  for (let r = innerR + 1.5; r < 62; r += 1.5) radii.push(r);
  for (let r = 62; r < 110; r += 4) radii.push(r);
  for (let r = 110; r <= 200; r += 18) radii.push(r);

  const pos: number[] = [];
  const uv: number[] = [];
  const uv1: number[] = [];
  const col: number[] = [];
  const idx: number[] = [];
  const white = new THREE.Color(1, 1, 1);
  const shadow = new THREE.Color(PALETTE.snowShadow);
  const c = new THREE.Color();
  const push = (x: number, z: number) => {
    const y = heightAt(x, z);
    pos.push(x, y, z);
    uv.push(x / 2.5, z / 2.5);
    uv1.push((x - frame.cx + frame.E) / (2 * frame.E), 1 - (z - frame.cz + frame.E) / (2 * frame.E));
    const n = fbm2(x * 0.07, z * 0.07, 2, 5);
    const hollow = y > 0.001 ? 1 - smoothstep(-0.2, 1.4, y - 16 * smoothstep(8, 130, Math.hypot(x, z) - innerR)) : 0;
    c.copy(white).multiplyScalar(0.95 + n * 0.08).lerp(shadow, hollow * 0.3);
    col.push(c.r, c.g, c.b);
  };
  push(0, 0);
  for (let i = 1; i < radii.length; i++) {
    const r = radii[i];
    for (let k = 0; k < segs; k++) {
      const a = (k / segs) * TAU;
      push(Math.cos(a) * r, Math.sin(a) * r);
    }
  }
  // centre fan
  for (let k = 0; k < segs; k++) idx.push(0, 1 + ((k + 1) % segs), 1 + k);
  for (let i = 1; i < radii.length - 1; i++) {
    const a0 = 1 + (i - 1) * segs;
    const a1 = 1 + i * segs;
    for (let k = 0; k < segs; k++) {
      const k1 = (k + 1) % segs;
      idx.push(a0 + k, a0 + k1, a1 + k, a0 + k1, a1 + k1, a1 + k);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setAttribute('uv1', new THREE.Float32BufferAttribute(uv1, 2));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/** Low snowy lip around the pond (same attribute layout as the terrain). */
function pondRimGeometry(px: number, pz: number, pr: number, frame: SplatFrame, segs: number): THREE.BufferGeometry {
  const ts = [0, 0.18, 0.4, 0.65, 1];
  const r0 = pr - 0.28;
  const r1 = pr + 0.95;
  const pos: number[] = [];
  const uv: number[] = [];
  const uv1: number[] = [];
  const col: number[] = [];
  const idx: number[] = [];
  for (let j = 0; j < ts.length; j++) {
    const t = ts[j];
    for (let k = 0; k < segs; k++) {
      const a = (k / segs) * TAU;
      const wob = (noise2(Math.cos(a) * 2.2 + 5, Math.sin(a) * 2.2, 41) - 0.5) * 0.35;
      const r = r0 + (r1 - r0) * t + wob * (1 - Math.abs(t - 0.4));
      const x = px + Math.cos(a) * r;
      const z = pz + Math.sin(a) * r;
      const bump = 0.12 * Math.sin(Math.PI * Math.pow(t, 0.75)) * (0.6 + 0.8 * noise2(Math.cos(a) * 3 + 1, Math.sin(a) * 3, 43));
      pos.push(x, j === 0 || j === ts.length - 1 ? 0 : bump, z);
      uv.push(x / 2.5, z / 2.5);
      uv1.push((x - frame.cx + frame.E) / (2 * frame.E), 1 - (z - frame.cz + frame.E) / (2 * frame.E));
      const b = 1.0 + 0.02 * Math.sin(a * 7);
      col.push(b, b, b);
    }
  }
  for (let j = 0; j < ts.length - 1; j++) {
    for (let k = 0; k < segs; k++) {
      const k1 = (k + 1) % segs;
      const a = j * segs + k;
      const b = j * segs + k1;
      const c = (j + 1) * segs + k;
      const d = (j + 1) * segs + k1;
      idx.push(a, b, c, b, d, c);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setAttribute('uv1', new THREE.Float32BufferAttribute(uv1, 2));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

// ── snow material (+ optional glitter) ──────────────────────────────────────

const GLITTER_PARS = /* glsl */ `
uniform vec3 uGlitterDir;
uniform float uGlitter;
varying vec3 vStWorld;
vec3 st_ghash(vec3 p3) {
  p3 = fract(p3 * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yxz + 33.33);
  return fract((p3.xxy + p3.yxx) * p3.zyx);
}
`;

const GLITTER_CODE = /* glsl */ `
{
  vec3 stP = vStWorld * 24.0;
  vec3 stCell = floor(stP);
  vec3 stR = st_ghash(stCell);
  vec3 stF = fract(stP) - 0.5 - (stR - 0.5) * 0.5;
  float stSpot = 1.0 - smoothstep(0.04, 0.2, length(stF));
  vec3 stN = normalize(stR.zxy * 2.0 - 1.0 + vec3(0.0, 1.3, 0.0));
  vec3 stV = normalize(cameraPosition - vStWorld);
  float stG = pow(max(dot(stN, normalize(uGlitterDir + stV)), 0.0), 220.0);
  float stFade = 1.0 - smoothstep(6.0, 24.0, length(cameraPosition - vStWorld));
  outgoingLight += vec3(0.85, 0.92, 1.0) * stG * stSpot * step(0.86, stR.x) * stFade * uGlitter;
}
`;

function createSnowMaterial(q: QualitySettings, splat: THREE.Texture | null, normalScale = 0.6, roughness = 0.9): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness,
    metalness: 0,
    vertexColors: true,
    normalMap: getSnowNormalTexture(),
    normalScale: new THREE.Vector2(normalScale, normalScale),
  });
  if (splat) {
    splat.channel = 1;
    mat.map = splat;
  }
  if (q.fancyShaders) {
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uGlitterDir = { value: MOON_DIRECTION.clone() };
      shader.uniforms.uGlitter = { value: 2.4 };
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vStWorld;')
        .replace('#include <fog_vertex>', '#include <fog_vertex>\nvStWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;');
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', `#include <common>\n${GLITTER_PARS}`)
        .replace('#include <opaque_fragment>', `${GLITTER_CODE}\n#include <opaque_fragment>`);
    };
    mat.customProgramCacheKey = () => 'st-snow-glitter';
  }
  return mat;
}

// ── village splat (paths baked into a canvas) ───────────────────────────────

function pathShape(
  ctx: CanvasRenderingContext2D,
  p: PathDef,
  px: (x: number) => number,
  pz: (z: number) => number,
  s: number,
  extra: number,
): void {
  ctx.beginPath();
  if (p.kind === 'ring') {
    ctx.lineWidth = (p.r1 - p.r0 + extra) * s;
    ctx.arc(px(p.x), pz(p.z), ((p.r0 + p.r1) / 2) * s, 0, TAU);
    ctx.stroke();
  } else if (p.kind === 'line') {
    ctx.lineWidth = (p.width + extra) * s;
    ctx.lineCap = 'round';
    ctx.moveTo(px(p.from.x), pz(p.from.z));
    ctx.lineTo(px(p.to.x), pz(p.to.z));
    ctx.stroke();
  } else {
    ctx.arc(px(p.x), pz(p.z), (p.r + extra / 2) * s, 0, TAU);
    ctx.fill();
  }
}

function softBlobs(ctx: CanvasRenderingContext2D, rnd: Rng, S: number, n: number, colors: string[], rMin: number, rMax: number): void {
  for (let i = 0; i < n; i++) {
    const x = rnd() * S;
    const y = rnd() * S;
    const r = (rMin + (rMax - rMin) * rnd()) * S;
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    const c = colors[i % colors.length];
    g.addColorStop(0, c);
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
  }
}

function paintVillageSplat(map: VillageMapDef, S: number, E: number): HTMLCanvasElement {
  const { canvas, ctx } = makeCanvas(S, S);
  const s = S / (2 * E);
  const px = (x: number) => (x + E) * s;
  const pz = (z: number) => (z + E) * s;
  const rnd = rngFrom(31337);

  ctx.fillStyle = PALETTE.snow;
  ctx.fillRect(0, 0, S, S);
  // large soft variation and wind streaks
  softBlobs(ctx, rnd, S, 46, ['rgba(214,225,250,0.16)', 'rgba(255,255,255,0.22)', 'rgba(200,214,246,0.1)'], 0.04, 0.14);
  ctx.save();
  for (let i = 0; i < 70; i++) {
    ctx.setTransform(1, 0, 0, 1, rnd() * S, rnd() * S);
    ctx.rotate(0.35 + rnd() * 0.25);
    ctx.fillStyle = rnd() > 0.5 ? 'rgba(255,255,255,0.09)' : 'rgba(205,218,246,0.08)';
    ctx.beginPath();
    ctx.ellipse(0, 0, (0.02 + rnd() * 0.05) * S, (0.002 + rnd() * 0.004) * S, 0, 0, TAU);
    ctx.fill();
  }
  ctx.restore();

  // pushed-snow berms along the path edges
  ctx.strokeStyle = 'rgba(255,255,255,0.5)';
  ctx.fillStyle = 'rgba(255,255,255,0.5)';
  for (const p of map.paths) pathShape(ctx, p, px, pz, s, 1.1);

  // trodden paths with feathered edges
  const layers: [number, number][] = [
    [0.9, 0.1],
    [0.55, 0.14],
    [0.28, 0.2],
    [0.08, 0.32],
    [-0.1, 0.45],
  ];
  for (const [extra, alpha] of layers) {
    ctx.strokeStyle = `rgba(184,197,228,${alpha})`;
    ctx.fillStyle = `rgba(184,197,228,${alpha})`;
    for (const p of map.paths) pathShape(ctx, p, px, pz, s, extra);
  }

  // footprints / compacted speckles restricted to the paths
  const mask = makeCanvas(S, S);
  mask.ctx.strokeStyle = '#fff';
  mask.ctx.fillStyle = '#fff';
  for (const p of map.paths) pathShape(mask.ctx, p, px, pz, s, -0.2);
  const speck = makeCanvas(S, S);
  const footW = 0.09 * s;
  const footL = 0.16 * s;
  for (let i = 0; i < Math.round(S * S * 0.006); i++) {
    const x = rnd() * S;
    const y = rnd() * S;
    speck.ctx.fillStyle = rnd() > 0.35 ? 'rgba(140,156,200,0.22)' : 'rgba(255,255,255,0.35)';
    speck.ctx.beginPath();
    speck.ctx.ellipse(x, y, footW * (0.6 + rnd()), footL * (0.6 + rnd()), rnd() * Math.PI, 0, TAU);
    speck.ctx.fill();
  }
  speck.ctx.globalCompositeOperation = 'destination-in';
  speck.ctx.drawImage(mask.canvas, 0, 0);
  ctx.drawImage(speck.canvas, 0, 0);

  // melted, sooty ring around the bonfire
  const bx = px(map.bonfire.x);
  const bz = pz(map.bonfire.z);
  const soot = ctx.createRadialGradient(bx, bz, map.bonfire.r * 0.6 * s, bx, bz, (map.bonfire.r + 1.4) * s);
  soot.addColorStop(0, 'rgba(70,62,72,0.55)');
  soot.addColorStop(0.5, 'rgba(120,118,140,0.3)');
  soot.addColorStop(1, 'rgba(160,170,200,0)');
  ctx.fillStyle = soot;
  ctx.beginPath();
  ctx.arc(bx, bz, (map.bonfire.r + 1.4) * s, 0, TAU);
  ctx.fill();

  // slightly bluer snow under the pond ice (in case of gaps at grazing angles)
  ctx.fillStyle = 'rgba(150,190,235,0.5)';
  ctx.beginPath();
  ctx.arc(px(map.pond.x), pz(map.pond.z), map.pond.r * s, 0, TAU);
  ctx.fill();

  // keep the border texels pure snow so clamp-to-edge matches the far terrain
  ctx.strokeStyle = PALETTE.snow;
  ctx.lineWidth = 4;
  ctx.strokeRect(0, 0, S, S);
  return canvas;
}

function paintIce(S: number, seed: number): HTMLCanvasElement {
  const { canvas, ctx } = makeCanvas(S, S);
  const c = S / 2;
  const rnd = rngFrom(seed);
  const g = ctx.createRadialGradient(c, c, 0, c, c, c);
  // deep clear ice reads dark (it mostly reflects the night sky); frosty toward the rim
  g.addColorStop(0, '#132a47');
  g.addColorStop(0.5, '#1f4170');
  g.addColorStop(0.82, '#5682b2');
  g.addColorStop(0.95, '#c3dbf0');
  g.addColorStop(1, '#eef6ff');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, S, S);
  softBlobs(ctx, rnd, S, 26, ['rgba(255,255,255,0.08)', 'rgba(20,50,100,0.12)', 'rgba(180,220,255,0.1)'], 0.05, 0.22);
  const k = S / 512;
  // cracks (random walks with branches)
  const crack = (x: number, y: number, a: number, len: number, w: number, depth: number) => {
    ctx.lineWidth = w * k;
    ctx.strokeStyle = `rgba(225,240,255,${0.28 + 0.3 * rnd()})`;
    ctx.beginPath();
    ctx.moveTo(x, y);
    for (let i = 0; i < len; i++) {
      a += (rnd() - 0.5) * 0.9;
      const step = (6 + rnd() * 14) * k;
      x += Math.cos(a) * step;
      y += Math.sin(a) * step;
      ctx.lineTo(x, y);
      if (depth < 2 && rnd() < 0.16) {
        ctx.stroke();
        crack(x, y, a + (rnd() > 0.5 ? 1 : -1) * (0.6 + rnd() * 0.6), Math.floor(len * 0.5), w * 0.6, depth + 1);
        ctx.lineWidth = w * k;
        ctx.beginPath();
        ctx.moveTo(x, y);
      }
    }
    ctx.stroke();
  };
  for (let i = 0; i < 9; i++) {
    const a = rnd() * TAU;
    const r = rnd() * c * 0.7;
    crack(c + Math.cos(a) * r, c + Math.sin(a) * r, rnd() * TAU, 10 + Math.floor(rnd() * 14), 1.2 + rnd() * 1.4, 0);
  }
  // trapped bubbles
  for (let i = 0; i < 90; i++) {
    const a = rnd() * TAU;
    const r = Math.sqrt(rnd()) * c * 0.85;
    ctx.strokeStyle = `rgba(230,245,255,${0.18 + rnd() * 0.25})`;
    ctx.lineWidth = 1 * k;
    ctx.beginPath();
    ctx.arc(c + Math.cos(a) * r, c + Math.sin(a) * r, (1 + rnd() * 3.5) * k, 0, TAU);
    ctx.stroke();
  }
  // wind-blown snow dust patches on the ice
  for (let i = 0; i < 12; i++) {
    const a = rnd() * TAU;
    const r = (0.45 + rnd() * 0.45) * c;
    ctx.save();
    ctx.translate(c + Math.cos(a) * r, c + Math.sin(a) * r);
    ctx.rotate(a + Math.PI / 2 + (rnd() - 0.5));
    const gg = ctx.createRadialGradient(0, 0, 0, 0, 0, 40 * k);
    gg.addColorStop(0, 'rgba(240,247,255,0.45)');
    gg.addColorStop(1, 'rgba(240,247,255,0)');
    ctx.fillStyle = gg;
    ctx.scale(1.8, 0.5);
    ctx.beginPath();
    ctx.arc(0, 0, 40 * k, 0, TAU);
    ctx.fill();
    ctx.restore();
  }
  return canvas;
}

function pondIceMesh(map: VillageMapDef, q: QualitySettings): THREE.Mesh {
  const segs = 56;
  const pos: number[] = [0, 0, 0];
  const uv: number[] = [0.5, 0.5];
  const idx: number[] = [];
  const R = map.pond.r + 0.06;
  for (let k = 0; k < segs; k++) {
    const a = (k / segs) * TAU;
    const r = R + (noise2(Math.cos(a) * 2.2 + 5, Math.sin(a) * 2.2, 41) - 0.5) * 0.2;
    pos.push(Math.cos(a) * r, 0, Math.sin(a) * r);
    uv.push(0.5 + (Math.cos(a) * r) / (2 * R), 0.5 - (Math.sin(a) * r) / (2 * R));
  }
  for (let k = 0; k < segs; k++) idx.push(0, 1 + ((k + 1) % segs), 1 + k);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  const tex = canvasTexture(paintIce(q.tier === 'low' ? 256 : 512, 77), true, 8);
  const common = {
    map: tex,
    roughness: 0.07,
    metalness: 0,
    envMapIntensity: 1.35,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  };
  const mat = applyEnvBoost(
    q.tier === 'low'
      ? new THREE.MeshStandardMaterial(common)
      : new THREE.MeshPhysicalMaterial({ ...common, clearcoat: 1, clearcoatRoughness: 0.05, ior: 1.31 }),
    2.4,
  );
  const mesh = new THREE.Mesh(g, mat);
  mesh.position.set(map.pond.x, 0.012, map.pond.z);
  mesh.receiveShadow = q.shadows;
  mesh.name = 'pond-ice';
  return mesh;
}

/** Village snow ground: drifts, baked paths, frozen pond. */
export function createVillageGround(map: VillageMapDef, q: QualitySettings): ArtHandle<THREE.Group> {
  const group = new THREE.Group();
  group.name = 'village-ground';
  const frame: SplatFrame = { E: 34, cx: 0, cz: 0 };
  const splat = canvasTexture(paintVillageSplat(map, q.tier === 'low' ? 512 : 1024, frame.E), true, 8);
  splat.wrapS = splat.wrapT = THREE.ClampToEdgeWrapping;

  const terrain = terrainGeometry(villageGroundHeight, 30, q, frame);
  const rim = pondRimGeometry(map.pond.x, map.pond.z, map.pond.r, frame, 72);
  const merged = mergeGeometries([terrain, rim], false) ?? terrain;
  if (merged !== terrain) {
    terrain.dispose();
    rim.dispose();
  }
  merged.computeBoundingSphere();
  const ground = new THREE.Mesh(merged, createSnowMaterial(q, splat));
  ground.receiveShadow = true;
  ground.name = 'snow-ground';
  group.add(ground);
  group.add(pondIceMesh(map, q));

  return {
    object: group,
    dispose() {
      disposeOwned(group);
    },
  };
}

// ── arena ground ────────────────────────────────────────────────────────────

export interface ArenaGroundHandle extends ArtHandle<THREE.Group> {
  /** Repaint the faint team tints (west = a, east = b; null = neutral). */
  setTeamColors(a: string, b: string | null): void;
}

function paintArenaField(
  ctx: CanvasRenderingContext2D,
  W: number,
  H: number,
  map: ArenaMapDef,
  fw: number,
  fd: number,
  colorA: string,
  colorB: string | null,
): void {
  const rnd = rngFrom(4711);
  const sx = W / fw;
  const sz = H / fd;
  const px = (x: number) => (x + fw / 2) * sx;
  const pz = (z: number) => (z + fd / 2) * sz;
  ctx.globalCompositeOperation = 'source-over';
  ctx.fillStyle = '#dce5f6';
  ctx.fillRect(0, 0, W, H);
  softBlobs(ctx, rnd, W, 40, ['rgba(255,255,255,0.25)', 'rgba(196,214,245,0.22)', 'rgba(214,232,255,0.3)'], 0.03, 0.12);
  // icy glazed patches
  softBlobs(ctx, rnd, W, 18, ['rgba(176,206,244,0.3)', 'rgba(205,228,255,0.35)'], 0.02, 0.07);
  // skate scratches
  for (let i = 0; i < 160; i++) {
    ctx.strokeStyle = rnd() > 0.5 ? 'rgba(255,255,255,0.18)' : 'rgba(150,172,214,0.12)';
    ctx.lineWidth = 0.6 + rnd() * 1.2;
    ctx.beginPath();
    const x = rnd() * W;
    const y = rnd() * H;
    const r = (0.04 + rnd() * 0.25) * W;
    const a = rnd() * TAU;
    ctx.arc(x, y, r, a, a + 0.2 + rnd() * 0.6);
    ctx.stroke();
  }
  // team tints
  const tint = (color: string, west: boolean) => {
    const g = ctx.createLinearGradient(px(0), 0, px(west ? -fw / 2 : fw / 2), 0);
    const c = new THREE.Color(color).convertLinearToSRGB();
    const s = `${Math.round(c.r * 255)},${Math.round(c.g * 255)},${Math.round(c.b * 255)}`;
    g.addColorStop(0, `rgba(${s},0)`);
    g.addColorStop(0.35, `rgba(${s},0.06)`);
    g.addColorStop(1, `rgba(${s},0.2)`);
    ctx.fillStyle = g;
    if (west) ctx.fillRect(0, 0, px(0), H);
    else ctx.fillRect(px(0), 0, W - px(0), H);
    const spawns = west ? map.spawnsA : map.spawnsB;
    let cx = 0;
    let cz = 0;
    for (const sp of spawns) {
      cx += sp.x / spawns.length;
      cz += sp.z / spawns.length;
    }
    const rg = ctx.createRadialGradient(px(cx), pz(cz), 0, px(cx), pz(cz), 6 * sx);
    rg.addColorStop(0, `rgba(${s},0.22)`);
    rg.addColorStop(1, `rgba(${s},0)`);
    ctx.fillStyle = rg;
    ctx.fillRect(px(cx) - 6 * sx, pz(cz) - 6 * sz, 12 * sx, 12 * sz);
  };
  tint(colorA, true);
  if (colorB) tint(colorB, false);
  // bright ice ring around the centerpiece
  const cg = ctx.createRadialGradient(px(map.centerpiece.x), pz(map.centerpiece.z), map.centerpiece.r * sx, px(map.centerpiece.x), pz(map.centerpiece.z), (map.centerpiece.r + 2.4) * sx);
  cg.addColorStop(0, 'rgba(200,236,255,0.55)');
  cg.addColorStop(1, 'rgba(200,236,255,0)');
  ctx.fillStyle = cg;
  ctx.fillRect(0, 0, W, H);
  // edge vignette (packed snow meets the banks)
  const v = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.42, W / 2, H / 2, Math.max(W, H) * 0.62);
  v.addColorStop(0, 'rgba(120,140,190,0)');
  v.addColorStop(1, 'rgba(120,140,190,0.28)');
  ctx.fillStyle = v;
  ctx.fillRect(0, 0, W, H);
}

function arenaMarkings(map: ArenaMapDef): THREE.BufferGeometry | null {
  if (map.play.kind !== 'rect') return null;
  const { minX, maxX, minZ, maxZ } = map.play;
  const b = new GeoBuilder();
  const paint = { color: '#f2f5ff', rough: 0.55 };
  const gold = { color: PALETTE.gold, rough: 0.4, emit: 0.12 };
  const y = 0.022;
  const w = 0.14;
  const strip = (x0: number, z0: number, x1: number, z1: number, width: number, s: typeof paint) => {
    const len = Math.hypot(x1 - x0, z1 - z0);
    const g = new THREE.PlaneGeometry(len, width);
    g.rotateX(-Math.PI / 2);
    g.rotateY(-Math.atan2(z1 - z0, x1 - x0));
    g.translate((x0 + x1) / 2, y, (z0 + z1) / 2);
    b.add(g, s);
  };
  const inset = 0.12;
  strip(minX + inset, minZ + inset, maxX - inset, minZ + inset, w, paint);
  strip(minX + inset, maxZ - inset, maxX - inset, maxZ - inset, w, paint);
  strip(minX + inset, minZ + inset, minX + inset, maxZ - inset, w, paint);
  strip(maxX - inset, minZ + inset, maxX - inset, maxZ - inset, w, paint);
  const cr = map.centerpiece.r + 2.0;
  strip(0, minZ + inset, 0, map.centerpiece.z - cr, 0.12, paint);
  strip(0, map.centerpiece.z + cr, 0, maxZ - inset, 0.12, paint);
  const ring = (r0: number, r1: number, s: typeof paint, cx: number, cz: number, start = 0, len = TAU, segs = 72) => {
    const g = new THREE.RingGeometry(r0, r1, segs, 1, start, len);
    g.rotateX(-Math.PI / 2);
    g.translate(cx, y + 0.002, cz);
    b.add(g, s);
  };
  ring(cr - 0.08, cr + 0.08, gold, map.centerpiece.x, map.centerpiece.z);
  ring(map.centerpiece.r + 0.3, map.centerpiece.r + 0.38, paint, map.centerpiece.x, map.centerpiece.z, 0, TAU, 56);
  // corner arcs (ring angles are measured in the XY plane before rotating flat: +Y maps to −Z)
  const corners: [number, number, number][] = [
    [minX + inset, minZ + inset, -Math.PI / 2],
    [maxX - inset, minZ + inset, Math.PI],
    [maxX - inset, maxZ - inset, Math.PI / 2],
    [minX + inset, maxZ - inset, 0],
  ];
  for (const [cx, cz, start] of corners) ring(1.45, 1.57, paint, cx, cz, start, Math.PI / 2, 12);
  return b.build();
}

/** Arena: packed-snow festival field with markings and team tints, snow beyond. */
export function createArenaGround(map: ArenaMapDef, q: QualitySettings): ArenaGroundHandle {
  const group = new THREE.Group();
  group.name = 'arena-ground';
  const rect = map.play.kind === 'rect' ? map.play : { minX: -22, maxX: 22, minZ: -18, maxZ: 18 };
  const fw = rect.maxX - rect.minX + 2;
  const fd = rect.maxZ - rect.minZ + 2;
  const fcx = (rect.minX + rect.maxX) / 2;
  const fcz = (rect.minZ + rect.maxZ) / 2;

  // terrain (no splat; plain snow + vertex variation)
  const terrain = terrainGeometry(arenaGroundHeight, 20, q, { E: 1000, cx: 0, cz: 0 });
  const ground = new THREE.Mesh(terrain, createSnowMaterial(q, null));
  ground.receiveShadow = true;
  ground.name = 'snow-ground';
  group.add(ground);

  // packed-snow field
  const W = q.tier === 'low' ? 512 : 1024;
  const H = Math.round((W * fd) / fw);
  const { canvas, ctx } = makeCanvas(W, H);
  const fieldTex = canvasTexture(canvas, true, 8);
  fieldTex.channel = 1;
  const redraw = (a: string, b: string | null) => {
    paintArenaField(ctx, W, H, map, fw, fd, a, b);
    fieldTex.needsUpdate = true;
  };
  redraw(PALETTE.teamA, PALETTE.teamB);
  const fg = new THREE.PlaneGeometry(fw, fd, 8, 8);
  fg.rotateX(-Math.PI / 2);
  fg.translate(fcx, 0.01, fcz);
  {
    const p = fg.attributes.position as THREE.BufferAttribute;
    const uv0 = new Float32Array(p.count * 2);
    const uv1 = new Float32Array(p.count * 2);
    const col = new Float32Array(p.count * 3).fill(1);
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i);
      const z = p.getZ(i);
      uv0[i * 2] = x / 2.5;
      uv0[i * 2 + 1] = z / 2.5;
      uv1[i * 2] = (x - fcx + fw / 2) / fw;
      uv1[i * 2 + 1] = 1 - (z - fcz + fd / 2) / fd;
    }
    fg.setAttribute('uv', new THREE.BufferAttribute(uv0, 2));
    fg.setAttribute('uv1', new THREE.BufferAttribute(uv1, 2));
    fg.setAttribute('color', new THREE.BufferAttribute(col, 3));
  }
  const fieldMat = createSnowMaterial(q, fieldTex, 0.3, 0.55);
  fieldMat.polygonOffset = true;
  fieldMat.polygonOffsetFactor = -1;
  fieldMat.polygonOffsetUnits = -1;
  const field = new THREE.Mesh(fg, fieldMat);
  field.receiveShadow = true;
  field.name = 'arena-field';
  group.add(field);

  const marks = arenaMarkings(map);
  if (marks) {
    const m = new THREE.Mesh(marks, getSharedUberMaterial());
    m.receiveShadow = q.shadows;
    m.name = 'arena-markings';
    group.add(m);
  }

  return {
    object: group,
    setTeamColors(a: string, b: string | null) {
      redraw(a, b);
    },
    dispose() {
      disposeOwned(group);
    },
  };
}
