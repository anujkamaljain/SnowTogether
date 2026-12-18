/**
 * Gift kiosk: festive market stall, footprint 4.2 (X) × 2.4 (Z), front +Z.
 * Counter, posts, striped red/white awning with scalloped valance and snow,
 * string lights, swinging lanterns, painted "GIFT KIOSK" sign (highlight
 * pulse) and up to 12 wrapped presents stacked beside it.
 *
 * Draw calls: body + lanterns + bulbs + sign + gift boxes + gift ribbons + pool.
 */
import * as THREE from 'three';
import { type ArtHandle, type QualitySettings, PALETTE } from '../common';
import { createPoolMaterial, createUberMaterial } from './materials';
import { createBulbMaterial, createBulbPoints } from './particles';
import { GIFT_PAPERS, GIFT_RIBBONS, SNOW, SNOW_SHADE, addGift, addWreath, det, stringLightParts } from './props';
import {
  FONT_FAMILY,
  GeoBuilder,
  PoolBatch,
  type Surf,
  TAU,
  canvasTexture,
  disposeOwned,
  drawSnowflake,
  fitText,
  makeCanvas,
  moundGeometry,
  pick,
  pillowGeometry,
  plank,
  rngFrom,
  setEnvTime,
  stamp,
  tm,
  whenFontReady,
} from './util';

export interface KioskHandle extends ArtHandle<THREE.Group> {
  setGiftCount(n: number): void;
  setHighlight(on: boolean): void;
}

const HW = 2.1;
const HD = 1.2;
// awning: back edge (high) → front edge (low)
const AW_X = 2.32;
const AW_Z0 = -1.3;
const AW_Y0 = 2.98;
const AW_Z1 = 1.47;
const AW_Y1 = 2.5;
const AW_SAG = 0.035;
const STRIPES = 10;
const RED = new THREE.Color('#d21f3c');
const WHITE = new THREE.Color('#f6f1ea');

const awY = (t: number) => AW_Y0 + (AW_Y1 - AW_Y0) * t - AW_SAG * Math.sin(Math.PI * t);
const awZ = (t: number) => AW_Z0 + (AW_Z1 - AW_Z0) * t;
/** Underside height of the awning above local z. */
const awAt = (z: number) => awY((z - AW_Z0) / (AW_Z1 - AW_Z0)) - 0.012;

/** One awning stripe (top + underside) between xa and xb. */
function stripeGeometry(xa: number, xb: number, segs: number): THREE.BufferGeometry {
  const pos: number[] = [];
  const idx: number[] = [];
  for (const side of [0, 1]) {
    const base = pos.length / 3;
    const off = side === 0 ? 0.012 : -0.012;
    for (let j = 0; j <= segs; j++) {
      const t = j / segs;
      pos.push(xa, awY(t) + off, awZ(t), xb, awY(t) + off, awZ(t));
    }
    for (let j = 0; j < segs; j++) {
      const a = base + j * 2;
      if (side === 0) idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
      else idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

function kioskBody(q: QualitySettings, extras: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const rnd = rngFrom(4242);
  const b = new GeoBuilder();
  const wood = (k: number): Surf => ({ color: new THREE.Color('#8a5a33').multiplyScalar(k), rough: 0.8, grain: 1 });
  const green: Surf = { color: '#2a5b40', rough: 0.75, grain: 0.7 };
  const red: Surf = { color: '#a8202f', rough: 0.7, grain: 0.6 };
  const gold: Surf = { color: PALETTE.gold, rough: 0.35, metal: 0.6 };

  // deck
  for (let i = 0; i < 6; i++) {
    const z = -HD + 0.2 + i * 0.4;
    b.add(plank(HW * 2, 0.1, 0.38, 'x'), wood(0.7 + rnd() * 0.2), tm(0, 0.05, z));
  }
  // posts
  const postR = 0.075;
  const seg = det(q, 8, 6);
  const frontH = awAt(HD - 0.09) + 0.01;
  const backH = awAt(-HD + 0.09) + 0.01;
  for (const xs of [-1, 1]) {
    b.add(new THREE.CylinderGeometry(postR, postR * 1.1, frontH, seg), wood(0.75), tm(xs * (HW - 0.09), frontH / 2, HD - 0.09));
    b.add(new THREE.CylinderGeometry(postR, postR * 1.1, backH, seg), wood(0.75), tm(xs * (HW - 0.09), backH / 2, -HD + 0.09));
    // garland spiral on the front posts
    for (let k = 0; k < 9; k++) {
      const a = k * 1.3;
      const y = 0.4 + k * 0.23;
      b.add(new THREE.SphereGeometry(0.06, 6, 4), { color: '#1f5a38', rough: 0.85 }, tm(xs * (HW - 0.09) + Math.cos(a) * 0.08, y, HD - 0.09 + Math.sin(a) * 0.08, 0, 0, 0, 1.3, 0.8, 1.3));
    }
  }
  // back wall + side half walls (vertical planks)
  for (let i = 0; i < 8; i++) {
    const x = -1.75 + i * 0.5;
    b.add(plank(0.49, AW_Y0 - 0.1, 0.06, 'y'), { ...green, color: new THREE.Color('#2a5b40').multiplyScalar(0.85 + rnd() * 0.25) }, tm(x, 0.1 + (AW_Y0 - 0.1) / 2, -HD + 0.12));
  }
  for (const xs of [-1, 1]) {
    for (let i = 0; i < 3; i++) {
      const z = -HD + 0.38 + i * 0.5;
      b.add(plank(0.06, 1.05, 0.49, 'y'), { ...green, color: new THREE.Color('#2a5b40').multiplyScalar(0.85 + rnd() * 0.25) }, tm(xs * (HW - 0.12), 0.1 + 0.525, z));
    }
    b.add(plank(0.1, 0.06, 1.6, 'z'), wood(0.6), tm(xs * (HW - 0.12), 1.18, -HD + 0.88));
  }
  // shelves with goods on the back wall
  for (const y of [1.45, 2.02]) {
    b.add(plank(3.7, 0.05, 0.26, 'x'), wood(0.65), tm(0, y, -HD + 0.28));
    for (let i = 0; i < 9; i++) {
      const x = -1.7 + i * 0.42 + (rnd() - 0.5) * 0.08;
      if (rnd() < 0.55) {
        const s = 0.14 + rnd() * 0.08;
        addGift(b, tm(x, y + 0.025, -HD + 0.28, 0, rnd() * 0.6 - 0.3, 0), s, s * (0.8 + rnd() * 0.5), s, pick(rnd, GIFT_PAPERS), pick(rnd, GIFT_RIBBONS), false, i);
      } else {
        const r = 0.055 + rnd() * 0.02;
        const h = 0.16 + rnd() * 0.06;
        b.add(new THREE.CylinderGeometry(r, r, h, 8), { color: pick(rnd, ['#e86a4a', '#f2c14e', '#6fb6d9', '#c86bd6', '#7fd17a']), rough: 0.3 }, tm(x, y + 0.025 + h / 2, -HD + 0.28));
        b.add(new THREE.CylinderGeometry(r * 1.05, r * 1.05, 0.03, 8), { color: '#e8e1d6', rough: 0.6 }, tm(x, y + 0.04 + h, -HD + 0.28));
      }
    }
  }
  // counter
  const cz = HD - 0.3;
  for (let i = 0; i < 9; i++) {
    const x = -1.86 + 0.207 + i * 0.414;
    b.add(plank(0.405, 0.95, 0.06, 'y'), { ...red, color: new THREE.Color('#a8202f').multiplyScalar(0.85 + rnd() * 0.25) }, tm(x, 0.1 + 0.475, cz + 0.22));
  }
  b.add(plank(3.76, 0.07, 0.06, 'x'), gold, tm(0, 0.3, cz + 0.26));
  b.add(plank(3.76, 0.07, 0.06, 'x'), gold, tm(0, 0.92, cz + 0.26));
  b.add(plank(4.04, 0.07, 0.66, 'x'), wood(0.85), tm(0, 1.085, cz + 0.02));
  for (const xs of [-1, 1]) b.add(plank(0.06, 0.95, 0.5, 'y'), wood(0.6), tm(xs * 1.89, 0.575, cz));
  addWreath(b, tm(0, 0.6, cz + 0.27), 0.22, 9, '#f2b632');
  // goods on the counter
  addGift(b, tm(-1.45, 1.12, cz, 0, 0.3, 0), 0.26, 0.2, 0.24, '#1e8449', '#f6c453', false, 3);
  addGift(b, tm(-1.12, 1.12, cz + 0.05, 0, -0.2, 0), 0.18, 0.26, 0.18, '#2e86de', '#ffffff', false, 4);
  addGift(b, tm(1.35, 1.12, cz - 0.02, 0, 0.15, 0), 0.3, 0.18, 0.26, '#f2b632', '#d7263d', false, 5);
  b.add(new THREE.CylinderGeometry(0.11, 0.09, 0.12, 10), { color: '#7d4a2a', rough: 0.7 }, tm(1.0, 1.18, cz));
  b.add(new THREE.ConeGeometry(0.12, 0.34, 8), { color: '#1f5a38', rough: 0.85 }, tm(1.0, 1.41, cz));
  b.add(new THREE.SphereGeometry(0.025, 6, 4), { color: '#ffd36b', emit: 4 }, tm(1.0, 1.6, cz));

  // awning stripes + scalloped valance
  const sw = (AW_X * 2) / STRIPES;
  const segs = 6;
  for (let k = 0; k < STRIPES; k++) {
    const xa = -AW_X + k * sw;
    const col = k % 2 === 0 ? RED : WHITE;
    const g = stamp(stripeGeometry(xa, xa + sw, segs), { color: col, rough: 0.75 });
    b.addStamped(g, null, false);
    const scallop = new THREE.CircleGeometry(sw / 2, 8, Math.PI, Math.PI);
    b.add(scallop, { color: col, rough: 0.75 }, tm(xa + sw / 2, AW_Y1 + 0.005, AW_Z1 + 0.012));
    const back = new THREE.CircleGeometry(sw / 2, 8, Math.PI, Math.PI);
    b.add(back, { color: col.clone().multiplyScalar(0.7), rough: 0.75 }, tm(xa + sw / 2, AW_Y1 + 0.005, AW_Z1 + 0.004, 0, Math.PI, 0));
  }
  // awning frame beams
  b.add(plank(AW_X * 2 + 0.04, 0.08, 0.08, 'x'), wood(0.55), tm(0, AW_Y1 - 0.03, AW_Z1 - 0.06));
  b.add(plank(AW_X * 2 + 0.04, 0.08, 0.08, 'x'), wood(0.55), tm(0, AW_Y0 - 0.03, AW_Z0 + 0.06));
  // snow on the awning (slightly drooping at the front)
  const slope = Math.atan2(AW_Y0 - AW_Y1, AW_Z1 - AW_Z0);
  const len = Math.hypot(AW_Y0 - AW_Y1, AW_Z1 - AW_Z0);
  b.add(
    pillowGeometry(AW_X * 2 + 0.04, len + 0.06, 0.15, { round: 0.18, step: 0.25, seed: 77, noise: 0.25, droop: 0.06, droopLen: 0.4 }),
    SNOW,
    tm(0, (AW_Y0 + AW_Y1) / 2 - AW_SAG * 0.6 + 0.012, (AW_Z0 + AW_Z1) / 2, slope, 0, 0),
  );

  // sign board frame (the painted face is a separate textured plane)
  const signY = AW_Y1 + 0.62;
  const signZ = AW_Z1 - 0.16;
  b.add(plank(2.66, 0.08, 0.08, 'x'), wood(0.5), tm(0, signY + 0.36, signZ - 0.02));
  b.add(plank(2.66, 0.08, 0.08, 'x'), wood(0.5), tm(0, signY - 0.36, signZ - 0.02));
  for (const xs of [-1, 1]) {
    b.add(plank(0.08, 0.8, 0.08, 'y'), wood(0.5), tm(xs * 1.29, signY, signZ - 0.02));
    b.add(plank(0.06, 0.62, 0.06, 'y'), wood(0.5), tm(xs * 0.9, AW_Y1 + 0.16, signZ - 0.1));
  }
  b.add(plank(2.6, 0.72, 0.04, 'x'), wood(0.4), tm(0, signY, signZ - 0.05));
  b.add(pillowGeometry(2.72, 0.16, 0.08, { round: 0.06, step: 0.2, seed: 78 }), SNOW, tm(0, signY + 0.4, signZ - 0.02));

  // snow around the base
  b.add(moundGeometry(0.55, 0.3, 81, 10, 0.35), SNOW, tm(-HW + 0.05, 0, -HD + 0.05));
  b.add(moundGeometry(0.5, 0.26, 82, 10, 0.35), SNOW, tm(HW - 0.05, 0, -HD + 0.05));
  b.add(moundGeometry(1, 0.24, 83, 12, 0.35), SNOW_SHADE, tm(0, 0, -HD - 0.05, 0, 0, 0, HW * 0.95, 1, 0.3));
  b.add(moundGeometry(0.35, 0.18, 84, 8, 0.3), SNOW, tm(-HW + 0.1, 0, HD - 0.05));
  for (const e of extras) b.addStamped(e, null, false);

  const g = b.build();
  if (!g) throw new Error('kiosk body');
  return g;
}

/** Hanging lantern, pivot (top of the chain) at the origin. */
function lanternGeometry(): THREE.BufferGeometry {
  const b = new GeoBuilder();
  const iron: Surf = { color: '#1d2427', rough: 0.45, metal: 0.65 };
  b.add(new THREE.CylinderGeometry(0.008, 0.008, 0.22, 4), iron, tm(0, -0.11, 0));
  b.add(new THREE.TorusGeometry(0.03, 0.008, 4, 8), iron, tm(0, -0.24, 0));
  b.add(new THREE.ConeGeometry(0.13, 0.09, 6), iron, tm(0, -0.3, 0));
  b.add(new THREE.BoxGeometry(0.17, 0.02, 0.17), iron, tm(0, -0.345, 0));
  b.add(new THREE.BoxGeometry(0.15, 0.21, 0.15), { color: '#ffbf6e', emit: 2.4, rough: 0.2 }, tm(0, -0.46, 0));
  for (const [x, z] of [
    [-0.075, -0.075],
    [0.075, -0.075],
    [0.075, 0.075],
    [-0.075, 0.075],
  ] as [number, number][]) {
    b.add(new THREE.BoxGeometry(0.016, 0.23, 0.016), iron, tm(x, -0.46, z));
  }
  b.add(new THREE.SphereGeometry(0.035, 6, 5), { color: '#fff2cc', emit: 6 }, tm(0, -0.47, 0));
  b.add(new THREE.BoxGeometry(0.18, 0.025, 0.18), iron, tm(0, -0.58, 0));
  b.add(new THREE.ConeGeometry(0.03, 0.05, 6), iron, tm(0, -0.615, 0, Math.PI, 0, 0));
  const g = b.build();
  if (!g) throw new Error('lantern');
  return g;
}

function drawSign(ctx: CanvasRenderingContext2D): void {
  const W = ctx.canvas.width;
  const H = ctx.canvas.height;
  ctx.clearRect(0, 0, W, H);
  const g = ctx.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, '#c2152f');
  g.addColorStop(1, '#7c0c1c');
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.roundRect(6, 6, W - 12, H - 12, 26);
  ctx.fill();
  ctx.strokeStyle = '#f6c453';
  ctx.lineWidth = 10;
  ctx.beginPath();
  ctx.roundRect(14, 14, W - 28, H - 28, 20);
  ctx.stroke();
  ctx.strokeStyle = 'rgba(255,255,255,0.55)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.roundRect(26, 26, W - 52, H - 52, 14);
  ctx.stroke();
  // tiny gift icons
  for (const x of [70, W - 70]) {
    ctx.fillStyle = '#2fbf71';
    ctx.fillRect(x - 26, H / 2 - 16, 52, 44);
    ctx.fillStyle = '#f6c453';
    ctx.fillRect(x - 5, H / 2 - 16, 10, 44);
    ctx.fillRect(x - 26, H / 2 + 2, 52, 9);
    ctx.beginPath();
    ctx.ellipse(x - 11, H / 2 - 24, 11, 8, -0.4, 0, TAU);
    ctx.ellipse(x + 11, H / 2 - 24, 11, 8, 0.4, 0, TAU);
    ctx.fill();
  }
  ctx.strokeStyle = 'rgba(255,255,255,0.6)';
  drawSnowflake(ctx, W * 0.5 - 196, 34, 9, 2);
  drawSnowflake(ctx, W * 0.5 + 196, H - 34, 9, 2);
  const tg = ctx.createLinearGradient(0, H * 0.25, 0, H * 0.8);
  tg.addColorStop(0, '#fffaf0');
  tg.addColorStop(1, '#ffd36b');
  ctx.fillStyle = tg;
  ctx.strokeStyle = '#4a0610';
  ctx.lineWidth = 10;
  ctx.lineJoin = 'round';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `700 84px ${FONT_FAMILY}`;
  fitText(ctx, 'GIFT KIOSK', W / 2, H / 2 + 5, W - 190, 84, 700, 'both');
}

interface GiftSlot {
  x: number;
  y: number;
  z: number;
  w: number;
  h: number;
  d: number;
  yaw: number;
}

const GIFT_SLOTS: GiftSlot[] = (() => {
  const rnd = rngFrom(9090);
  const s: GiftSlot[] = [];
  const add = (x: number, y: number, z: number, w: number, h: number, d: number) =>
    s.push({ x, y, z, w, h, d, yaw: (rnd() - 0.5) * 0.5 });
  // bottom row (h 0.42)
  add(2.52, 0, -0.55, 0.5, 0.42, 0.48);
  add(2.5, 0, 0.0, 0.46, 0.42, 0.5);
  add(2.54, 0, 0.55, 0.44, 0.42, 0.46);
  add(3.06, 0, -0.32, 0.46, 0.42, 0.44);
  add(3.04, 0, 0.26, 0.42, 0.42, 0.46);
  add(3.0, 0, 0.82, 0.34, 0.3, 0.32);
  // second row (h 0.34)
  add(2.52, 0.42, -0.28, 0.38, 0.34, 0.38);
  add(2.53, 0.42, 0.28, 0.36, 0.34, 0.36);
  add(3.04, 0.42, -0.04, 0.36, 0.34, 0.38);
  add(2.98, 0, -0.86, 0.3, 0.26, 0.3);
  // top
  add(2.62, 0.76, 0.0, 0.32, 0.3, 0.32);
  add(2.64, 1.06, 0.02, 0.2, 0.18, 0.2);
  return s;
})();

export function createKiosk(q: QualitySettings): KioskHandle {
  const group = new THREE.Group();
  group.name = 'kiosk';
  // ── string lights: valance front + awning sides ──
  const fy = AW_Y1 - 0.2;
  const fz = AW_Z1 + 0.03;
  const front: THREE.Vector3[] = [];
  for (let k = 0; k <= 4; k++) front.push(new THREE.Vector3(-AW_X + (k * AW_X * 2) / 4, fy, fz));
  const parts = [
    stringLightParts(front, q, { sag: 0.1, spacing: 0.26, size: 0.12, colors: ['#ffd08a', '#ff3048', '#3dff7a', '#ffbf2e'] }),
    stringLightParts(
      [new THREE.Vector3(-AW_X - 0.02, AW_Y0 - 0.02, AW_Z0), new THREE.Vector3(-AW_X - 0.02, AW_Y1 - 0.02, AW_Z1)],
      q,
      { sag: 0.08, spacing: 0.3, size: 0.11, colors: ['#ffd08a', '#ffbf2e'] },
    ),
    stringLightParts(
      [new THREE.Vector3(AW_X + 0.02, AW_Y0 - 0.02, AW_Z0), new THREE.Vector3(AW_X + 0.02, AW_Y1 - 0.02, AW_Z1)],
      q,
      { sag: 0.08, spacing: 0.3, size: 0.11, colors: ['#ffd08a', '#ffbf2e'] },
    ),
  ];
  const wires: THREE.BufferGeometry[] = [];
  const bulbs = { positions: [] as number[], colors: [] as number[], phases: [] as number[], sizes: [] as number[] };
  for (const p of parts) {
    if (p.wire) wires.push(p.wire);
    bulbs.positions.push(...p.bulbs.positions);
    bulbs.colors.push(...p.bulbs.colors);
    bulbs.phases.push(...p.bulbs.phases);
    bulbs.sizes.push(...p.bulbs.sizes);
  }
  const uber = createUberMaterial();
  const body = new THREE.Mesh(kioskBody(q, wires), uber);
  body.castShadow = q.shadows;
  body.receiveShadow = q.shadows;
  body.name = 'kiosk-body';
  group.add(body);

  // ── lanterns (instanced, swinging) ──
  const lanternXs = [-1.5, 0, 1.5];
  const lanterns = new THREE.InstancedMesh(lanternGeometry(), uber, lanternXs.length);
  lanterns.name = 'kiosk-lanterns';
  lanterns.castShadow = false;
  const pivotZ = AW_Z1 - 0.12;
  const pivotY = awAt(pivotZ) - 0.005;
  const lm = new THREE.Matrix4();
  const lq = new THREE.Quaternion();
  const le = new THREE.Euler();
  const lp = new THREE.Vector3();
  const ls = new THREE.Vector3(1, 1, 1);
  const setLantern = (i: number, ax: number, az: number) => {
    lp.set(lanternXs[i], pivotY, pivotZ);
    lq.setFromEuler(le.set(ax, 0, az));
    lanterns.setMatrixAt(i, lm.compose(lp, lq, ls));
  };
  for (let i = 0; i < lanternXs.length; i++) setLantern(i, 0, 0);
  lanterns.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  lanterns.computeBoundingSphere();
  if (lanterns.boundingSphere) lanterns.boundingSphere.radius += 0.5;
  group.add(lanterns);

  const bulbMat = createBulbMaterial();
  group.add(createBulbPoints(bulbs, bulbMat));

  // ── painted sign ──
  const { canvas, ctx } = makeCanvas(512, 160);
  drawSign(ctx);
  const signTex = canvasTexture(canvas, true, 8);
  whenFontReady(() => {
    drawSign(ctx);
    signTex.needsUpdate = true;
  });
  const signMat = new THREE.MeshStandardMaterial({
    map: signTex,
    emissiveMap: signTex,
    emissive: new THREE.Color(1, 1, 1),
    emissiveIntensity: 0.45,
    roughness: 0.6,
    alphaTest: 0.5,
  });
  const sign = new THREE.Mesh(new THREE.PlaneGeometry(2.5, 0.78125), signMat);
  sign.position.set(0, AW_Y1 + 0.62, AW_Z1 - 0.16 - 0.02);
  sign.name = 'kiosk-sign';
  group.add(sign);

  // ── gifts beside the stall (instanced, pop-in) ──
  const MAX = GIFT_SLOTS.length;
  const boxGeo = new THREE.BoxGeometry(1, 1, 1);
  boxGeo.translate(0, 0.5, 0);
  const ribbonParts: THREE.BufferGeometry[] = [
    new THREE.BoxGeometry(1.02, 1.02, 0.16).translate(0, 0.5, 0),
    new THREE.BoxGeometry(0.16, 1.02, 1.02).translate(0, 0.5, 0),
    new THREE.SphereGeometry(0.2, 8, 6).scale(1.2, 0.6, 0.55).rotateZ(0.6).translate(-0.15, 1.07, 0),
    new THREE.SphereGeometry(0.2, 8, 6).scale(1.2, 0.6, 0.55).rotateZ(-0.6).translate(0.15, 1.07, 0),
  ];
  const ribbonGeo = new GeoBuilder();
  for (const p of ribbonParts) ribbonGeo.add(p, { color: '#ffffff' });
  const ribbonMerged = ribbonGeo.build();
  if (!ribbonMerged) throw new Error('ribbon');
  for (const name of ['color', 'surf']) ribbonMerged.deleteAttribute(name);
  const giftMat = new THREE.MeshStandardMaterial({ roughness: 0.55, metalness: 0 });
  const ribbonMat = new THREE.MeshStandardMaterial({ roughness: 0.32, metalness: 0.3 });
  const gifts = new THREE.InstancedMesh(boxGeo, giftMat, MAX);
  const ribbons = new THREE.InstancedMesh(ribbonMerged, ribbonMat, MAX);
  gifts.name = 'kiosk-gifts';
  ribbons.name = 'kiosk-gift-ribbons';
  const grnd = rngFrom(5151);
  const tmpC = new THREE.Color();
  for (let i = 0; i < MAX; i++) {
    gifts.setColorAt(i, tmpC.set(GIFT_PAPERS[(i * 3 + Math.floor(grnd() * 2)) % GIFT_PAPERS.length]));
    ribbons.setColorAt(i, tmpC.set(GIFT_RIBBONS[(i + Math.floor(grnd() * 3)) % GIFT_RIBBONS.length]));
  }
  for (const m of [gifts, ribbons]) {
    m.castShadow = q.shadows;
    m.receiveShadow = q.shadows;
    m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    m.frustumCulled = false;
    group.add(m);
  }
  const scale = new Float32Array(MAX);
  const vel = new Float32Array(MAX);
  const target = new Float32Array(MAX);
  const gm = new THREE.Matrix4();
  const gq = new THREE.Quaternion();
  const ge = new THREE.Euler();
  const gp = new THREE.Vector3();
  const gs = new THREE.Vector3();
  let giftsDirty = true;
  const writeGifts = () => {
    for (let i = 0; i < MAX; i++) {
      const s = GIFT_SLOTS[i];
      const k = Math.max(0, scale[i]);
      gp.set(s.x, s.y, s.z);
      gq.setFromEuler(ge.set(0, s.yaw + (1 - Math.min(1, k)) * 0.8, 0));
      gs.set(s.w * k + 1e-5, s.h * k + 1e-5, s.d * k + 1e-5);
      gm.compose(gp, gq, gs);
      gifts.setMatrixAt(i, gm);
      ribbons.setMatrixAt(i, gm);
    }
    gifts.instanceMatrix.needsUpdate = true;
    ribbons.instanceMatrix.needsUpdate = true;
  };
  writeGifts();

  // ── light pools ──
  const pools = new PoolBatch();
  pools.add(0, HD + 0.9, 2.6, 1.5, PALETTE.windowGlow, 0.56);
  for (const x of lanternXs) pools.add(x, AW_Z1 + 0.2, 0.9, 0.9, PALETTE.windowGlow, 0.28);
  const poolMat = createPoolMaterial();
  const pool = pools.build(poolMat);
  if (pool) group.add(pool);

  let highlight = false;
  let hl = 0;
  let started = false;
  let giftCount = 0;

  return {
    object: group,
    setGiftCount(n: number) {
      const c = Math.max(0, Math.min(MAX, Math.floor(n)));
      if (c === giftCount && started) return;
      giftCount = c;
      for (let i = 0; i < MAX; i++) {
        target[i] = i < c ? 1 : 0;
        if (!started) {
          scale[i] = target[i];
          vel[i] = 0;
        }
      }
      giftsDirty = true;
      if (!started) writeGifts();
    },
    setHighlight(on: boolean) {
      highlight = on;
    },
    update(dt: number, elapsed: number) {
      started = true;
      setEnvTime(elapsed);
      // lantern swing
      for (let i = 0; i < lanternXs.length; i++) {
        const ph = i * 1.7;
        setLantern(i, 0.07 * Math.sin(elapsed * 1.6 + ph) + 0.025 * Math.sin(elapsed * 2.9 + ph * 2.0), 0.05 * Math.sin(elapsed * 1.25 + ph * 1.3));
      }
      lanterns.instanceMatrix.needsUpdate = true;
      // highlight pulse
      hl += ((highlight ? 1 : 0) - hl) * Math.min(1, dt * 6);
      const pulse = 0.5 + 0.5 * Math.sin(elapsed * 5.2);
      signMat.emissiveIntensity = 0.45 + hl * (0.8 + 1.1 * pulse);
      uber.userData.emit.value = 1 + hl * 0.35 * pulse;
      bulbMat.uniforms.uIntensity.value = 1 + hl * 0.6;
      poolMat.opacity = 0.8 + hl * 0.2 * pulse;
      // gift pop-in spring
      if (giftsDirty) {
        let moving = false;
        for (let i = 0; i < MAX; i++) {
          const a = (target[i] - scale[i]) * 140 - vel[i] * 15;
          vel[i] += a * dt;
          scale[i] += vel[i] * dt;
          if (Math.abs(target[i] - scale[i]) < 0.002 && Math.abs(vel[i]) < 0.01) {
            scale[i] = target[i];
            vel[i] = 0;
          } else moving = true;
        }
        writeGifts();
        giftsDirty = moving;
      }
    },
    dispose() {
      disposeOwned(group);
    },
  };
}
