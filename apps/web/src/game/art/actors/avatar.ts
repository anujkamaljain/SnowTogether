/**
 * Chibi-realistic winter kid (~1.55 m incl. hat), procedural and fully animated.
 *
 * The whole character (parka, fur trims, head, face, hair, hat, scarf, mittens,
 * pants, boots) is ONE SkinnedMesh: every part is merged with per-vertex colour,
 * per-vertex PBR and two-bone skin weights, drawn with one shared kit material
 * (fabric detail normal map + cavity AO + fuzzy rim). Geometry is cached per preset
 * and shared by every avatar wearing it; each avatar owns its 24-bone skeleton.
 *
 * Draw calls per avatar: body 1 + blob shadow 1 (+ team ring 1).
 * Origin at the feet, forward = local +Z, left = +X.
 *
 * Animation is procedural: idle (breathing, weight shift, look-around, blinks),
 * walk/run gait blended continuously by speed, emotes (2 s, blended in/out with
 * upper-body masking while moving), a celebration loop, and spring-driven
 * secondary motion (scarf tails, hat tip / pom, ear-flap ties).
 */
import * as THREE from 'three';
import type { AvatarPreset, EmoteId } from '@snowtogether/shared';
import type { ArtHandle, QualitySettings } from '../common';
import {
  FABRIC,
  GeoBuilder,
  TAU,
  clamp,
  createKitMaterial,
  curveOf,
  damp,
  displace,
  ellipsoid,
  fabricUV,
  fabricV,
  getBlobShadowTexture,
  getFabricAtlas,
  getRingTexture,
  lathe,
  lerp,
  mat,
  roundedBox,
  seg,
  smoothstep,
  tube,
  type PartSpec,
  type SkinSample,
} from './kit';

export interface AvatarHandle extends ArtHandle<THREE.Group> {
  /** Ground speed in m/s (0 idle, ~2.6 walk, ~6.2 run). */
  setMotion(speed: number): void;
  playEmote(emote: EmoteId): void;
  setTeamColor(color: string | null): void;
  setCelebrating(on: boolean): void;
  setPreset(preset: AvatarPreset): void;
  /** Fired at each foot plant while walking/running. `worldPos` is reused — copy it. */
  onFootstep: ((side: 'L' | 'R', worldPos: THREE.Vector3) => void) | null;
  /** Follows the top of the head/hat (+0.28 m) — for name tags & bubbles. */
  readonly headAnchor: THREE.Object3D;
}

// ── skeleton ────────────────────────────────────────────────────────────────

const B = {
  root: 0,
  hips: 1,
  spine: 2,
  chest: 3,
  head: 4,
  hatTip: 5,
  tieL: 6,
  tieR: 7,
  eyes: 8,
  mouth: 9,
  upperArmL: 10,
  foreArmL: 11,
  upperArmR: 12,
  foreArmR: 13,
  thighL: 14,
  shinL: 15,
  footL: 16,
  thighR: 17,
  shinR: 18,
  footR: 19,
  scarfA1: 20,
  scarfA2: 21,
  scarfB1: 22,
  scarfB2: 23,
} as const;
const BONE_COUNT = 24;

const PARENT = [-1, 0, 1, 2, 3, 4, 4, 4, 4, 4, 3, 10, 3, 12, 1, 14, 15, 1, 17, 18, 3, 20, 3, 22];

const SHOULDER_X = 0.235;
const SHOULDER_Y = 0.885;
const SHOULDER_Z = -0.01;
const ARM_ABD = 0.38; // bind-pose abduction (A-pose) so sleeves clear the puffy body
const UPPER_LEN = 0.19;
const FORE_LEN = 0.165;
const HIP_X = 0.1;
const HEAD_C = new THREE.Vector3(0, 1.19, 0.01);
const HEAD_R = 0.2;
const HEAD_SY = 0.95;
const HEAD_SZ = 0.97;

function armDir(side: number, out = new THREE.Vector3()): THREE.Vector3 {
  return out.set(side * Math.sin(ARM_ABD), -Math.cos(ARM_ABD), 0);
}

const REST: THREE.Vector3[] = (() => {
  const r: THREE.Vector3[] = [];
  const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
  r[B.root] = v(0, 0, 0);
  r[B.hips] = v(0, 0.5, 0);
  r[B.spine] = v(0, 0.64, 0);
  r[B.chest] = v(0, 0.8, 0);
  r[B.head] = v(0, 1.0, 0);
  r[B.hatTip] = v(0, 1.36, -0.03);
  r[B.tieL] = v(0.205, 1.05, 0);
  r[B.tieR] = v(-0.205, 1.05, 0);
  r[B.eyes] = v(0, 1.17, 0.18);
  r[B.mouth] = v(0, 1.09, 0.174);
  for (const side of [1, -1]) {
    const ua = side > 0 ? B.upperArmL : B.upperArmR;
    const fa = side > 0 ? B.foreArmL : B.foreArmR;
    r[ua] = v(side * SHOULDER_X, SHOULDER_Y, SHOULDER_Z);
    r[fa] = r[ua].clone().addScaledVector(armDir(side), UPPER_LEN);
    const th = side > 0 ? B.thighL : B.thighR;
    r[th] = v(side * HIP_X, 0.47, 0);
    r[th + 1] = v(side * HIP_X, 0.27, 0.005);
    r[th + 2] = v(side * HIP_X, 0.095, 0);
  }
  r[B.scarfA1] = v(0.055, 0.965, 0.15);
  r[B.scarfA2] = v(0.068, 0.83, 0.232);
  r[B.scarfB1] = v(0.098, 0.958, 0.135);
  r[B.scarfB2] = v(0.112, 0.84, 0.222);
  return r;
})();

// ── geometry (cached per preset) ────────────────────────────────────────────

interface AvatarGeo {
  geometry: THREE.BufferGeometry;
  /** top of the head / hat in bind pose */
  top: number;
}

const geoCache = new Map<string, AvatarGeo>();
let sharedMaterial: THREE.MeshStandardMaterial | null = null;
let blobGeo: THREE.PlaneGeometry | null = null;
let blobMat: THREE.MeshBasicMaterial | null = null;
let ringGeo: THREE.PlaneGeometry | null = null;
const ringMats = new Map<string, THREE.MeshBasicMaterial>();

function getAvatarMaterial(): THREE.MeshStandardMaterial {
  if (!sharedMaterial) {
    sharedMaterial = createKitMaterial({ normalMap: getFabricAtlas(), normalScale: 1, ao: 0.75, rim: 1 });
    sharedMaterial.name = 'avatar-kit';
  }
  return sharedMaterial;
}

const flatUV = (_u: number, _v: number, out: THREE.Vector2) => out.set(0.5, fabricV(FABRIC.flat, 0.5));

/** lumpy pseudo-noise in [-1, 1] */
function lump(x: number, y: number, z: number): number {
  return Math.sin(x * 1.7 + y * 3.1) * Math.sin(y * 2.3 + z * 1.3 + 0.7) * Math.sin(z * 2.9 + x * 0.7 + 1.3);
}
function fluff<T extends THREE.BufferGeometry>(geo: T, amp: number, freq: number): T {
  displace(geo, (p) => amp * (0.35 + 0.65 * lump(p.x * freq, p.y * freq, p.z * freq)));
  return geo;
}

/** Hat-space → head transform: tilt about X, head ellipsoid scale, move to head centre. */
function onHead(geo: THREE.BufferGeometry, tilt: number, roll = 0): THREE.BufferGeometry {
  geo.rotateX(tilt);
  if (roll) geo.rotateZ(roll);
  geo.scale(1, HEAD_SY, HEAD_SZ);
  geo.translate(HEAD_C.x, HEAD_C.y, HEAD_C.z);
  return geo;
}
function onHeadPoint(x: number, y: number, z: number, tilt: number, roll = 0): THREE.Vector3 {
  const v = new THREE.Vector3(x, y, z).applyEuler(new THREE.Euler(tilt, 0, 0));
  if (roll) v.applyEuler(new THREE.Euler(0, 0, roll));
  return v.multiply(new THREE.Vector3(1, HEAD_SY, HEAD_SZ)).add(HEAD_C);
}
/** z of the head surface at (x, y). */
function faceZ(x: number, y: number): number {
  const k = 1 - (x / HEAD_R) ** 2 - ((y - HEAD_C.y) / (HEAD_R * HEAD_SY)) ** 2;
  return HEAD_C.z + HEAD_R * HEAD_SZ * Math.sqrt(Math.max(0, k));
}

function luminance(c: THREE.Color): number {
  return 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
}

const PARKA_PROFILE: [number, number][] = [
  [0.238, 0.345],
  [0.252, 0.38],
  [0.262, 0.44],
  [0.266, 0.52],
  [0.266, 0.6],
  [0.262, 0.68],
  [0.252, 0.76],
  [0.235, 0.83],
  [0.205, 0.885],
  [0.16, 0.93],
  [0.115, 0.965],
  [0.088, 0.99],
];
const BODY_SX = 0.95;
const BODY_SZ = 0.85;
function parkaR(y: number): number {
  const P = PARKA_PROFILE;
  if (y <= P[0][1]) return P[0][0];
  for (let i = 1; i < P.length; i++) {
    if (y <= P[i][1]) {
      const t = (y - P[i - 1][1]) / (P[i][1] - P[i - 1][1]);
      return lerp(P[i - 1][0], P[i][0], t);
    }
  }
  return P[P.length - 1][0];
}

function buildAvatarGeometry(p: AvatarPreset, d: number): AvatarGeo {
  const g = new GeoBuilder(true);
  const C = (hex: string) => new THREE.Color(hex);
  const parka = C(p.parka);
  const trim = C(p.trim);
  const hatC = C(p.hatColor);
  const scarf = C(p.scarf);
  const skin = C(p.skin);
  const hair = C(p.hair);
  const blush = C('#ff6f73');
  const hat = p.hat;

  // ── skin-weight helpers ──
  const bodySkin = (q: THREE.Vector3, o: SkinSample) => {
    const y = q.y;
    if (y < 0.56) {
      o.i0 = B.hips;
      o.i1 = q.x >= 0 ? B.thighL : B.thighR;
      o.w1 = 0.4 * smoothstep(0.47, 0.36, y) * smoothstep(0.03, 0.12, Math.abs(q.x)) * smoothstep(-0.05, 0.12, q.z);
    } else if (y < 0.7) {
      o.i0 = B.hips;
      o.i1 = B.spine;
      o.w1 = smoothstep(0.56, 0.7, y);
    } else if (y < 0.78) {
      o.i0 = B.spine;
      o.i1 = B.spine;
      o.w1 = 0;
    } else {
      o.i0 = B.spine;
      o.i1 = B.chest;
      o.w1 = smoothstep(0.78, 0.86, y);
    }
  };
  const blendY = (lo: number, hi: number, y0: number, y1: number) => (q: THREE.Vector3, o: SkinSample) => {
    o.i0 = lo;
    o.i1 = hi;
    o.w1 = smoothstep(y0, y1, q.y);
  };
  const armSkin = (side: number) => {
    const ua = side > 0 ? B.upperArmL : B.upperArmR;
    const s = REST[ua];
    const dir = armDir(side);
    return (q: THREE.Vector3, o: SkinSample) => {
      const t = (q.x - s.x) * dir.x + (q.y - s.y) * dir.y + (q.z - s.z) * dir.z;
      o.i0 = ua;
      o.i1 = ua + 1;
      o.w1 = smoothstep(UPPER_LEN - 0.035, UPPER_LEN + 0.025, t);
    };
  };
  const legSkin = (side: number) => {
    const th = side > 0 ? B.thighL : B.thighR;
    return (q: THREE.Vector3, o: SkinSample) => {
      o.i0 = th;
      o.i1 = th + 1;
      o.w1 = smoothstep(0.31, 0.23, q.y);
    };
  };

  const R = seg(30, d, 14);

  // ── parka body: quilted lathe ──
  {
    const body = lathe(PARKA_PROFILE, R, seg(26, d, 14));
    const pos = body.getAttribute('position');
    const uv = body.getAttribute('uv');
    for (let i = 0; i < pos.count; i++) uv.setY(i, (pos.getY(i) - 0.345) / (0.99 - 0.345));
    body.scale(BODY_SX, 1, BODY_SZ);
    g.add(body, {
      color: (q, _n, out) => out.copy(parka).multiplyScalar(0.84 + 0.16 * smoothstep(0.34, 0.75, q.y)),
      rough: 0.48,
      rim: 0.65,
      uv: fabricUV(FABRIC.quilt, 4),
      skin: bodySkin,
    });
    // dark inner cap so the open hem never shows the background
    const cap = new THREE.CircleGeometry(0.25, R);
    cap.rotateX(Math.PI / 2);
    cap.scale(BODY_SX, 1, BODY_SZ);
    cap.translate(0, 0.43, 0);
    g.add(cap, { color: parka.clone().multiplyScalar(0.25), rough: 0.9, rim: 0, uv: flatUV, skin: B.hips });
    // front placket + zipper following the silhouette
    const zpts: THREE.Vector3[] = [];
    for (let y = 0.37; y <= 0.965; y += 0.035) zpts.push(new THREE.Vector3(0, y, parkaR(y) * BODY_SZ + 0.002));
    const zc = new THREE.CatmullRomCurve3(zpts);
    const up = new THREE.Vector3(0, 0, 1);
    g.add(tube(zc, { radius: 0.019, aspect: 0.22, radial: 6, segments: seg(18, d, 10), up }), {
      color: parka.clone().multiplyScalar(0.72),
      rough: 0.55,
      rim: 0.5,
      uv: fabricUV(FABRIC.quilt, 1, 1, true),
      skin: bodySkin,
    });
    g.add(tube(zc, { radius: 0.0055, aspect: 1.2, radial: 5, segments: seg(18, d, 10), up }), {
      color: '#c9ced6',
      rough: 0.3,
      metal: 0.85,
      rim: 0.2,
      uv: flatUV,
      skin: bodySkin,
    });
    // zipper pull
    g.add(roundedBox(0.016, 0.03, 0.008, 1, 0.004), { color: '#d9dde4', rough: 0.25, metal: 0.9, uv: flatUV, skin: B.chest }, mat(0, 0.9, parkaR(0.9) * BODY_SZ + 0.012));
  }

  // ── hem fur trim ──
  {
    const hem = new THREE.TorusGeometry(0.24, 0.036, seg(8, d, 5), seg(44, d, 22));
    hem.rotateX(Math.PI / 2);
    fluff(hem, 0.011, 70);
    hem.scale(BODY_SX, 1, BODY_SZ);
    hem.translate(0, 0.352, 0);
    g.add(hem, {
      color: (q, _n, out) => out.copy(trim).multiplyScalar(0.88 + 0.12 * lump(q.x * 90, q.y * 90, q.z * 90)),
      rough: 0.95,
      rim: 1.4,
      uv: fabricUV(FABRIC.fur, 10),
      skin: bodySkin,
    });
  }

  // ── hood (down) with fur trim ──
  {
    const hood = curveOf([
      [0.125, 0.975, 0.06],
      [0.152, 0.995, -0.05],
      [0.095, 1.02, -0.145],
      [0, 1.03, -0.172],
      [-0.095, 1.02, -0.145],
      [-0.152, 0.995, -0.05],
      [-0.125, 0.975, 0.06],
    ]);
    g.add(
      tube(hood, {
        radius: (t) => 0.032 + 0.048 * Math.sin(Math.PI * t),
        aspect: 1.25,
        radial: seg(10, d, 6),
        segments: seg(22, d, 12),
        up: new THREE.Vector3(0, 1, 0),
        capStart: true,
        capEnd: true,
      }),
      { color: parka.clone().multiplyScalar(0.92), rough: 0.5, rim: 0.65, uv: fabricUV(FABRIC.quilt, 3, 1, true), skin: B.chest },
    );
    const furCurve = curveOf([
      [0.13, 1.0, 0.065],
      [0.158, 1.03, -0.045],
      [0.1, 1.075, -0.14],
      [0, 1.09, -0.165],
      [-0.1, 1.075, -0.14],
      [-0.158, 1.03, -0.045],
      [-0.13, 1.0, 0.065],
    ]);
    const fur = tube(furCurve, {
      radius: (t) => 0.026 + 0.012 * Math.sin(Math.PI * t),
      radial: seg(9, d, 6),
      segments: seg(26, d, 14),
      capStart: true,
      capEnd: true,
    });
    fluff(fur, 0.01, 80);
    g.add(fur, {
      color: (q, _n, out) => out.copy(trim).multiplyScalar(0.88 + 0.12 * lump(q.x * 90, q.y * 90, q.z * 90)),
      rough: 0.95,
      rim: 1.4,
      uv: fabricUV(FABRIC.fur, 6, 1, true),
      skin: B.chest,
    });
  }

  // ── arms: quilted sleeves, shoulder puffs, mittens ──
  for (const side of [1, -1]) {
    const ua = side > 0 ? B.upperArmL : B.upperArmR;
    const fa = ua + 1;
    const S = REST[ua];
    const D = armDir(side);
    const a0 = S.clone().addScaledVector(D, -0.02);
    const a1 = S.clone().addScaledVector(D, UPPER_LEN + FORE_LEN - 0.012);
    const sleeve = tube(new THREE.LineCurve3(a0, a1), {
      radius: (t) => lerp(0.074, 0.06, t) * (1 + 0.045 * Math.cos(TAU * (5 * t - 0.5))),
      radial: seg(12, d, 8),
      segments: seg(18, d, 10),
    });
    g.add(sleeve, { color: parka, rough: 0.48, rim: 0.65, uv: fabricUV(FABRIC.quilt, 3, 1, true), skin: armSkin(side) });
    g.add(
      new THREE.SphereGeometry(0.079, seg(14, d, 8), seg(10, d, 6)),
      { color: parka, rough: 0.48, rim: 0.65, uv: fabricUV(FABRIC.quilt, 2), skin: ua },
      mat(S.x + D.x * 0.012, S.y + D.y * 0.012, S.z),
    );
    // mitten (local frame: -Y along the arm, +Z forward, inner side = -side·X)
    const H = S.clone().addScaledVector(D, UPPER_LEN + FORE_LEN + 0.045);
    const rz = side * ARM_ABD;
    const hand = new THREE.Matrix4();
    const at = (x: number, y: number, z: number, rx = 0, ry = 0, rzz = 0) =>
      hand.copy(mat(H.x, H.y, H.z, 0, 0, rz)).multiply(mat(x, y, z, rx, ry, rzz));
    const mit: PartSpec = { color: p.mittens, rough: 0.9, rim: 1.1, uv: fabricUV(FABRIC.knit, 3), skin: fa };
    g.add(ellipsoid(0.046, 0.06, 0.041, seg(14, d, 8), seg(10, d, 6)), mit, at(0, -0.012, 0.004));
    g.add(ellipsoid(0.017, 0.029, 0.018, seg(8, d, 6), seg(6, d, 4)), mit, at(-side * 0.03, 0.004, 0.03, 0.55, 0, side * 0.35));
    g.add(new THREE.CylinderGeometry(0.058, 0.055, 0.05, seg(12, d, 8), 1, true), { ...mit, uv: fabricUV(FABRIC.knit, 4) }, at(0, 0.045, 0));
  }

  // ── legs (pants) ──
  for (const side of [1, -1]) {
    // (lathe profiles run bottom → top so faces point outward)
    const leg = lathe(
      [
        [0.061, 0.16],
        [0.063, 0.22],
        [0.064, 0.27],
        [0.068, 0.32],
        [0.074, 0.42],
        [0.074, 0.5],
      ],
      seg(14, d, 8),
      seg(16, d, 9),
    );
    leg.translate(side * HIP_X, 0, 0);
    g.add(leg, { color: p.pants, rough: 0.82, rim: 0.4, uv: fabricUV(FABRIC.grain, 3), skin: legSkin(side) });
  }

  // ── snow boots ──
  for (const side of [1, -1]) {
    const th = side > 0 ? B.thighL : B.thighR;
    const x = side * HIP_X;
    const bootC = C(p.boots);
    const shaft = lathe(
      [
        [0.077, 0.09],
        [0.075, 0.15],
        [0.073, 0.215],
      ],
      seg(14, d, 8),
      4,
    );
    shaft.translate(x, 0, 0.004);
    g.add(shaft, { color: bootC, rough: 0.55, rim: 0.3, uv: fabricUV(FABRIC.grain, 2), skin: blendY(th + 2, th + 1, 0.1, 0.15) });
    g.add(roundedBox(0.132, 0.1, 0.235, 1, 0.045), { color: bootC, rough: 0.55, rim: 0.3, uv: flatUV, skin: th + 2 }, mat(x, 0.066, 0.032));
    g.add(roundedBox(0.144, 0.032, 0.25, 1, 0.014), { color: '#2a2421', rough: 0.92, rim: 0.1, uv: flatUV, skin: th + 2 }, mat(x, 0.016, 0.032));
    const cuff = new THREE.TorusGeometry(0.077, 0.024, seg(7, d, 5), seg(20, d, 12));
    cuff.rotateX(Math.PI / 2);
    fluff(cuff, 0.007, 90);
    cuff.translate(x, 0.21, 0.004);
    g.add(cuff, { color: trim, rough: 0.95, rim: 1.4, uv: fabricUV(FABRIC.fur, 4), skin: th + 1 });
  }

  // ── neck + head ──
  g.add(new THREE.CylinderGeometry(0.058, 0.062, 0.12, seg(12, d, 8), 2, true), {
    color: skin.clone().multiplyScalar(0.85),
    rough: 0.6,
    rim: 0.3,
    uv: flatUV,
    skin: blendY(B.chest, B.head, 0.97, 1.03),
  }, mat(0, 1.0, 0));
  {
    const head = new THREE.SphereGeometry(HEAD_R, seg(32, d, 16), seg(24, d, 12));
    head.scale(1, HEAD_SY, HEAD_SZ);
    head.translate(HEAD_C.x, HEAD_C.y, HEAD_C.z);
    const cheekL = new THREE.Vector3(0.105, 1.13, 0.163);
    const cheekR = new THREE.Vector3(-0.105, 1.13, 0.163);
    g.add(head, {
      color: (q, _n, out) => {
        const b = Math.exp(-q.distanceToSquared(cheekL) / 0.0018) + Math.exp(-q.distanceToSquared(cheekR) / 0.0018);
        out.copy(skin).lerp(blush, 0.42 * b);
        out.multiplyScalar(0.9 + 0.1 * smoothstep(1.02, 1.12, q.y));
      },
      rough: 0.55,
      rim: 0.45,
      uv: flatUV,
      skin: B.head,
    });
  }
  // ears (hidden under ear flaps / muffs)
  if (hat !== 'earflap' && hat !== 'earmuffs') {
    for (const side of [1, -1]) {
      g.add(
        ellipsoid(0.026, 0.04, 0.03, seg(10, d, 6), seg(8, d, 5)),
        { color: (_q, _n, out) => out.copy(skin).lerp(blush, 0.18), rough: 0.55, rim: 0.5, uv: flatUV, skin: B.head },
        mat(side * 0.197, 1.165, 0.005, 0, side * 0.3, 0),
      );
    }
  }

  // ── face ──
  {
    const eyeY = 1.17;
    for (const side of [1, -1]) {
      const ex = side * 0.07;
      const ez = faceZ(ex, eyeY) - 0.006;
      const yaw = side * 0.37;
      g.add(ellipsoid(0.031, 0.041, 0.017, seg(14, d, 8), seg(10, d, 6)), { color: '#16110e', rough: 0.08, rim: 0, uv: flatUV, skin: B.eyes }, mat(ex, eyeY, ez, 0.1, yaw, 0));
      const hl = new THREE.Vector3(0.011, 0.016, 0.014).applyEuler(new THREE.Euler(0.1, yaw, 0));
      g.add(new THREE.SphereGeometry(0.0085, 8, 6), { color: '#ffffff', rough: 0.2, emis: 0.35, rim: 0, uv: flatUV, skin: B.eyes }, mat(ex + hl.x, eyeY + hl.y, ez + hl.z));
      // brows
      const brow = curveOf([
        [side * 0.045, 1.222, faceZ(0.045, 1.222) + 0.002],
        [side * 0.072, 1.232, faceZ(0.072, 1.232) + 0.002],
        [side * 0.1, 1.226, faceZ(0.1, 1.226) + 0.001],
      ]);
      g.add(
        tube(brow, { radius: (t) => 0.0085 - 0.003 * t, aspect: 0.6, radial: 5, segments: 6, capStart: true, capEnd: true }),
        { color: hair.clone().multiplyScalar(0.8), rough: 0.7, rim: 0.2, uv: flatUV, skin: B.head },
      );
    }
    // nose: cold & rosy (a shiny red one for the reindeer)
    const rudolph = hat === 'antlers';
    g.add(
      ellipsoid(0.022, 0.019, 0.02, seg(10, d, 6), seg(8, d, 5)),
      rudolph
        ? { color: '#d7263d', rough: 0.22, emis: 0.55, rim: 0.2, uv: flatUV, skin: B.head }
        : { color: (_q, _n, out) => out.copy(skin).lerp(blush, 0.35), rough: 0.5, rim: 0.4, uv: flatUV, skin: B.head },
      mat(0, 1.137, faceZ(0, 1.137) + 0.008),
    );
    // mouth: smile + dark interior (the mouth bone scales it open)
    const smile = curveOf([
      [-0.03, 1.096, faceZ(0.03, 1.096) + 0.001],
      [-0.012, 1.085, faceZ(0.012, 1.085) + 0.002],
      [0.012, 1.085, faceZ(0.012, 1.085) + 0.002],
      [0.03, 1.096, faceZ(0.03, 1.096) + 0.001],
    ]);
    g.add(tube(smile, { radius: 0.0055, radial: 5, segments: 8, capStart: true, capEnd: true }), {
      color: '#4a1d1d',
      rough: 0.6,
      rim: 0,
      uv: flatUV,
      skin: B.mouth,
    });
    g.add(ellipsoid(0.02, 0.006, 0.008, 10, 6), { color: '#3a0f12', rough: 0.7, rim: 0, uv: flatUV, skin: B.mouth }, mat(0, 1.088, faceZ(0, 1.088) - 0.004));
  }

  // ── hair: cap, fringe, top tuft ──
  {
    const capTilt = -0.72;
    const cap = new THREE.SphereGeometry(0.207, seg(28, d, 14), seg(14, d, 8), 0, TAU, 0, 1.78);
    onHead(cap, capTilt);
    const hairSpec: PartSpec = {
      color: (q, _n, out) => {
        const a = Math.atan2(q.x, q.z - HEAD_C.z);
        out.copy(hair).multiplyScalar(0.82 + 0.22 * (0.5 + 0.5 * Math.sin(a * 13 + q.y * 30)));
      },
      rough: 0.55,
      rim: 0.6,
      uv: fabricUV(FABRIC.grain, 2),
      skin: B.head,
    };
    g.add(cap, hairSpec);
    // fringe locks along the front hairline (peek out under hats)
    const locks = [-0.55, -0.2, 0.15, 0.48];
    for (let i = 0; i < locks.length; i++) {
      const az = locks[i];
      const polar = 1.12;
      const dir = new THREE.Vector3(Math.sin(polar) * Math.sin(az), Math.cos(polar), Math.sin(polar) * Math.cos(az));
      const pos = dir.clone().multiplyScalar(0.206).multiply(new THREE.Vector3(1, HEAD_SY, HEAD_SZ)).add(HEAD_C);
      g.add(ellipsoid(0.042, 0.026, 0.017, seg(10, d, 6), seg(7, d, 5)), hairSpec, mat(pos.x, pos.y - 0.008, pos.z, 0.5, az, -0.45 + i * 0.12, 1, 1, 1, 'YXZ'));
    }
    if (hat === 'earmuffs' || hat === 'antlers') {
      g.add(ellipsoid(0.026, 0.05, 0.018, 8, 6), hairSpec, mat(0.005, 1.4, 0.035, -0.75, 0, 0.35));
      g.add(ellipsoid(0.022, 0.042, 0.016, 8, 6), hairSpec, mat(-0.025, 1.395, 0.0, -0.4, 0, -0.55));
    }
  }

  // ── hats ──
  const knitDome = (rad: number, theta: number, tilt: number) => {
    const dome = new THREE.SphereGeometry(rad, seg(30, d, 14), seg(12, d, 6), 0, TAU, 0, theta);
    return onHead(dome, tilt);
  };
  if (hat === 'beanie') {
    const T = -0.22;
    const L = 1.38;
    g.add(knitDome(0.214, L, T), { color: hatC, rough: 0.92, rim: 1.1, uv: fabricUV(FABRIC.knit, 8), skin: B.head });
    const cuff = new THREE.SphereGeometry(0.226, seg(30, d, 14), 3, 0, TAU, L - 0.36, 0.36);
    g.add(onHead(cuff, T), { color: hatC.clone().multiplyScalar(0.9), rough: 0.92, rim: 1.1, uv: fabricUV(FABRIC.knit, 14), skin: B.head });
    const roll = new THREE.TorusGeometry(0.22 * Math.sin(L), 0.016, 6, seg(30, d, 14));
    roll.rotateX(Math.PI / 2);
    roll.translate(0, 0.22 * Math.cos(L), 0);
    g.add(onHead(roll, T), { color: hatC.clone().multiplyScalar(0.85), rough: 0.92, rim: 1.0, uv: fabricUV(FABRIC.knit, 16), skin: B.head });
    const pom = fluff(new THREE.SphereGeometry(0.062, seg(14, d, 8), seg(10, d, 6)), 0.012, 85);
    pom.translate(0, 0.214 + 0.042, 0);
    g.add(onHead(pom, T), {
      color: (q, _n, out) => out.copy(trim).multiplyScalar(0.88 + 0.12 * lump(q.x * 90, q.y * 90, q.z * 90)),
      rough: 0.95,
      rim: 1.5,
      uv: fabricUV(FABRIC.fur, 3),
      skin: B.hatTip,
    });
  } else if (hat === 'earflap') {
    const T = -0.1;
    const L = 1.4;
    g.add(knitDome(0.215, L, T), { color: hatC, rough: 0.6, rim: 0.7, uv: fabricUV(FABRIC.quilt, 4), skin: B.head });
    const brim = new THREE.SphereGeometry(0.232, seg(24, d, 12), 3, Math.PI / 2 - 1.25, 2.5, L - 0.42, 0.42);
    fluff(brim, 0.009, 80);
    g.add(onHead(brim, T), { color: trim, rough: 0.95, rim: 1.4, uv: fabricUV(FABRIC.fur, 5), skin: B.head });
    g.add(onHead(new THREE.SphereGeometry(0.022, 8, 6).translate(0, 0.214, 0), T), { color: hatC.clone().multiplyScalar(0.8), rough: 0.6, uv: flatUV, skin: B.head });
    for (const side of [1, -1]) {
      g.add(ellipsoid(0.036, 0.086, 0.072, seg(12, d, 8), seg(10, d, 6)), { color: hatC, rough: 0.6, rim: 0.7, uv: fabricUV(FABRIC.quilt, 2), skin: B.head }, mat(side * 0.216, 1.115, 0.0, 0, 0, side * 0.1));
      const lining = fluff(ellipsoid(0.03, 0.092, 0.078, seg(12, d, 8), seg(10, d, 6)), 0.006, 90);
      g.add(lining, { color: trim, rough: 0.95, rim: 1.4, uv: fabricUV(FABRIC.fur, 2), skin: B.head }, mat(side * 0.207, 1.112, 0.0, 0, 0, side * 0.1));
      const tie = curveOf([
        [side * 0.214, 1.04, 0.012],
        [side * 0.212, 0.99, 0.03],
        [side * 0.2, 0.93, 0.05],
      ]);
      const tieBone = side > 0 ? B.tieL : B.tieR;
      g.add(tube(tie, { radius: 0.0075, radial: 5, segments: 8, capEnd: true }), { color: hatC.clone().multiplyScalar(0.85), rough: 0.8, rim: 0.4, uv: flatUV, skin: tieBone });
      g.add(fluff(new THREE.SphereGeometry(0.022, 8, 6), 0.004, 120), { color: trim, rough: 0.95, rim: 1.4, uv: fabricUV(FABRIC.fur, 1), skin: tieBone }, mat(side * 0.2, 0.92, 0.052));
    }
  } else if (hat === 'earmuffs') {
    const band = new THREE.TorusGeometry(0.219, 0.013, 6, seg(28, d, 14), Math.PI);
    band.scale(1, HEAD_SY, 1);
    band.translate(HEAD_C.x, HEAD_C.y, HEAD_C.z - 0.02);
    g.add(band, { color: hatC.clone().multiplyScalar(0.75), rough: 0.35, metal: 0.2, rim: 0.4, uv: flatUV, skin: B.head });
    for (const side of [1, -1]) {
      const cup = fluff(ellipsoid(0.052, 0.072, 0.07, seg(16, d, 10), seg(12, d, 8)), 0.012, 75);
      g.add(cup, {
        color: (q, _n, out) => out.copy(hatC).multiplyScalar(0.88 + 0.12 * lump(q.x * 90, q.y * 90, q.z * 90)),
        rough: 0.95,
        rim: 1.5,
        uv: fabricUV(FABRIC.fur, 3),
        skin: B.head,
      }, mat(side * 0.222, 1.17, -0.012));
    }
  } else if (hat === 'santa') {
    const T = -0.25;
    const L = 1.32;
    g.add(knitDome(0.214, L, T), { color: hatC, rough: 0.8, rim: 1.3, uv: fabricUV(FABRIC.grain, 6), skin: B.head });
    const coneCurve = new THREE.CatmullRomCurve3(
      [
        [0, 0.12, 0],
        [0, 0.24, -0.012],
        [0, 0.33, -0.06],
        [-0.03, 0.38, -0.15],
        [-0.07, 0.36, -0.24],
        [-0.1, 0.3, -0.3],
      ].map(([x, y, z]) => onHeadPoint(x, y, z, T)),
    );
    const base = onHeadPoint(0, 0.12, 0, T);
    g.add(
      tube(coneCurve, {
        radius: (t) => 0.022 + 0.125 * Math.pow(1 - t, 1.4),
        radial: seg(14, d, 8),
        segments: seg(24, d, 12),
        capEnd: true,
      }),
      {
        color: hatC,
        rough: 0.8,
        rim: 1.3,
        uv: fabricUV(FABRIC.grain, 4, 1, true),
        skin: (q, o) => {
          o.i0 = B.head;
          o.i1 = B.hatTip;
          o.w1 = smoothstep(0.06, 0.2, q.distanceTo(base));
        },
      },
    );
    const tip = coneCurve.getPointAt(1);
    const tipDir = coneCurve.getTangentAt(1);
    const pom = fluff(new THREE.SphereGeometry(0.055, seg(14, d, 8), seg(10, d, 6)), 0.011, 85);
    g.add(pom, { color: trim, rough: 0.95, rim: 1.5, uv: fabricUV(FABRIC.fur, 3), skin: B.hatTip }, mat(tip.x + tipDir.x * 0.03, tip.y + tipDir.y * 0.03, tip.z + tipDir.z * 0.03));
    const brim = new THREE.TorusGeometry(0.214 * Math.sin(L) + 0.008, 0.042, seg(8, d, 6), seg(30, d, 14));
    brim.rotateX(Math.PI / 2);
    brim.translate(0, 0.214 * Math.cos(L) + 0.012, 0);
    fluff(brim, 0.012, 70);
    g.add(onHead(brim, T), {
      color: (q, _n, out) => out.copy(trim).multiplyScalar(0.88 + 0.12 * lump(q.x * 90, q.y * 90, q.z * 90)),
      rough: 0.95,
      rim: 1.5,
      uv: fabricUV(FABRIC.fur, 10),
      skin: B.head,
    });
  } else if (hat === 'antlers') {
    const band = new THREE.TorusGeometry(0.218, 0.014, 6, seg(28, d, 14), Math.PI);
    band.scale(1, HEAD_SY, 1);
    band.translate(HEAD_C.x, HEAD_C.y, HEAD_C.z - 0.015);
    g.add(band, { color: hatC.clone().multiplyScalar(0.55), rough: 0.6, rim: 0.4, uv: fabricUV(FABRIC.grain, 6), skin: B.head });
    const antler = hatC.clone().lerp(C('#f0dcbc'), 0.35);
    const spec: PartSpec = { color: antler, rough: 0.72, rim: 0.6, uv: fabricUV(FABRIC.grain, 2, 1, true), skin: B.head };
    for (const side of [1, -1]) {
      const s = side;
      const beam = curveOf([
        [s * 0.088, 1.365, -0.012],
        [s * 0.135, 1.47, -0.03],
        [s * 0.195, 1.565, -0.055],
        [s * 0.22, 1.63, -0.04],
      ]);
      g.add(tube(beam, { radius: (t) => 0.022 - 0.01 * t, radial: seg(8, d, 6), segments: seg(12, d, 6), capEnd: true }), spec);
      const tine1 = curveOf([
        [s * 0.13, 1.455, -0.026],
        [s * 0.165, 1.53, 0.035],
        [s * 0.178, 1.585, 0.07],
      ]);
      g.add(tube(tine1, { radius: (t) => 0.013 - 0.005 * t, radial: 6, segments: 8, capEnd: true }), spec);
      const tine2 = curveOf([
        [s * 0.182, 1.54, -0.052],
        [s * 0.255, 1.575, -0.068],
        [s * 0.3, 1.62, -0.058],
      ]);
      g.add(tube(tine2, { radius: (t) => 0.012 - 0.005 * t, radial: 6, segments: 8, capEnd: true }), spec);
    }
  } else {
    // tophat (with a jaunty tilt)
    const T = -0.1;
    const roll = 0.08;
    const silk: PartSpec = { color: hatC, rough: 0.34, rim: 0.85, uv: flatUV, skin: B.head };
    const crown = lathe(
      [
        [0.118, 0.0],
        [0.121, 0.1],
        [0.128, 0.19],
        [0.0001, 0.192],
      ],
      seg(26, d, 14),
    );
    crown.translate(0, 0.152, 0);
    g.add(onHead(crown, T, roll), silk);
    // underside outward, curl up at the edge, top surface back inward
    const brim = lathe(
      [
        [0.118, -0.006],
        [0.2, 0.004],
        [0.212, 0.014],
        [0.208, 0.026],
        [0.192, 0.012],
        [0.118, 0.006],
      ],
      seg(30, d, 14),
    );
    brim.translate(0, 0.152, 0);
    g.add(onHead(brim, T, roll), silk);
    const hband = lathe(
      [
        [0.1245, 0.012],
        [0.126, 0.052],
      ],
      seg(26, d, 14),
    );
    hband.translate(0, 0.152, 0);
    g.add(onHead(hband, T, roll), { color: parka, rough: 0.55, rim: 0.5, uv: fabricUV(FABRIC.grain, 8), skin: B.head });
  }

  // ── scarf: wrap, knot, two striped tails with fringe ──
  {
    const lumS = luminance(scarf);
    const stripe = lumS > 0.45 ? scarf.clone().multiplyScalar(0.55) : scarf.clone().lerp(new THREE.Color(1, 1, 1), 0.7);
    const wrap = new THREE.TorusGeometry(0.12, 0.047, seg(10, d, 6), seg(32, d, 16));
    wrap.rotateX(Math.PI / 2);
    wrap.scale(1, 1, 0.92);
    wrap.rotateX(0.12);
    wrap.translate(0, 0.995, 0);
    const knit: PartSpec = { color: scarf, rough: 0.92, rim: 1.1, uv: fabricUV(FABRIC.knit, 14), skin: B.chest };
    g.add(wrap, knit);
    g.add(ellipsoid(0.05, 0.045, 0.034, seg(12, d, 8), seg(8, d, 6)), { ...knit, uv: fabricUV(FABRIC.knit, 3) }, mat(0.07, 0.962, 0.13, 0.2, 0.4, 0));
    const tail = (pts: [number, number, number][], b1: number, len: number) => {
      const c = curveOf(pts);
      const yMid = REST[b1 + 1].y;
      g.add(
        tube(c, { radius: 0.034, aspect: 0.28, radial: 8, segments: seg(28, d, 14), up: new THREE.Vector3(0, 0, 1), capEnd: true }),
        {
          // stripes every 10 cm along the tail (uv.x runs along the tube)
          color: (_q, _n, out, uv) => out.copy(((uv.x * len) / 0.1) % 1 < 0.68 ? scarf : stripe),
          rough: 0.92,
          rim: 1.1,
          uv: fabricUV(FABRIC.knit, 2, 1, true),
          skin: (q, o) => {
            o.i0 = b1;
            o.i1 = b1 + 1;
            o.w1 = smoothstep(yMid + 0.035, yMid - 0.025, q.y);
          },
        },
      );
      const end = c.getPointAt(1);
      for (let k = 0; k < 5; k++) {
        const fx = (k - 2) * 0.014;
        g.add(new THREE.CylinderGeometry(0.0035, 0.003, 0.036, 4), { color: k % 2 ? stripe : scarf, rough: 0.95, rim: 1, uv: flatUV, skin: b1 + 1 }, mat(end.x + fx, end.y - 0.018, end.z));
      }
    };
    tail(
      [
        [0.055, 0.965, 0.15],
        [0.062, 0.9, 0.206],
        [0.068, 0.83, 0.234],
        [0.074, 0.76, 0.242],
        [0.078, 0.68, 0.24],
      ],
      B.scarfA1,
      0.3,
    );
    tail(
      [
        [0.098, 0.958, 0.135],
        [0.108, 0.9, 0.192],
        [0.114, 0.84, 0.222],
        [0.118, 0.775, 0.232],
        [0.12, 0.73, 0.231],
      ],
      B.scarfB1,
      0.24,
    );
  }

  const geometry = g.build();
  geometry.computeBoundingBox();
  const top = geometry.boundingBox ? geometry.boundingBox.max.y : 1.5;
  return { geometry, top };
}

function detailBucket(d: number): number {
  return d >= 0.9 ? 1 : d >= 0.7 ? 0.8 : 0.55;
}

function getAvatarGeo(p: AvatarPreset, q: QualitySettings): AvatarGeo {
  const bucket = detailBucket(q.detail);
  const key = [p.id, p.parka, p.trim, p.hat, p.hatColor, p.scarf, p.mittens, p.boots, p.pants, p.skin, p.hair, bucket].join('|');
  let hit = geoCache.get(key);
  if (!hit) {
    hit = buildAvatarGeometry(p, bucket);
    geoCache.set(key, hit);
  }
  return hit;
}

/** Frees every cached avatar geometry / shared material (only when no avatar is alive). */
export function disposeAvatarCache(): void {
  for (const v of geoCache.values()) v.geometry.dispose();
  geoCache.clear();
  sharedMaterial?.dispose();
  sharedMaterial = null;
  blobGeo?.dispose();
  blobMat?.dispose();
  blobGeo = null;
  blobMat = null;
  ringGeo?.dispose();
  ringGeo = null;
  for (const m of ringMats.values()) m.dispose();
  ringMats.clear();
}

// ── pose channels ───────────────────────────────────────────────────────────

const CH = {
  hipsY: 0,
  hipsX: 1,
  hipsYaw: 2,
  hipsZ: 3,
  spineX: 4,
  spineYaw: 5,
  spineZ: 6,
  chestX: 7,
  chestYaw: 8,
  chestZ: 9,
  headX: 10,
  headYaw: 11,
  headZ: 12,
  uaLX: 13,
  uaLY: 14,
  uaLZ: 15,
  faLX: 16,
  faLZ: 17,
  uaRX: 18,
  uaRY: 19,
  uaRZ: 20,
  faRX: 21,
  faRZ: 22,
  thLX: 23,
  thLZ: 24,
  shLX: 25,
  ftLX: 26,
  thRX: 27,
  thRZ: 28,
  shRX: 29,
  ftRX: 30,
  mouth: 31,
  squint: 32,
} as const;
const NCH = 33;
const LOWER = new Uint8Array(NCH);
for (const c of [CH.hipsY, CH.hipsX, CH.hipsYaw, CH.hipsZ, CH.thLX, CH.thLZ, CH.shLX, CH.ftLX, CH.thRX, CH.thRZ, CH.shRX, CH.ftRX]) LOWER[c] = 1;

const EMOTE_DURATION: Record<EmoteId, number> = { wave: 2.2, cheer: 2.0, dance: 2.6, love: 2.2, laugh: 2.2, snow: 2.4 };

/** Writes an emote pose into `out` (starting from `base`). t = seconds since start. */
function emotePose(id: EmoteId, t: number, base: Float32Array, out: Float32Array): void {
  out.set(base);
  switch (id) {
    case 'wave': {
      const w = Math.sin(t * TAU * 2.3);
      out[CH.uaRX] = -0.25;
      out[CH.uaRY] = 0;
      out[CH.uaRZ] = -2.3;
      out[CH.faRX] = -0.35;
      out[CH.faRZ] = 0.42 * w;
      out[CH.uaLX] = 0.05;
      out[CH.uaLZ] = 0.08;
      out[CH.faLX] = -0.2;
      out[CH.headYaw] = -0.16;
      out[CH.headZ] = -0.1 + 0.04 * w;
      out[CH.headX] = -0.06;
      out[CH.chestZ] = -0.05;
      out[CH.hipsZ] = 0.03;
      out[CH.mouth] = 0.55;
      break;
    }
    case 'cheer': {
      const pump = Math.sin(t * TAU * 2.6);
      const j = Math.pow(Math.max(0, Math.sin(t * TAU * 1.3)), 0.8);
      out[CH.uaLX] = -0.12;
      out[CH.uaRX] = -0.12;
      out[CH.uaLY] = 0;
      out[CH.uaRY] = 0;
      out[CH.uaLZ] = 2.35 + 0.2 * pump;
      out[CH.uaRZ] = -2.35 - 0.2 * pump;
      out[CH.faLX] = -0.3 - 0.25 * pump;
      out[CH.faRX] = -0.3 - 0.25 * pump;
      out[CH.faLZ] = 0;
      out[CH.faRZ] = 0;
      out[CH.headX] = -0.24;
      out[CH.spineX] = -0.08;
      out[CH.hipsY] = base[CH.hipsY] + 0.1 * j - 0.015;
      out[CH.thLX] = -0.28 * j;
      out[CH.thRX] = -0.28 * j;
      out[CH.shLX] = 0.56 * j;
      out[CH.shRX] = 0.56 * j;
      out[CH.ftLX] = 0.25 * j;
      out[CH.ftRX] = 0.25 * j;
      out[CH.mouth] = 0.9 + 0.1 * pump;
      out[CH.squint] = 0.25;
      break;
    }
    case 'dance': {
      const w = t * TAU * 1.8;
      const s = Math.sin(w);
      out[CH.hipsZ] = 0.13 * s;
      out[CH.hipsY] = base[CH.hipsY] - 0.025 + 0.03 * Math.abs(Math.cos(w));
      out[CH.hipsYaw] = 0.3 * Math.sin(w * 0.5);
      out[CH.spineZ] = -0.1 * s;
      out[CH.chestYaw] = 0.2 * s;
      out[CH.uaLZ] = 1.25 + 0.55 * s;
      out[CH.uaRZ] = -1.25 + 0.55 * s;
      out[CH.uaLX] = -0.3;
      out[CH.uaRX] = -0.3;
      out[CH.uaLY] = 0;
      out[CH.uaRY] = 0;
      out[CH.faLX] = -1.15;
      out[CH.faRX] = -1.15;
      out[CH.faLZ] = 0.35 * s;
      out[CH.faRZ] = 0.35 * s;
      out[CH.headZ] = 0.14 * Math.sin(w + 0.6);
      out[CH.headX] = 0.07 * Math.sin(2 * w);
      out[CH.thLX] = -0.38 * Math.max(0, s);
      out[CH.shLX] = 0.75 * Math.max(0, s);
      out[CH.thRX] = -0.38 * Math.max(0, -s);
      out[CH.shRX] = 0.75 * Math.max(0, -s);
      out[CH.mouth] = 0.6;
      out[CH.squint] = 0.3;
      break;
    }
    case 'love': {
      const sw = Math.sin(t * TAU * 0.8);
      out[CH.uaLX] = -0.72;
      out[CH.uaLY] = -0.55;
      out[CH.uaLZ] = -0.26;
      out[CH.faLX] = -1.85;
      out[CH.faLZ] = 0;
      out[CH.uaRX] = -0.72;
      out[CH.uaRY] = 0.55;
      out[CH.uaRZ] = 0.26;
      out[CH.faRX] = -1.85;
      out[CH.faRZ] = 0;
      out[CH.headZ] = 0.2 * sw;
      out[CH.headX] = 0.08;
      out[CH.hipsZ] = 0.05 * sw;
      out[CH.spineX] = 0.05;
      out[CH.mouth] = 0.3;
      out[CH.squint] = 0.75;
      break;
    }
    case 'laugh': {
      const sh = Math.sin(t * TAU * 7);
      out[CH.spineX] = -0.17;
      out[CH.headX] = -0.26 + 0.04 * sh;
      out[CH.chestYaw] = 0.05 * sh;
      out[CH.hipsY] = base[CH.hipsY] + 0.01 * sh;
      out[CH.uaLX] = -0.3;
      out[CH.uaLY] = -0.35;
      out[CH.uaLZ] = -0.1;
      out[CH.faLX] = -1.3;
      out[CH.faLZ] = 0;
      out[CH.uaRX] = -0.3;
      out[CH.uaRY] = 0.35;
      out[CH.uaRZ] = 0.1;
      out[CH.faRX] = -1.3;
      out[CH.faRZ] = 0;
      out[CH.mouth] = 0.65 + 0.35 * Math.abs(sh);
      out[CH.squint] = 0.7;
      break;
    }
    case 'snow':
    default: {
      const tr = Math.sin(t * TAU * 14);
      out[CH.spineX] = 0.18;
      out[CH.chestX] = 0.1;
      out[CH.headX] = 0.14;
      out[CH.hipsZ] = 0.025 * tr;
      out[CH.chestZ] = -0.03 * Math.sin(t * TAU * 14 + 1);
      out[CH.headZ] = 0.03 * Math.sin(t * TAU * 13);
      out[CH.uaLX] = -0.55;
      out[CH.uaLY] = -0.75;
      out[CH.uaLZ] = -0.3;
      out[CH.faLX] = -2.05;
      out[CH.faLZ] = 0;
      out[CH.uaRX] = -0.55;
      out[CH.uaRY] = 0.75;
      out[CH.uaRZ] = 0.3;
      out[CH.faRX] = -2.05;
      out[CH.faRZ] = 0;
      out[CH.thLZ] = -0.06;
      out[CH.thRZ] = 0.06;
      out[CH.shLX] = 0.15;
      out[CH.shRX] = 0.15;
      out[CH.mouth] = 0.1 + 0.15 * Math.abs(Math.sin(t * TAU * 11));
      out[CH.squint] = 0.45;
      break;
    }
  }
}

/** Looping celebration (repeated cheer-hops). */
function celebratePose(t: number, base: Float32Array, out: Float32Array): void {
  out.set(base);
  const pump = Math.sin(t * TAU * 2.2);
  const j = Math.pow(Math.max(0, Math.sin(t * TAU * 1.1)), 0.7);
  out[CH.uaLX] = -0.15;
  out[CH.uaRX] = -0.15;
  out[CH.uaLY] = 0;
  out[CH.uaRY] = 0;
  out[CH.uaLZ] = 2.3 + 0.22 * pump;
  out[CH.uaRZ] = -2.3 - 0.22 * Math.sin(t * TAU * 2.2 + 1.2);
  out[CH.faLX] = -0.35 - 0.2 * pump;
  out[CH.faRX] = -0.35 - 0.2 * pump;
  out[CH.faLZ] = 0;
  out[CH.faRZ] = 0;
  out[CH.hipsY] = base[CH.hipsY] + 0.11 * j - 0.02;
  out[CH.thLX] = -0.3 * j;
  out[CH.thRX] = -0.3 * j;
  out[CH.shLX] = 0.6 * j;
  out[CH.shRX] = 0.6 * j;
  out[CH.ftLX] = 0.22 * j;
  out[CH.ftRX] = 0.22 * j;
  out[CH.spineX] = -0.06;
  out[CH.headX] = -0.22;
  out[CH.hipsYaw] = 0.18 * Math.sin(t * TAU * 0.55);
  out[CH.mouth] = 0.85 + 0.15 * pump;
  out[CH.squint] = 0.3;
}

/** 1-D damped spring (angle). */
interface Spring {
  x: number;
  v: number;
}
function stepSpring(s: Spring, target: number, k: number, c: number, drive: number, dt: number, lo: number, hi: number): void {
  s.v += (-k * (s.x - target) - c * s.v + drive) * dt;
  s.x += s.v * dt;
  if (s.x < lo) {
    s.x = lo;
    if (s.v < 0) s.v *= -0.3;
  } else if (s.x > hi) {
    s.x = hi;
    if (s.v > 0) s.v *= -0.3;
  }
}

// ── factory ─────────────────────────────────────────────────────────────────

export function createAvatar(preset: AvatarPreset, q: QualitySettings): AvatarHandle {
  const object = new THREE.Group();
  object.name = `avatar:${preset.id}`;

  // skeleton (identity rest rotations; bind space = avatar local space)
  const bones: THREE.Bone[] = [];
  const boneInverses: THREE.Matrix4[] = [];
  for (let i = 0; i < BONE_COUNT; i++) {
    const b = new THREE.Bone();
    const par = PARENT[i];
    b.position.copy(REST[i]);
    if (par >= 0) {
      b.position.sub(REST[par]);
      bones[par].add(b);
    }
    bones.push(b);
    boneInverses.push(new THREE.Matrix4().makeTranslation(-REST[i].x, -REST[i].y, -REST[i].z));
  }
  for (const i of [B.hips, B.spine, B.chest, B.head]) bones[i].rotation.order = 'YXZ';
  const skeleton = new THREE.Skeleton(bones, boneInverses);
  const rootBone = bones[B.root];
  object.add(rootBone);

  let geo = getAvatarGeo(preset, q);
  const mesh = new THREE.SkinnedMesh(geo.geometry, getAvatarMaterial());
  mesh.name = 'avatar-body';
  mesh.bind(skeleton, new THREE.Matrix4());
  mesh.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0.85, 0), 1.05);
  mesh.castShadow = q.shadows;
  mesh.receiveShadow = q.shadows;
  object.add(mesh);

  // contact shadow (shared resources)
  if (!blobGeo) {
    blobGeo = new THREE.PlaneGeometry(1, 1);
    blobGeo.rotateX(-Math.PI / 2);
    blobMat = new THREE.MeshBasicMaterial({
      map: getBlobShadowTexture(),
      color: 0x000000,
      transparent: true,
      opacity: 0.52,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
  }
  const blob = new THREE.Mesh(blobGeo, blobMat!);
  blob.name = 'avatar-blob';
  blob.position.y = 0.012;
  blob.scale.setScalar(0.92);
  blob.renderOrder = 1;
  object.add(blob);

  // team ring (created on first use; material shared per colour)
  let ring: THREE.Mesh | null = null;

  const headAnchor = new THREE.Object3D();
  headAnchor.name = 'avatar-head-anchor';
  headAnchor.position.set(0, geo.top + 0.28, 0);
  object.add(headAnchor);

  // ── animation state ──
  const seed = Math.random() * 100;
  let speedTarget = 0;
  let speed = 0;
  let phase = Math.random();
  let prevFrac = phase;
  let walkAmt = 0;
  let runAmt = 0;
  let celebrating = false;
  let celebW = 0;
  let celebT = 0;
  // two emote slots for cross-fading
  const emA = { id: null as EmoteId | null, t: 0, dur: 0, w: 0 };
  const emB = { id: null as EmoteId | null, t: 0, dur: 0, w: 0, fade: 0 };
  let blinkTimer = 1 + Math.random() * 3;
  let blinkT = -1;
  let lookYaw = 0;
  let lookPitch = 0;
  let lookTYaw = 0;
  let lookTPitch = 0;
  let lookTimer = 1 + Math.random() * 3;
  const G = new Float32Array(NCH);
  const E = new Float32Array(NCH);
  const F = new Float32Array(NCH);
  const scarfA1: Spring = { x: 0, v: 0 };
  const scarfA1z: Spring = { x: 0, v: 0 };
  const scarfA2: Spring = { x: 0, v: 0 };
  const scarfA2z: Spring = { x: 0, v: 0 };
  const scarfB1: Spring = { x: 0, v: 0 };
  const scarfB1z: Spring = { x: 0, v: 0 };
  const scarfB2: Spring = { x: 0, v: 0 };
  const scarfB2z: Spring = { x: 0, v: 0 };
  const tipX: Spring = { x: 0, v: 0 };
  const tipZ: Spring = { x: 0, v: 0 };
  const tieLX: Spring = { x: 0, v: 0 };
  const tieLZ: Spring = { x: 0, v: 0 };
  const tieRX: Spring = { x: 0, v: 0 };
  const tieRZ: Spring = { x: 0, v: 0 };
  const prevPos = new THREE.Vector3();
  const vel = new THREE.Vector3();
  const prevVel = new THREE.Vector3();
  const acc = new THREE.Vector3();
  let hasPrev = false;
  let prevHipsY = 0;
  let hipsVel = 0;
  let hipsAcc = 0;
  const stepPos = new THREE.Vector3();
  const vTmp = new THREE.Vector3();
  let ringPhase = Math.random() * TAU;
  let onFootstep: ((side: 'L' | 'R', worldPos: THREE.Vector3) => void) | null = null;

  function blendInto(target: Float32Array, src: Float32Array, w: number): void {
    if (w <= 0) return;
    const wl = w * (1 - 0.9 * walkAmt);
    for (let c = 0; c < NCH; c++) {
      const k = LOWER[c] ? wl : w;
      target[c] += (src[c] - target[c]) * k;
    }
  }

  function gaitPose(t: number, dt: number): void {
    // idle
    const br = Math.sin(t * TAU * 0.25 + seed);
    lookTimer -= dt;
    if (lookTimer <= 0) {
      lookTimer = 2.5 + Math.random() * 3.5;
      if (Math.random() < 0.3) {
        lookTYaw = 0;
        lookTPitch = 0;
      } else {
        lookTYaw = (Math.random() - 0.5) * 1.0;
        lookTPitch = (Math.random() - 0.4) * 0.25;
      }
    }
    lookYaw = damp(lookYaw, lookTYaw * (1 - walkAmt), 3.5, dt);
    lookPitch = damp(lookPitch, lookTPitch * (1 - walkAmt), 3.5, dt);

    const iw = 1 - walkAmt;
    const a = phase * TAU;
    const sa = Math.sin(a);
    const ca = Math.cos(a);
    const sb = -sa; // right leg = left + π
    const cb = -ca;
    const r = runAmt;
    const wk = walkAmt;
    const knee = (c: number, cr: number) => lerp(0.08 + 0.85 * Math.pow(Math.max(0, c), 1.5), 0.25 + 1.45 * Math.pow(Math.max(0, cr), 1.2), r);
    const crA = Math.cos(a + 0.3);
    const crB = -crA;

    G[CH.hipsY] = iw * 0.006 * br + wk * lerp(-0.012 + 0.02 * Math.cos(2 * a), -0.045 + 0.05 * Math.abs(Math.cos(a - 0.25)), r);
    G[CH.hipsX] = 0;
    G[CH.hipsYaw] = wk * lerp(-0.12, -0.16, r) * sa;
    G[CH.hipsZ] = iw * 0.02 * Math.sin(t * TAU * 0.13 + seed) + wk * lerp(-0.04, -0.05, r) * ca;
    G[CH.spineX] = iw * (0.02 + 0.015 * br) + wk * lerp(0.06, 0.24, r);
    G[CH.spineYaw] = wk * lerp(0.06, 0.08, r) * sa;
    G[CH.spineZ] = 0;
    G[CH.chestX] = iw * 0.01 * Math.sin(t * TAU * 0.25 + seed + 0.5);
    G[CH.chestYaw] = wk * lerp(0.12, 0.2, r) * sa;
    G[CH.chestZ] = wk * 0.02 * ca;
    G[CH.headX] = iw * lookPitch + wk * lerp(-0.04 + 0.02 * Math.cos(2 * a), -0.18, r);
    G[CH.headYaw] = iw * lookYaw + wk * lerp(-0.06, -0.1, r) * sa;
    G[CH.headZ] = iw * 0.03 * Math.sin(t * TAU * 0.11 + seed * 2);
    G[CH.uaLX] = iw * 0.03 * br + wk * lerp(0.45, 0.85, r) * sa;
    G[CH.uaRX] = iw * 0.03 * br + wk * lerp(0.45, 0.85, r) * sb;
    G[CH.uaLY] = 0;
    G[CH.uaRY] = 0;
    G[CH.uaLZ] = iw * 0.02 * br + wk * lerp(0.06, 0.12, r);
    G[CH.uaRZ] = -iw * 0.02 * br - wk * lerp(0.06, 0.12, r);
    G[CH.faLX] = -0.18 * iw + wk * lerp(-0.3 - 0.35 * Math.max(0, -sa), -1.25 - 0.25 * Math.max(0, -sa), r);
    G[CH.faRX] = -0.18 * iw + wk * lerp(-0.3 - 0.35 * Math.max(0, -sb), -1.25 - 0.25 * Math.max(0, -sb), r);
    G[CH.faLZ] = 0;
    G[CH.faRZ] = 0;
    const thL = wk * (lerp(0, -0.15, r) + lerp(-0.55, -0.8, r) * sa);
    const thR = wk * (lerp(0, -0.15, r) + lerp(-0.55, -0.8, r) * sb);
    const shL = iw * 0.03 + wk * knee(ca, crA);
    const shR = iw * 0.03 + wk * knee(cb, crB);
    G[CH.thLX] = thL;
    G[CH.thRX] = thR;
    G[CH.thLZ] = 0;
    G[CH.thRZ] = 0;
    G[CH.shLX] = shL;
    G[CH.shRX] = shR;
    G[CH.ftLX] = -(thL + shL) * 0.85 + wk * (0.4 * Math.pow(Math.max(0, -sa), 3) - 0.15 * Math.pow(Math.max(0, sa), 4));
    G[CH.ftRX] = -(thR + shR) * 0.85 + wk * (0.4 * Math.pow(Math.max(0, -sb), 3) - 0.15 * Math.pow(Math.max(0, sb), 4));
    G[CH.mouth] = 0;
    G[CH.squint] = 0;
  }

  function applyPose(): void {
    const b = bones;
    b[B.hips].position.y = REST[B.hips].y + F[CH.hipsY];
    b[B.hips].rotation.set(F[CH.hipsX], F[CH.hipsYaw], F[CH.hipsZ]);
    b[B.spine].rotation.set(F[CH.spineX], F[CH.spineYaw], F[CH.spineZ]);
    b[B.chest].rotation.set(F[CH.chestX], F[CH.chestYaw], F[CH.chestZ]);
    b[B.head].rotation.set(F[CH.headX], F[CH.headYaw], F[CH.headZ]);
    b[B.upperArmL].rotation.set(F[CH.uaLX], F[CH.uaLY], F[CH.uaLZ]);
    b[B.foreArmL].rotation.set(F[CH.faLX], 0, F[CH.faLZ]);
    b[B.upperArmR].rotation.set(F[CH.uaRX], F[CH.uaRY], F[CH.uaRZ]);
    b[B.foreArmR].rotation.set(F[CH.faRX], 0, F[CH.faRZ]);
    b[B.thighL].rotation.set(F[CH.thLX], 0, F[CH.thLZ]);
    b[B.shinL].rotation.x = F[CH.shLX];
    b[B.footL].rotation.x = F[CH.ftLX];
    b[B.thighR].rotation.set(F[CH.thRX], 0, F[CH.thRZ]);
    b[B.shinR].rotation.x = F[CH.shRX];
    b[B.footR].rotation.x = F[CH.ftRX];
    const m = clamp(F[CH.mouth], 0, 1.2);
    b[B.mouth].scale.set(1 - 0.18 * m, 1 + 2.3 * m, 1 + 0.3 * m);
  }

  function fireStep(side: 'L' | 'R'): void {
    const cb = onFootstep;
    if (!cb) return;
    const foot = bones[side === 'L' ? B.footL : B.footR];
    foot.updateWorldMatrix(true, false);
    stepPos.set(0, -0.09, 0.03);
    foot.localToWorld(stepPos);
    object.getWorldPosition(vTmp);
    stepPos.y = vTmp.y;
    cb(side, stepPos);
  }

  function update(dtIn: number, elapsed: number): void {
    const dt = clamp(dtIn, 0, 0.1);
    if (dt <= 0) return;
    const t = elapsed;

    // locomotion
    speed = damp(speed, speedTarget, 10, dt);
    walkAmt = smoothstep(0.05, 1.3, speed);
    runAmt = smoothstep(3.0, 5.2, speed);
    const fWalk = 1.2 + 0.55 * Math.min(speed, 4);
    const fRun = 1.9 + 0.22 * speed;
    if (walkAmt > 0.001) phase += dt * lerp(fWalk, fRun, runAmt);
    phase -= Math.floor(phase);

    gaitPose(t, dt);
    F.set(G);

    // celebration loop
    celebW = damp(celebW, celebrating ? 1 : 0, 5, dt);
    if (celebW > 0.002) {
      celebT += dt;
      celebratePose(celebT, G, E);
      blendInto(F, E, celebW);
    } else {
      celebT = 0;
    }

    // emotes (B fades out, A plays)
    if (emB.id) {
      emB.t += dt;
      emB.w = Math.max(0, emB.w - dt / 0.25);
      if (emB.w <= 0) emB.id = null;
      else {
        emotePose(emB.id, emB.t, F, E);
        blendInto(F, E, emB.w);
      }
    }
    if (emA.id) {
      emA.t += dt;
      const env = smoothstep(0, 0.2, emA.t) * (1 - smoothstep(emA.dur - 0.35, emA.dur, emA.t));
      emA.w = env;
      if (emA.t >= emA.dur) {
        emA.id = null;
        emA.w = 0;
      } else {
        emotePose(emA.id, emA.t, F, E);
        blendInto(F, E, env);
      }
    }

    applyPose();

    // blink (+ happy squint)
    blinkTimer -= dt;
    if (blinkTimer <= 0) {
      blinkT = 0;
      blinkTimer = 2.2 + Math.random() * 3.2;
      if (Math.random() < 0.2) blinkTimer = 0.25;
    }
    let eye = 1;
    if (blinkT >= 0) {
      blinkT += dt;
      const k = blinkT / 0.14;
      if (k >= 1) blinkT = -1;
      else eye = 1 - 0.92 * (1 - Math.abs(1 - 2 * k));
    }
    eye = Math.min(eye, 1 - 0.65 * clamp(F[CH.squint], 0, 1));
    bones[B.eyes].scale.set(1, Math.max(0.08, eye), 1);

    // secondary motion: body acceleration in avatar-local space
    const op = object.position;
    if (!hasPrev) {
      prevPos.copy(op);
      hasPrev = true;
      prevHipsY = F[CH.hipsY];
    }
    vel.copy(op).sub(prevPos).divideScalar(dt);
    if (vel.lengthSq() > 400) vel.set(0, 0, 0); // teleport
    acc.copy(vel).sub(prevVel).divideScalar(dt);
    const al = acc.length();
    if (al > 30) acc.multiplyScalar(30 / al);
    prevVel.copy(vel);
    prevPos.copy(op);
    const yaw = object.rotation.y;
    const cy = Math.cos(yaw);
    const sy = Math.sin(yaw);
    const axl = acc.x * cy - acc.z * sy;
    const azl = acc.x * sy + acc.z * cy;
    const hv = (F[CH.hipsY] - prevHipsY) / dt;
    hipsAcc = clamp((hv - hipsVel) / dt, -40, 40);
    hipsVel = hv;
    prevHipsY = F[CH.hipsY];
    const ay = acc.y + hipsAcc;

    const flutter = runAmt * 0.12 * Math.sin(t * 17 + seed) + 0.04 * Math.sin(t * 1.3 + seed * 3);
    const sway = walkAmt * 0.08 * Math.sin(phase * TAU - 0.6);
    const lift = -0.1 * walkAmt - 0.25 * runAmt;
    stepSpring(scarfA1, lift + flutter * 0.5, 45, 3.2, 0.9 * azl + 0.45 * ay, dt, -0.9, 0.05);
    stepSpring(scarfA1z, sway, 45, 3.2, -0.9 * axl, dt, -0.7, 0.7);
    stepSpring(scarfA2, lift * 0.6 + flutter, 30, 2.4, 1.2 * azl + 0.6 * ay, dt, -0.9, 0.08);
    stepSpring(scarfA2z, sway * 1.4, 30, 2.4, -1.2 * axl, dt, -0.8, 0.8);
    stepSpring(scarfB1, lift * 0.9 - flutter * 0.4, 50, 3.4, 0.9 * azl + 0.45 * ay, dt, -0.9, 0.05);
    stepSpring(scarfB1z, sway * 0.8, 50, 3.4, -0.9 * axl, dt, -0.7, 0.7);
    stepSpring(scarfB2, lift * 0.5 - flutter * 0.8, 34, 2.6, 1.2 * azl + 0.6 * ay, dt, -0.9, 0.08);
    stepSpring(scarfB2z, sway * 1.2, 34, 2.6, -1.2 * axl, dt, -0.8, 0.8);
    bones[B.scarfA1].rotation.set(scarfA1.x, 0, scarfA1z.x);
    bones[B.scarfA2].rotation.set(scarfA2.x - scarfA1.x * 0.3, 0, scarfA2z.x - scarfA1z.x * 0.3);
    bones[B.scarfB1].rotation.set(scarfB1.x, 0, scarfB1z.x);
    bones[B.scarfB2].rotation.set(scarfB2.x - scarfB1.x * 0.3, 0, scarfB2z.x - scarfB1z.x * 0.3);
    // hat tip / pom (stands up from its pivot: lags opposite to a hanging mass)
    stepSpring(tipX, 0, 80, 5, -0.8 * azl - 0.35 * ay, dt, -0.5, 0.5);
    stepSpring(tipZ, 0, 80, 5, 0.8 * axl, dt, -0.5, 0.5);
    bones[B.hatTip].rotation.set(tipX.x, 0, tipZ.x);
    // ear-flap ties
    stepSpring(tieLX, 0.05 * runAmt, 40, 3, 0.9 * azl + 0.4 * ay, dt, -0.8, 0.8);
    stepSpring(tieLZ, 0, 40, 3, -0.9 * axl, dt, -0.15, 0.8);
    stepSpring(tieRX, 0.05 * runAmt, 40, 3, 0.9 * azl + 0.4 * ay, dt, -0.8, 0.8);
    stepSpring(tieRZ, 0, 40, 3, -0.9 * axl, dt, -0.8, 0.15);
    bones[B.tieL].rotation.set(tieLX.x, 0, tieLZ.x);
    bones[B.tieR].rotation.set(tieRX.x, 0, tieRZ.x);

    // footsteps
    const frac = phase;
    if (walkAmt > 0.5) {
      const crossed = (mark: number) => (prevFrac < mark && frac >= mark) || (prevFrac > frac && (prevFrac < mark || frac >= mark));
      if (crossed(0.27)) fireStep('L');
      if (crossed(0.77)) fireStep('R');
    }
    prevFrac = frac;

    // ground decals & tag anchor
    const lift2 = Math.max(0, F[CH.hipsY]);
    blob.scale.setScalar(0.92 * (1 - 1.2 * lift2) + 0.06 * walkAmt);
    if (ring && ring.visible) {
      ringPhase += dt * 3;
      ring.scale.setScalar(1 + 0.05 * Math.sin(ringPhase));
    }
    headAnchor.position.y = geo.top + 0.28 + F[CH.hipsY];
  }

  const handle: AvatarHandle = {
    object,
    headAnchor,
    get onFootstep() {
      return onFootstep;
    },
    set onFootstep(fn) {
      onFootstep = fn;
    },
    setMotion(s: number) {
      speedTarget = clamp(Number.isFinite(s) ? s : 0, 0, 12);
    },
    playEmote(id: EmoteId) {
      if (emA.id && emA.w > 0.01) {
        emB.id = emA.id;
        emB.t = emA.t;
        emB.dur = emA.dur;
        emB.w = emA.w;
      }
      emA.id = id;
      emA.t = 0;
      emA.dur = EMOTE_DURATION[id] ?? 2;
      emA.w = 0;
    },
    setTeamColor(color: string | null) {
      if (!color) {
        if (ring) ring.visible = false;
        return;
      }
      let m = ringMats.get(color);
      if (!m) {
        m = new THREE.MeshBasicMaterial({
          map: getRingTexture(),
          color: new THREE.Color(color).multiplyScalar(2.2),
          transparent: true,
          opacity: 0.85,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
          fog: false,
          polygonOffset: true,
          polygonOffsetFactor: -3,
          polygonOffsetUnits: -3,
        });
        ringMats.set(color, m);
      }
      if (!ring) {
        if (!ringGeo) {
          ringGeo = new THREE.PlaneGeometry(1.25, 1.25);
          ringGeo.rotateX(-Math.PI / 2);
        }
        ring = new THREE.Mesh(ringGeo, m);
        ring.name = 'avatar-team-ring';
        ring.position.y = 0.02;
        ring.renderOrder = 2;
        object.add(ring);
      }
      ring.material = m;
      ring.visible = true;
    },
    setCelebrating(on: boolean) {
      celebrating = on;
    },
    setPreset(p: AvatarPreset) {
      const next = getAvatarGeo(p, q);
      if (next === geo) return;
      geo = next;
      mesh.geometry = geo.geometry;
      object.name = `avatar:${p.id}`;
      headAnchor.position.y = geo.top + 0.28;
    },
    update,
    dispose() {
      object.remove(mesh, blob, headAnchor, rootBone);
      if (ring) object.remove(ring);
      skeleton.dispose();
      onFootstep = null;
    },
  };
  // pose once so the bind pose never flashes
  update(1 / 60, 0);
  return handle;
}
