/**
 * The grand village Christmas tree (~10.9 m with its star) at its local origin.
 *
 *  - 8 drooping tiers with pointed, jagged branch tips (one merged mesh): two-tone
 *    needles + pine-needle normal map + cavity AO, snow dusting on the upward faces
 *    (sparkling glints on medium/high).
 *  - Base: trunk, felt tree skirt with fur border, a pile of wrapped presents and
 *    bead swags (one merged mesh, shared prop material).
 *  - Spiral garland of warm bulbs (instanced, GPU chase / twinkle / festive level /
 *    celebration rainbow) + soft additive halos.
 *  - Spinning HDR golden star + starburst halo sprite. ONE warm PointLight.
 *  - 12 ornament slots on 4 levels (3 per level, staggered), hanging from branch tips;
 *    faint glowing hook rings on empty slots, highlight ring + sparkles, drop-in.
 *
 * Draw calls: foliage, base, light pool, bulbs, halos, star, star halo, hooks,
 * highlight (when shown), sparkles (when alive) + one per hung ornament → ≤ 22.
 */
import * as THREE from 'three';
import { toCreasedNormals } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { OrnamentId } from '@snowtogether/shared';
import { createLightPool, seeded, type ArtHandle, type QualitySettings } from '../common';
import {
  GeoBuilder,
  TAU,
  addGiftParts,
  clamp,
  createKitMaterial,
  damp,
  fract,
  getNeedleTexture,
  getPropMaterial,
  getRingTexture,
  getStarburstTexture,
  giftStyleFromSeed,
  hash1,
  lerp,
  lin,
  mat,
  seg,
  smoothstep,
  starShape,
  tube,
} from './kit';
import { createOrnament } from './ornaments';
import { ParticlePool, SHAPE_SPARKLE } from './particles';

export interface ChristmasTreeHandle extends ArtHandle<THREE.Group> {
  /** 12 anchors (index = slotId), children of the tree group; local +Z points away from the trunk. */
  readonly slotAnchors: THREE.Object3D[];
  setSlot(slotId: number, itemId: OrnamentId | null, animate?: boolean): void;
  highlightSlot(slotId: number | null): void;
  pickSlot(raycaster: THREE.Raycaster): number | null;
  /** 0..1 — more decorations → more / brighter lights. */
  setFestiveLevel(level: number): void;
  /** Short flashy light show. */
  celebrate(): void;
}

// ── tree shape ──────────────────────────────────────────────────────────────

const RIMS = [0.8, 2.2, 3.1, 4.0, 4.9, 5.8, 6.7, 7.6];
const TIP_Y = 9.55;
const R_BASE = 3.05;
const SLOT_LEVELS = [2.2, 4.0, 5.8, 7.6];
const SLOT_COUNT = 12;
/** hook → approximate ornament body centre */
const ORN_CENTER = 0.38;
const PICK_RADIUS = 0.5;
const TIME_WRAP = 500; // keeps shader time small (float precision); all rates are integer multiples

interface Tier {
  k: number;
  rimY: number;
  R: number;
  topY: number;
  rTop: number;
  lobes: number;
  phase: number;
  droop: number;
}

const TIERS: Tier[] = RIMS.map((rimY, k) => {
  const R = R_BASE * Math.pow((TIP_Y - rimY) / (TIP_Y - RIMS[0]), 0.92);
  const last = k === RIMS.length - 1;
  return {
    k,
    rimY,
    R,
    topY: last ? TIP_Y : rimY + (k === 0 ? 1.9 : 1.55),
    rTop: last ? 0 : 0.16,
    lobes: Math.round(9 + R * 5.2),
    phase: k * 1.37,
    droop: 0.1 + 0.05 * R,
  };
});

/** 1 at a (pointed) branch tip, 0 in the rounded notch between two branches. */
function lobeAt(t: Tier, th: number): number {
  return 1 - Math.pow(Math.abs(Math.sin((t.lobes * th) / 2 + t.phase)), 0.6);
}
function lobeMul(t: Tier, th: number): number {
  const n = Math.sin(th * 3 + t.k * 2.1) * 0.5 + Math.sin(th * 7 - t.k) * 0.5;
  return 0.88 + 0.14 * lobeAt(t, th) + 0.025 * n;
}
function upperR(t: Tier, s: number, mul: number): number {
  const base = t.rTop + (t.R - t.rTop) * (1 - Math.pow(1 - s, 1.35));
  return base * (1 + (mul - 1) * s * s);
}
function upperY(t: Tier, s: number, lobe: number): number {
  return t.topY - (t.topY - t.rimY) * Math.pow(s, 1.25) - t.droop * lobe * smoothstep(0.55, 1, s);
}
/** Angle of the branch tip of tier t nearest to th. */
function nearestTip(t: Tier, th: number): number {
  const m = Math.round(((t.lobes * th) / 2 + t.phase) / Math.PI);
  return (2 * (m * Math.PI - t.phase)) / t.lobes;
}
/** Outer radius of tier t at height y and angle th, or -1 outside its span. */
function tierRadiusAt(t: Tier, y: number, th: number): number {
  const lobe = lobeAt(t, th);
  if (y > t.topY || y < upperY(t, 1, lobe)) return -1;
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 12; i++) {
    const mid = (lo + hi) / 2;
    if (upperY(t, mid, lobe) > y) lo = mid;
    else hi = mid;
  }
  return upperR(t, (lo + hi) / 2, lobeMul(t, th));
}
/** Foliage envelope radius at (y, th). */
function surfaceR(y: number, th: number): number {
  let r = 0;
  for (const t of TIERS) {
    if (y > t.topY || y < t.rimY - t.droop - 0.01) continue;
    r = Math.max(r, tierRadiusAt(t, y, th));
  }
  return r;
}

function valueNoise2(x: number, y: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const h = (a: number, b: number) => hash1(a * 57.0 + b * 131.0);
  const u = fx * fx * (3 - 2 * fx);
  const v = fy * fy * (3 - 2 * fy);
  return lerp(lerp(h(ix, iy), h(ix + 1, iy), u), lerp(h(ix, iy + 1), h(ix + 1, iy + 1), u), v);
}

const DEEP = lin('#0b261b');
const MID = lin('#1d4a38');
const TIP = lin('#3f7d52');
const MID2 = lin('#174636');
const TIP2 = lin('#4b8c5c');
const SNOW = lin('#e6eeff');

function buildTier(t: Tier, d: number): THREE.BufferGeometry {
  const S = [0, 0.07, 0.16, 0.27, 0.4, 0.53, 0.66, 0.78, 0.88, 0.95, 1.0];
  const UNDER = 3;
  const rows = S.length + UNDER;
  const cols = Math.max(t.lobes * 4, Math.round(t.lobes * 6 * d));
  const n = (cols + 1) * rows;
  const P = new Float32Array(n * 3);
  const UV = new Float32Array(n * 2);
  const C = new Float32Array(n * 3);
  const lobes = new Float32Array(n);
  const sv = new Float32Array(n);
  for (let c = 0; c <= cols; c++) {
    const th = (c / cols) * TAU;
    const lobe = lobeAt(t, th);
    const mul = lobeMul(t, th);
    const sx = Math.sin(th);
    const cz = Math.cos(th);
    const rimYt = upperY(t, 1, lobe);
    const rimRt = upperR(t, 1, mul);
    for (let r = 0; r < rows; r++) {
      let R: number;
      let y: number;
      let v: number;
      let s: number;
      if (r < S.length) {
        s = S[r];
        R = upperR(t, s, mul);
        y = upperY(t, s, lobe);
        v = s * 2.2;
      } else {
        // underside: curl back from the rim towards the trunk
        const j = r - S.length;
        s = 1 + (j + 1) * 0.3;
        if (j === 0) {
          R = rimRt * 0.93;
          y = rimYt + 0.07;
        } else if (j === 1) {
          R = t.R * 0.6;
          y = t.rimY + 0.33;
        } else {
          R = Math.max(t.rTop, 0.18);
          y = t.rimY + 0.58;
        }
        v = 2.2 + (j + 1) * 0.45;
      }
      const i = c * rows + r;
      P[i * 3] = sx * R;
      P[i * 3 + 1] = y;
      P[i * 3 + 2] = cz * R;
      UV[i * 2] = (c / cols) * t.lobes;
      UV[i * 2 + 1] = v;
      lobes[i] = lobe;
      sv[i] = s;
    }
  }
  const I: number[] = [];
  for (let c = 0; c < cols; c++) {
    for (let r = 0; r < rows - 1; r++) {
      const a = c * rows + r;
      const b = a + 1;
      const e = (c + 1) * rows + r;
      const f = e + 1;
      I.push(a, b, e, b, f, e);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(P, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(UV, 2));
  g.setIndex(I);
  g.computeVertexNormals();
  // weld the seam normals
  const nor = g.getAttribute('normal') as THREE.BufferAttribute;
  const va = new THREE.Vector3();
  const vb = new THREE.Vector3();
  for (let r = 0; r < rows; r++) {
    const a = r;
    const b = cols * rows + r;
    va.fromBufferAttribute(nor, a);
    vb.fromBufferAttribute(nor, b);
    va.add(vb).normalize();
    nor.setXYZ(a, va.x, va.y, va.z);
    nor.setXYZ(b, va.x, va.y, va.z);
  }
  // colours: dark interior → mid → light tips, two-tone per tier, patchy snow on top faces
  const col = new THREE.Color();
  const mid = t.k % 2 === 0 ? MID : MID2;
  const tip = t.k % 2 === 0 ? TIP : TIP2;
  const snowAmt = t.k === RIMS.length - 1 ? 0.6 : 1;
  for (let c = 0; c <= cols; c++) {
    const th = (c / cols) * TAU;
    for (let r = 0; r < rows; r++) {
      const i = c * rows + r;
      const s = sv[i];
      const lobe = lobes[i];
      if (s <= 1) {
        col.copy(DEEP).lerp(mid, Math.pow(s, 0.8)).lerp(tip, lobe * s * s * 0.6);
        const jitter = 0.88 + 0.24 * valueNoise2(th * t.lobes * 0.8 + t.k * 3.3, s * 5);
        col.multiplyScalar((0.5 + 0.5 * smoothstep(0, 0.45, s)) * jitter);
        const ny = nor.getY(i);
        const patch = smoothstep(0.34, 0.62, valueNoise2((th * t.lobes) / 2.2 + t.k * 7.3, s * 3.6 + t.k * 1.7));
        const snow = smoothstep(0.42, 0.8, ny) * smoothstep(0.22, 0.55, s) * patch * (0.5 + 0.5 * lobe) * snowAmt;
        col.lerp(SNOW, clamp(snow * 1.25, 0, 0.9));
      } else {
        col.copy(DEEP).multiplyScalar(s > 1.5 ? 0.35 : 0.6);
      }
      C[i * 3] = col.r;
      C[i * 3 + 1] = col.g;
      C[i * 3 + 2] = col.b;
    }
  }
  g.setAttribute('color', new THREE.BufferAttribute(C, 3));
  return g;
}

// ── bulb shaders ────────────────────────────────────────────────────────────

const BULB_COMMON = /* glsl */ `
uniform float uTime;
uniform float uLevel;
uniform float uCeleb;
uniform float uIntensity;
attribute vec4 iData;   // x = position along garland, y = random, z = festive threshold, w = scale
attribute vec3 iColor;
vec3 bulbHue( float h ) {
  vec3 k = clamp( abs( fract( h + vec3( 0.0, 2.0 / 3.0, 1.0 / 3.0 ) ) * 6.0 - 3.0 ) - 1.0, 0.0, 1.0 );
  return mix( vec3( 1.0 ), k, 0.8 );
}
vec3 bulbLight() {
  float lit = smoothstep( iData.z - 0.06, iData.z, uLevel );
  float chase = 0.5 + 0.5 * sin( 6.2831853 * ( iData.x * 9.0 - uTime * ( 0.28 + uCeleb * 1.6 ) ) );
  float tick = floor( uTime * 5.0 + iData.y * 31.0 );
  float tw = step( 0.94, fract( sin( tick * 12.9898 + iData.y * 78.233 ) * 43758.5453 ) );
  float strobe = uCeleb * ( 0.5 + 0.5 * sin( uTime * 14.0 + iData.x * 40.0 ) );
  vec3 col = mix( iColor, bulbHue( fract( iData.x * 4.0 - uTime * 0.7 ) ), uCeleb * 0.85 );
  float inten = lit * ( 0.62 + 0.38 * chase + 0.55 * tw + strobe );
  return col * inten * uIntensity;
}
`;

const BULB_VERT = /* glsl */ `
${BULB_COMMON}
attribute float aGlass;
attribute vec3 iOffset;
varying vec3 vLight;
varying float vGlass;
varying vec3 vN;
varying vec3 vV;
void main() {
  vec3 p = position * iData.w + iOffset;
  vec4 mv = modelViewMatrix * vec4( p, 1.0 );
  vN = normalize( normalMatrix * normal );
  vV = normalize( - mv.xyz );
  vLight = bulbLight();
  vGlass = aGlass;
  gl_Position = projectionMatrix * mv;
}
`;

const BULB_FRAG = /* glsl */ `
varying vec3 vLight;
varying float vGlass;
varying vec3 vN;
varying vec3 vV;
void main() {
  float facing = abs( dot( normalize( vN ), normalize( vV ) ) );
  vec3 glass = vLight * ( 0.55 + 0.75 * facing ) + vec3( 0.05, 0.05, 0.06 ) * ( 1.0 - facing );
  vec3 socket = vec3( 0.03, 0.07, 0.045 ) * ( 0.5 + 0.5 * facing );
  gl_FragColor = vec4( mix( socket, glass, vGlass ), 1.0 );
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

const HALO_VERT = /* glsl */ `
${BULB_COMMON}
uniform float uScale;
uniform float uSize;
varying vec3 vLight;
void main() {
  vec4 mv = modelViewMatrix * vec4( position, 1.0 );
  vLight = bulbLight();
  gl_Position = projectionMatrix * mv;
  gl_PointSize = ( dot( vLight, vec3( 1.0 ) ) < 0.001 ) ? 0.0 : clamp( uSize * uScale / max( - mv.z, 0.1 ), 0.0, 160.0 );
}
`;

const HALO_FRAG = /* glsl */ `
uniform float uHalo;
varying vec3 vLight;
void main() {
  vec2 c = gl_PointCoord * 2.0 - 1.0;
  float r2 = dot( c, c );
  if ( r2 >= 1.0 ) discard;
  float m = ( exp( - r2 * 5.0 ) * 0.8 + exp( - r2 * 14.0 ) * 0.6 ) * ( 1.0 - r2 );
  gl_FragColor = vec4( vLight * ( m * uHalo ), 0.0 );
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

// ── factory ─────────────────────────────────────────────────────────────────

interface Slot {
  anchor: THREE.Object3D;
  theta: number;
  itemId: OrnamentId | null;
  obj: THREE.Object3D | null;
  dropT: number;
  landed: boolean;
  swing: number;
  phase: number;
}

interface Outgoing {
  obj: THREE.Object3D;
  anchor: THREE.Object3D;
  t: number;
}

export function createChristmasTree(q: QualitySettings): ChristmasTreeHandle {
  const d = q.detail;
  const object = new THREE.Group();
  object.name = 'christmas-tree';
  const rnd = seeded(2412);

  // ── slots (computed first: twigs, garland and swags keep clear of the ornaments) ──
  const fb = new GeoBuilder();
  const slots: Slot[] = [];
  const slotAnchors: THREE.Object3D[] = [];
  for (let L = 0; L < SLOT_LEVELS.length; L++) {
    const y0 = SLOT_LEVELS[L];
    const tier = TIERS.find((t) => Math.abs(t.rimY - y0) < 0.01) ?? TIERS[0];
    for (let j = 0; j < 3; j++) {
      // staggered between levels, snapped to the nearest branch tip
      const th = nearestTip(tier, (j / 3) * TAU + L * 0.72 + 0.35);
      const tipY = upperY(tier, 1, lobeAt(tier, th));
      const tipR = upperR(tier, 1, lobeMul(tier, th));
      const y = tipY - 0.03;
      // hang clear of the (wider) tier below
      const below = surfaceR(y - ORN_CENTER, th);
      const below2 = surfaceR(y - ORN_CENTER - 0.24, th);
      const r = Math.max(tipR + 0.07, below + 0.27, below2 + 0.1);
      const anchor = new THREE.Object3D();
      anchor.name = `slot-${slots.length}`;
      anchor.position.set(Math.sin(th) * r, y, Math.cos(th) * r);
      anchor.rotation.y = th;
      object.add(anchor);
      slotAnchors.push(anchor);
      slots.push({ anchor, theta: th, itemId: null, obj: null, dropT: -1, landed: true, swing: 0, phase: rnd() * TAU });
      // a drooping branch tip reaching out to the hook, so the ornament hangs from foliage
      const sx = Math.sin(th);
      const cz = Math.cos(th);
      const P = (rr: number, yy: number) => new THREE.Vector3(sx * rr, yy, cz * rr);
      const twig = new THREE.CatmullRomCurve3([
        P(tipR - 0.34, tipY + 0.16),
        P(tipR - 0.04, tipY + 0.06),
        P((tipR + r) / 2 + 0.03, Math.max(tipY, y) + 0.04),
        P(r + 0.07, y + 0.035),
      ]);
      fb.add(
        tube(twig, {
          radius: (t) => lerp(0.13, 0.035, t) * (1 + 0.22 * Math.abs(Math.sin(t * Math.PI * 5))),
          aspect: 0.42,
          radial: 7,
          segments: seg(14, d, 8),
          up: new THREE.Vector3(0, 1, 0),
          capEnd: true,
        }),
        {
          color: (_q, n, out, uv) => {
            out.copy(L % 2 === 0 ? MID2 : MID).lerp(L % 2 === 0 ? TIP2 : TIP, smoothstep(0.2, 1, uv.x));
            out.lerp(SNOW, 0.75 * smoothstep(0.55, 0.85, n.y) * smoothstep(0.25, 0.6, uv.x));
          },
          rough: 0.86,
          rim: 0.55,
          uv: (u, v, out) => out.set(v * 2, u * 1.4),
        },
      );
    }
  }
  const slotCenters = slots.map((s) => slotCenterOf(s, new THREE.Vector3()));

  // ── foliage ──
  for (const t of TIERS) fb.add(buildTier(t, d), { color: 'attr', rough: 0.86, rim: 0.55 });
  const foliageMat = createKitMaterial({
    normalMap: getNeedleTexture(),
    normalScale: 1.1,
    ao: 0.65,
    glints: q.fancyShaders,
    rim: 1,
  });
  const foliage = new THREE.Mesh(fb.build(), foliageMat);
  foliage.name = 'tree-foliage';
  foliage.castShadow = q.shadows;
  foliage.receiveShadow = q.shadows;
  object.add(foliage);

  // ── base: trunk, skirt, presents, bead swags, topper stem ──
  const bb = new GeoBuilder();
  const bark = new THREE.Color('#4a3121');
  bb.add(
    new THREE.CylinderGeometry(0.24, 0.36, 2.4, seg(14, d, 8), 3),
    {
      color: (p, _n, out) => {
        const a = Math.atan2(p.x, p.z);
        out.copy(bark).multiplyScalar(0.72 + 0.28 * Math.abs(Math.sin(a * 9 + p.y * 2)));
      },
      rough: 0.95,
      rim: 0.15,
    },
    mat(0, 1.2, 0),
  );
  // felt skirt with soft folds + fur border
  const skirt = new THREE.RingGeometry(0.3, 1.95, seg(64, d, 24), 3);
  skirt.rotateX(-Math.PI / 2);
  {
    const p = skirt.getAttribute('position');
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i);
      const z = p.getZ(i);
      const r = Math.hypot(x, z);
      const a = Math.atan2(x, z);
      p.setY(i, 0.05 + 0.03 * Math.sin(a * 11) * (r / 1.95) + 0.025 * (1 - r / 1.95));
    }
    skirt.computeVertexNormals();
  }
  bb.add(skirt, { color: '#9e1028', rough: 0.95, rim: 0.8 });
  bb.add(
    new THREE.TorusGeometry(1.95, 0.075, 6, seg(64, d, 24)),
    { color: '#ece8e0', rough: 0.95, rim: 1.2 },
    mat(0, 0.06, 0, Math.PI / 2, 0, 0, 1, 1, 0.7),
  );
  // presents under the branches
  const presentCount = 13;
  for (let i = 0; i < presentCount; i++) {
    const a = (i / presentCount) * TAU + (rnd() - 0.5) * 0.25;
    const big = rnd() < 0.45;
    const w = big ? 0.6 + rnd() * 0.2 : 0.38 + rnd() * 0.18;
    const dd = big ? 0.55 + rnd() * 0.2 : 0.36 + rnd() * 0.18;
    const h = big ? 0.45 + rnd() * 0.15 : 0.3 + rnd() * 0.16;
    const half = Math.hypot(w, dd) / 2;
    const r = Math.min(1.7 + rnd() * 0.85, 2.95 - half);
    const x = Math.sin(a) * r;
    const z = Math.cos(a) * r;
    const rot = rnd() * TAU;
    addGiftParts(bb, w, h, dd, giftStyleFromSeed(1000 + i * 7), mat(x, -0.005, z, 0, rot, 0), d);
    if (big && r < 2.3 && rnd() < 0.6) {
      const s2 = 0.55 + rnd() * 0.15;
      addGiftParts(bb, w * s2, h * 0.7, dd * s2, giftStyleFromSeed(2000 + i * 13), mat(x, h + 0.008, z, 0, rot + (rnd() - 0.5) * 0.9, 0), d);
    }
  }
  // bead swags on the tiers between the ornament levels
  for (const k of [2, 4, 6]) {
    const t = TIERS[k];
    const n = Math.max(4, Math.round(t.R * 2.3));
    const off = k * 0.9;
    for (let j = 0; j < n; j++) {
      const a0 = off + (j / n) * TAU;
      const a1 = off + ((j + 1) / n) * TAU;
      const pts: THREE.Vector3[] = [];
      const steps = 14;
      for (let i = 0; i <= steps; i++) {
        const u = i / steps;
        const th = lerp(a0, a1, u);
        const rr = t.R * 1.03 + 0.05 + 0.06 * Math.sin(u * Math.PI);
        const y = t.rimY + 0.16 - 0.36 * 4 * u * (1 - u);
        pts.push(new THREE.Vector3(Math.sin(th) * rr, y, Math.cos(th) * rr));
      }
      const curve = new THREE.CatmullRomCurve3(pts);
      const beads = Math.max(8, Math.round(curve.getLength() / 0.065));
      bb.add(
        tube(curve, {
          radius: (u) => 0.022 + 0.014 * Math.pow(Math.abs(Math.sin(u * Math.PI * beads)), 0.6),
          radial: d > 0.7 ? 6 : 5,
          segments: Math.round(beads * (d > 0.7 ? 3 : 2)),
        }),
        k === 4
          ? { color: '#c41a30', rough: 0.22, metal: 0.3, rim: 0.2 }
          : { color: '#f6c453', rough: 0.22, metal: 1, rim: 0.2 },
      );
    }
  }
  // topper stem
  bb.add(new THREE.CylinderGeometry(0.05, 0.08, 0.85, 10), { color: '#e9b949', rough: 0.25, metal: 1 }, mat(0, TIP_Y + 0.25, 0));
  const base = new THREE.Mesh(bb.build(), getPropMaterial());
  base.name = 'tree-base';
  base.castShadow = q.shadows;
  base.receiveShadow = q.shadows;
  object.add(base);

  // ── warm light pool on the snow + the single point light ──
  const pool = createLightPool('#ffb35c', 6.4, 0.42);
  const poolMat = pool.material as THREE.MeshBasicMaterial;
  object.add(pool);
  const lightBase = new THREE.Color('#ffbd70');
  const light = new THREE.PointLight(lightBase, 10, 17, 2);
  light.position.set(0, 4.2, 0);
  light.castShadow = false;
  object.add(light);

  // ── garland bulbs ──
  const bulbPos: number[] = [];
  const bulbData: number[] = [];
  const bulbCol: number[] = [];
  const outward: number[] = [];
  {
    const TURNS = 5.2;
    const spacing = 0.4 / Math.sqrt(Math.max(0.3, q.density));
    const pal = ['#ffd9a3', '#ffd9a3', '#ffd9a3', '#ffb347', '#ffcf6b', '#ff6a55', '#ffd9a3', '#ffb347'].map((c) => lin(c));
    const p = new THREE.Vector3();
    const last = new THREE.Vector3();
    let hasLast = false;
    let acc = 0;
    const steps = 2400;
    for (let i = 0; i <= steps; i++) {
      const u = i / steps;
      const y = lerp(1.05, 9.1, u);
      const th = 0.4 + u * TURNS * TAU;
      const sr = surfaceR(y, th);
      const rr = sr + 0.05;
      p.set(Math.sin(th) * rr, y, Math.cos(th) * rr);
      if (hasLast) acc += p.distanceTo(last);
      hasLast = true;
      last.copy(p);
      if (acc < spacing || sr <= 0) continue;
      acc = 0;
      // hidden under an overhanging rim, or in the way of an ornament?
      let hidden = false;
      for (const t of TIERS) {
        const ry = upperY(t, 1, lobeAt(t, th));
        if (ry > y && ry < y + 0.24 && upperR(t, 1, lobeMul(t, th)) > rr + 0.08) hidden = true;
      }
      for (const c of slotCenters) if (c.distanceToSquared(p) < 0.4 * 0.4) hidden = true;
      if (hidden) continue;
      bulbPos.push(p.x, p.y, p.z);
      outward.push(Math.sin(th), 0, Math.cos(th));
      const c = pal[Math.floor(rnd() * pal.length)];
      bulbCol.push(c.r, c.g, c.b);
      bulbData.push(u, rnd(), 0.06 + rnd() * 0.9, 0.9 + rnd() * 0.25);
    }
  }
  const bulbCount = bulbPos.length / 3;
  const glassGeo = new THREE.SphereGeometry(0.062, seg(10, d, 7), seg(8, d, 6));
  glassGeo.scale(1, 1.3, 1);
  glassGeo.setAttribute('aGlass', new THREE.BufferAttribute(new Float32Array(glassGeo.getAttribute('position').count).fill(1), 1));
  const socketGeo = new THREE.CylinderGeometry(0.032, 0.036, 0.06, 8);
  socketGeo.translate(0, 0.095, 0);
  socketGeo.setAttribute('aGlass', new THREE.BufferAttribute(new Float32Array(socketGeo.getAttribute('position').count), 1));
  const bulbGeoBase = mergeSimple([glassGeo, socketGeo]);
  const bulbGeo = new THREE.InstancedBufferGeometry();
  bulbGeo.setAttribute('position', bulbGeoBase.getAttribute('position'));
  bulbGeo.setAttribute('normal', bulbGeoBase.getAttribute('normal'));
  bulbGeo.setAttribute('aGlass', bulbGeoBase.getAttribute('aGlass'));
  bulbGeo.setIndex(bulbGeoBase.getIndex());
  bulbGeo.setAttribute('iOffset', new THREE.InstancedBufferAttribute(new Float32Array(bulbPos), 3));
  bulbGeo.setAttribute('iData', new THREE.InstancedBufferAttribute(new Float32Array(bulbData), 4));
  bulbGeo.setAttribute('iColor', new THREE.InstancedBufferAttribute(new Float32Array(bulbCol), 3));
  bulbGeo.instanceCount = bulbCount;
  bulbGeo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 5, 0), 6.5);
  const bulbUniforms = {
    uTime: { value: 0 },
    uLevel: { value: 0.6 },
    uCeleb: { value: 0 },
    uIntensity: { value: 2.4 },
  };
  const bulbMat = new THREE.ShaderMaterial({
    uniforms: bulbUniforms,
    vertexShader: BULB_VERT,
    fragmentShader: BULB_FRAG,
    fog: false,
  });
  const bulbs = new THREE.Mesh(bulbGeo, bulbMat);
  bulbs.name = 'tree-bulbs';
  object.add(bulbs);

  // soft halos around the bulbs (shares the bulb uniforms)
  const haloGeo = new THREE.BufferGeometry();
  const haloPos = new Float32Array(bulbPos.length);
  for (let i = 0; i < bulbCount; i++) {
    haloPos[i * 3] = bulbPos[i * 3] + outward[i * 3] * 0.05;
    haloPos[i * 3 + 1] = bulbPos[i * 3 + 1];
    haloPos[i * 3 + 2] = bulbPos[i * 3 + 2] + outward[i * 3 + 2] * 0.05;
  }
  haloGeo.setAttribute('position', new THREE.BufferAttribute(haloPos, 3));
  haloGeo.setAttribute('iData', new THREE.BufferAttribute(new Float32Array(bulbData), 4));
  haloGeo.setAttribute('iColor', new THREE.BufferAttribute(new Float32Array(bulbCol), 3));
  haloGeo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 5, 0), 6.5);
  const haloUniforms = {
    ...bulbUniforms,
    uScale: { value: 500 },
    uSize: { value: q.bloom ? 0.42 : 0.62 },
    uHalo: { value: q.bloom ? 0.22 : 0.42 },
  };
  const haloMat = new THREE.ShaderMaterial({
    uniforms: haloUniforms,
    vertexShader: HALO_VERT,
    fragmentShader: HALO_FRAG,
    transparent: true,
    depthWrite: false,
    blending: THREE.CustomBlending,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneFactor,
    fog: false,
  });
  const halos = new THREE.Points(haloGeo, haloMat);
  halos.name = 'tree-bulb-halos';
  halos.renderOrder = 4;
  const vp = new THREE.Vector4();
  halos.onBeforeRender = (renderer, _s, camera) => {
    renderer.getCurrentViewport(vp);
    haloUniforms.uScale.value = vp.w * 0.5 * camera.projectionMatrix.elements[5];
  };
  object.add(halos);

  // ── star topper ──
  const starGroup = new THREE.Group();
  starGroup.position.set(0, TIP_Y + 0.72, 0);
  object.add(starGroup);
  const sb = new GeoBuilder();
  const starBody = new THREE.ExtrudeGeometry(starShape(0.62, 0.27), {
    depth: 0.14,
    bevelEnabled: true,
    bevelThickness: 0.07,
    bevelSize: 0.06,
    bevelSegments: seg(4, d, 2),
    curveSegments: 1,
  });
  starBody.translate(0, 0, -0.07);
  sb.add(toCreasedNormals(starBody, 0.7), { color: '#ffd45e', rough: 0.28, metal: 0.55, emis: 1.25, rim: 0.3 });
  starBody.dispose();
  const starCore = new THREE.ExtrudeGeometry(starShape(0.28, 0.12), {
    depth: 0.26,
    bevelEnabled: true,
    bevelThickness: 0.04,
    bevelSize: 0.03,
    bevelSegments: 2,
    curveSegments: 1,
  });
  starCore.translate(0, 0, -0.13);
  sb.add(toCreasedNormals(starCore, 0.7), { color: '#fff3c4', rough: 0.2, metal: 0.2, emis: 3.6, rim: 0.2 });
  starCore.dispose();
  const starMat = createKitMaterial({ rim: 1 });
  const starEmissive = new THREE.Color('#ffb21f');
  starMat.emissive.copy(starEmissive).multiplyScalar(1.4);
  const star = new THREE.Mesh(sb.build(), starMat);
  star.name = 'tree-star';
  starGroup.add(star);
  const haloSpriteMat = new THREE.SpriteMaterial({
    map: getStarburstTexture(),
    color: new THREE.Color('#ffd27a').multiplyScalar(1.6),
    blending: THREE.AdditiveBlending,
    transparent: true,
    depthWrite: false,
    fog: false,
  });
  const starHalo = new THREE.Sprite(haloSpriteMat);
  starHalo.scale.setScalar(3.6);
  starHalo.renderOrder = 6;
  starGroup.add(starHalo);

  // ── sparkles ──
  const fx = new ParticlePool(Math.max(240, Math.round(700 * q.particles)), 'tree-fx');
  object.add(fx.points);

  // ── empty-slot hook rings ──
  const hookGeo = new THREE.TorusGeometry(0.075, 0.013, 6, 18);
  const hookBase = new THREE.Color('#ffd98a');
  const hookMat = new THREE.MeshBasicMaterial({ color: hookBase.clone().multiplyScalar(1.5), fog: false });
  const hooks = new THREE.InstancedMesh(hookGeo, hookMat, SLOT_COUNT);
  hooks.name = 'tree-hooks';
  hooks.frustumCulled = false;
  const hookMatrices: THREE.Matrix4[] = slots.map((s) =>
    new THREE.Matrix4().compose(
      new THREE.Vector3(0, -0.09, 0).add(s.anchor.position),
      new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), s.theta),
      new THREE.Vector3(1, 1, 1),
    ),
  );
  const zeroMatrix = new THREE.Matrix4().makeScale(0, 0, 0);
  for (let i = 0; i < SLOT_COUNT; i++) hooks.setMatrixAt(i, hookMatrices[i]);
  object.add(hooks);

  // ── highlight ring ──
  const hiMat = new THREE.SpriteMaterial({
    map: getRingTexture(),
    color: new THREE.Color('#ffe3a0').multiplyScalar(2.2),
    blending: THREE.AdditiveBlending,
    transparent: true,
    depthWrite: false,
    fog: false,
  });
  const highlight = new THREE.Sprite(hiMat);
  highlight.visible = false;
  highlight.renderOrder = 7;
  object.add(highlight);

  // ── state ──
  let festive = 0.6;
  let festiveTarget = 0.6;
  let highlighted: number | null = null;
  let lastHiSpark = 0;
  let celebT = -1;
  let lastCelebSpark = 0;
  let now = 0;
  const outgoing: Outgoing[] = [];
  const tmp = new THREE.Vector3();
  const tmp2 = new THREE.Vector3();
  const sphere = new THREE.Sphere(new THREE.Vector3(), PICK_RADIUS);
  const hueC = new THREE.Color();
  const gold = lin('#ffd76a');

  function sparkleAt(x: number, y: number, z: number, color: THREE.Color, n: number, speed = 2.4): void {
    const count = Math.max(4, Math.round(n * q.particles));
    for (let k = 0; k < count; k++) {
      const u = Math.random() * 2 - 1;
      const a = Math.random() * TAU;
      const rr = Math.sqrt(1 - u * u);
      const sp = speed * (0.4 + Math.random() * 0.8);
      const p = fx.begin();
      p.x = x;
      p.y = y;
      p.z = z;
      p.vx = Math.cos(a) * rr * sp;
      p.vy = u * sp + 0.6;
      p.vz = Math.sin(a) * rr * sp;
      p.drag = 2.8;
      p.gravity = 0.9;
      p.life = 0.55 + Math.random() * 0.6;
      const w = Math.random() < 0.35;
      p.r = (w ? 1 : color.r) * 4;
      p.g = (w ? 0.95 : color.g) * 4;
      p.b = (w ? 0.85 : color.b) * 4;
      p.size = 0.18 + Math.random() * 0.12;
      p.sizeEnd = 0.2;
      p.twinkle = 0.65;
      p.flash = 1.2;
      p.shape = SHAPE_SPARKLE;
      fx.commit();
    }
  }

  function setSlot(slotId: number, itemId: OrnamentId | null, animate = false): void {
    const s = slots[slotId];
    if (!s) return;
    if (s.itemId === itemId && (s.obj || itemId === null)) return;
    if (s.obj) {
      if (animate) outgoing.push({ obj: s.obj, anchor: s.anchor, t: 0 });
      else s.anchor.remove(s.obj);
      s.obj = null;
    }
    s.itemId = itemId;
    if (itemId) {
      const o = createOrnament(itemId, q);
      s.anchor.add(o);
      s.obj = o;
      s.dropT = animate ? 0 : -1;
      s.landed = !animate;
      if (animate) {
        o.position.y = 1.4;
        o.scale.setScalar(0.75);
      }
      hooks.setMatrixAt(slotId, zeroMatrix);
    } else {
      hooks.setMatrixAt(slotId, hookMatrices[slotId]);
    }
    hooks.instanceMatrix.needsUpdate = true;
  }

  function highlightSlot(slotId: number | null): void {
    highlighted = slotId !== null && slotId >= 0 && slotId < SLOT_COUNT ? slotId : null;
    highlight.visible = highlighted !== null;
    if (highlighted !== null) {
      const s = slots[highlighted];
      const c = slotCenters[highlighted];
      highlight.position.set(c.x + Math.sin(s.theta) * 0.22, c.y, c.z + Math.cos(s.theta) * 0.22);
    }
  }

  function pickSlot(raycaster: THREE.Raycaster): number | null {
    object.updateWorldMatrix(true, false);
    const ray = raycaster.ray;
    let best: number | null = null;
    let bestD = Infinity;
    for (let i = 0; i < SLOT_COUNT; i++) {
      const s = slots[i];
      sphere.center.copy(slotCenters[i]).applyMatrix4(object.matrixWorld);
      // ignore slots on the far side of the trunk
      tmp2.set(Math.sin(s.theta), 0, Math.cos(s.theta)).transformDirection(object.matrixWorld);
      if (tmp2.dot(ray.direction) > 0.55) continue;
      if (!ray.intersectSphere(sphere, tmp)) continue;
      const dd = tmp.distanceTo(ray.origin);
      if (dd < bestD && dd >= raycaster.near && dd <= raycaster.far) {
        bestD = dd;
        best = i;
      }
    }
    return best;
  }

  function setFestiveLevel(level: number): void {
    festiveTarget = clamp(level, 0, 1);
  }

  function celebrate(): void {
    celebT = 0;
  }

  function update(dt: number, elapsed: number): void {
    now = elapsed;
    fx.update(elapsed);
    const tw = elapsed % TIME_WRAP;
    festive = damp(festive, festiveTarget, 2.2, dt);

    let celeb = 0;
    if (celebT >= 0) {
      celebT += dt;
      const D = 4.5;
      celeb = smoothstep(0, 0.25, celebT) * (1 - smoothstep(D - 0.8, D, celebT));
      if (celebT > D) celebT = -1;
      if (celeb > 0.2 && now - lastCelebSpark > 0.09) {
        lastCelebSpark = now;
        const th = Math.random() * TAU;
        const y = 1.2 + Math.random() * 7.8;
        const r = surfaceR(y, th) + 0.15;
        hueC.setHSL(Math.random(), 0.85, 0.6);
        sparkleAt(Math.sin(th) * r, y, Math.cos(th) * r, hueC, 10, 2.8);
      }
    }
    bulbUniforms.uTime.value = tw;
    bulbUniforms.uLevel.value = lerp(0.32, 1.02, festive);
    bulbUniforms.uCeleb.value = celeb;
    bulbUniforms.uIntensity.value = lerp(1.7, 3.0, festive) * (1 + celeb * 0.4);
    foliageMat.userData.kitTime.value = tw;

    // star: slow spin, breathing glow, flashes when celebrating
    star.rotation.y = elapsed * 0.45;
    const starGlow = lerp(0.9, 2.0, festive) * (1 + 0.12 * Math.sin(elapsed * 2.2)) + celeb * 2.5 * (0.6 + 0.4 * Math.sin(elapsed * 12));
    starMat.emissive.copy(starEmissive).multiplyScalar(starGlow);
    haloSpriteMat.rotation = elapsed * 0.12;
    starHalo.scale.setScalar(3.2 + festive + celeb * 1.6 + 0.2 * Math.sin(elapsed * 1.7));
    haloSpriteMat.opacity = 0.55 + 0.45 * festive;

    // the one real light
    light.intensity = lerp(6, 13, festive) * (1 + 0.06 * Math.sin(elapsed * 3.1)) + celeb * 8;
    if (celeb > 0) {
      hueC.setHSL(fract(elapsed * 0.35), 0.8, 0.6);
      light.color.copy(lightBase).lerp(hueC, celeb * 0.7);
    } else {
      light.color.copy(lightBase);
    }
    poolMat.opacity = 0.75 + 0.25 * festive;

    hookMat.color.copy(hookBase).multiplyScalar(1.1 + 0.5 * (0.5 + 0.5 * Math.sin(elapsed * 2.4)));

    // ornaments: drop-in bounce, gentle sway
    for (let i = 0; i < SLOT_COUNT; i++) {
      const s = slots[i];
      const o = s.obj;
      if (!o) continue;
      let y = 0;
      let sc = 1;
      if (s.dropT >= 0) {
        s.dropT += dt;
        const t = s.dropT;
        const fall = 0.42;
        if (t < fall) {
          const k = t / fall;
          y = 1.4 * (1 - k * k);
          sc = 0.75 + 0.25 * k;
        } else {
          if (!s.landed) {
            s.landed = true;
            s.swing = 0.35;
            const c = slotCenters[i];
            sparkleAt(c.x, c.y, c.z, gold, 22, 2.6);
          }
          const tb = t - fall;
          y = -0.1 * Math.exp(-tb * 6.5) * Math.sin(tb * 17);
          sc = 1 + 0.12 * Math.exp(-tb * 7) * Math.sin(tb * 15);
          if (tb > 1.6) s.dropT = -1;
        }
      }
      s.swing *= Math.exp(-dt * 1.6);
      o.position.y = y;
      o.scale.setScalar(sc);
      o.rotation.z = 0.045 * Math.sin(elapsed * 1.25 + s.phase) + s.swing * Math.sin(elapsed * 5.2 + s.phase);
      o.rotation.x = 0.03 * Math.sin(elapsed * 1.05 + s.phase * 1.7) + s.swing * 0.5 * Math.cos(elapsed * 4.4 + s.phase);
    }
    for (let k = outgoing.length - 1; k >= 0; k--) {
      const g = outgoing[k];
      g.t += dt;
      g.obj.scale.setScalar(Math.max(0.001, 1 - smoothstep(0, 0.28, g.t)));
      if (g.t >= 0.28) {
        g.anchor.remove(g.obj);
        outgoing.splice(k, 1);
      }
    }

    // highlight pulse + orbiting sparkles
    if (highlighted !== null) {
      const pulse = 0.5 + 0.5 * Math.sin(elapsed * 4.2);
      highlight.scale.setScalar(1.05 + 0.18 * pulse);
      hiMat.opacity = 0.65 + 0.35 * pulse;
      if (now - lastHiSpark > 0.16) {
        lastHiSpark = now;
        const s = slots[highlighted];
        const a = Math.random() * TAU;
        const side = Math.cos(a) * 0.5;
        const p = fx.begin();
        p.x = highlight.position.x + Math.cos(s.theta) * side;
        p.y = highlight.position.y + Math.sin(a) * 0.5;
        p.z = highlight.position.z - Math.sin(s.theta) * side;
        p.vy = 0.35;
        p.life = 0.8;
        p.r = 3.6;
        p.g = 3.0;
        p.b = 1.6;
        p.size = 0.2;
        p.sizeEnd = 0.1;
        p.twinkle = 0.6;
        p.shape = SHAPE_SPARKLE;
        fx.commit();
      }
    }
  }

  function dispose(): void {
    for (const s of slots) if (s.obj) s.anchor.remove(s.obj);
    for (const g of outgoing) g.anchor.remove(g.obj);
    outgoing.length = 0;
    foliage.geometry.dispose();
    foliageMat.dispose();
    base.geometry.dispose();
    pool.geometry.dispose();
    poolMat.dispose();
    bulbGeoBase.dispose();
    bulbGeo.dispose();
    bulbMat.dispose();
    haloGeo.dispose();
    haloMat.dispose();
    star.geometry.dispose();
    starMat.dispose();
    haloSpriteMat.dispose();
    hookGeo.dispose();
    hookMat.dispose();
    hooks.dispose();
    hiMat.dispose();
    fx.dispose();
    light.dispose();
  }

  object.updateMatrixWorld(true);
  return { object, update, dispose, slotAnchors, setSlot, highlightSlot, pickSlot, setFestiveLevel, celebrate };
}

/** Local-space centre of a hung ornament (pick hotspot / sparkle origin). */
function slotCenterOf(s: { anchor: THREE.Object3D; theta: number }, out: THREE.Vector3): THREE.Vector3 {
  return out.set(Math.sin(s.theta) * 0.04, -ORN_CENTER, Math.cos(s.theta) * 0.04).add(s.anchor.position);
}

/** Merge simple geometries that share the same attribute set (inputs are disposed). */
function mergeSimple(list: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const names = Object.keys(list[0].attributes);
  const out = new THREE.BufferGeometry();
  let total = 0;
  for (const g of list) total += g.getAttribute('position').count;
  for (const name of names) {
    const size = list[0].getAttribute(name).itemSize;
    const arr = new Float32Array(total * size);
    let off = 0;
    for (const g of list) {
      const a = g.getAttribute(name);
      for (let i = 0; i < a.count; i++) for (let c = 0; c < size; c++) arr[(off + i) * size + c] = a.getComponent(i, c);
      off += a.count;
    }
    out.setAttribute(name, new THREE.BufferAttribute(arr, size));
  }
  const idx: number[] = [];
  let base = 0;
  for (const g of list) {
    const ix = g.getIndex();
    const n = g.getAttribute('position').count;
    if (ix) for (let i = 0; i < ix.count; i++) idx.push(base + ix.getX(i));
    else for (let i = 0; i < n; i++) idx.push(base + i);
    base += n;
    g.dispose();
  }
  out.setIndex(idx);
  return out;
}
