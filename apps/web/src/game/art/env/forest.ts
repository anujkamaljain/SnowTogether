/**
 * Instanced snowy pines: layered drooping tiers with jagged branch tips, snow
 * resting on every tier, baked inner-foliage occlusion and per-instance
 * colour/scale/rotation/lean. Three LODs, sectorised for frustum culling.
 */
import * as THREE from 'three';
import { type ArtHandle, type QualitySettings, MOON_DIRECTION, PALETTE } from '../common';
import { createForestMaterial } from './materials';
import { TAU, disposeOwned, lerp, moundGeometry, rngFrom, setEnvTime } from './util';

export interface ForestOptions {
  seed: number;
  quality: QualitySettings;
  inner: number;
  outer: number;
  /** collidable pines placed exactly (trunk + lowest branches ≈ 0.9 × scale radius) */
  extra?: { x: number; z: number; scale: number }[];
  avoid?: { x: number; z: number; r: number }[];
  /** terrain height sampler so trees sit on the drifts (defaults to y = 0) */
  heightAt?: (x: number, z: number) => number;
}

interface PineLod {
  radial: number;
  tiers: number;
  rings: number[];
  trunkSegs: number;
  mound: boolean;
}

const PINE_H = 6.2;

class TreeArrays {
  pos: number[] = [];
  nor: number[] = [];
  col: number[] = [];
  tint: number[] = [];
  idx: number[] = [];
  bias: boolean[] = [];

  get count(): number {
    return this.pos.length / 3;
  }

  append(g: THREE.BufferGeometry, color: THREE.Color, tint: number, bias: boolean, paint?: (y: number, c: THREE.Color) => number): void {
    const base = this.count;
    const p = g.attributes.position as THREE.BufferAttribute;
    const n = g.attributes.normal as THREE.BufferAttribute;
    const c = new THREE.Color();
    for (let i = 0; i < p.count; i++) {
      this.pos.push(p.getX(i), p.getY(i), p.getZ(i));
      this.nor.push(n.getX(i), n.getY(i), n.getZ(i));
      c.copy(color);
      const t = paint ? paint(p.getY(i), c) : tint;
      this.col.push(c.r, c.g, c.b);
      this.tint.push(t);
      this.bias.push(bias);
    }
    const index = g.index;
    if (index) for (let i = 0; i < index.count; i++) this.idx.push(base + index.getX(i));
    else for (let i = 0; i < p.count; i++) this.idx.push(base + i);
    g.dispose();
  }
}

function buildPine(seed: number, lod: PineLod): THREE.BufferGeometry {
  const rnd = rngFrom(seed);
  const A = new TreeArrays();
  const pine = new THREE.Color(PALETTE.pine);
  const pineL = new THREE.Color(PALETTE.pineLight);
  const snow = new THREE.Color(PALETTE.snow);
  const snowSh = new THREE.Color(PALETTE.snowShadow);
  const bark = new THREE.Color(PALETTE.bark);
  const tmp = new THREE.Color();

  // trunk
  const trunk = new THREE.CylinderGeometry(0.05, 0.17, PINE_H * 0.9, lod.trunkSegs, 1, true);
  trunk.translate(0, PINE_H * 0.45, 0);
  A.append(trunk, bark.clone().multiplyScalar(0.85), 0.3, false);

  const K = lod.radial;
  for (let i = 0; i < lod.tiers; i++) {
    const f = i / (lod.tiers - 1);
    const yTop = lerp(1.2, PINE_H - 0.55, Math.pow(f, 0.95)) + (rnd() - 0.5) * 0.06;
    const drop = lerp(0.95, 0.5, f);
    const R = lerp(1.0, 0.24, Math.pow(f, 0.85)) * (0.94 + rnd() * 0.12);
    const rot = rnd() * TAU;
    const tipF: number[] = [];
    const snowLim: number[] = [];
    for (let k = 0; k < K; k++) {
      tipF.push((k % 2 === 0 ? 1.0 : 0.8) * (0.9 + rnd() * 0.2));
      snowLim.push(0.5 + rnd() * 0.38 + f * 0.08);
    }
    const tierCol = pine.clone().lerp(pineL, rnd() * 0.5 + f * 0.35).multiplyScalar(lerp(0.75, 1.08, f));
    const snowCol = snow.clone().lerp(snowSh, 0.38 * (1 - f));
    const base = A.count;
    for (const s of lod.rings) {
      for (let k = 0; k < K; k++) {
        const a = rot + (k / K) * TAU;
        const rr = Math.max(0.04, R * tipF[k] * s);
        let y = yTop - drop * (0.12 * s + 0.88 * Math.pow(s, 2.2));
        const snowy = s < 0.999 && s <= snowLim[k] ? 1 : 0;
        if (snowy) y += 0.07 * (1 - s * 0.6);
        A.pos.push(Math.cos(a) * rr, y, Math.sin(a) * rr);
        A.nor.push(0, 1, 0);
        if (snowy) tmp.copy(snowCol).multiplyScalar(0.9 + 0.1 * s);
        else tmp.copy(tierCol).multiplyScalar(0.5 + 0.5 * s);
        A.col.push(tmp.r, tmp.g, tmp.b);
        A.tint.push(snowy ? 0.12 : 1);
        A.bias.push(true);
      }
    }
    const nr = lod.rings.length;
    for (let j = 0; j < nr - 1; j++) {
      for (let k = 0; k < K; k++) {
        const k1 = (k + 1) % K;
        const a = base + j * K + k;
        const b = base + j * K + k1;
        const c = base + (j + 1) * K + k;
        const d = base + (j + 1) * K + k1;
        A.idx.push(a, b, c, b, d, c);
      }
    }
    // underside: tip ring back to the trunk
    const ub = A.count;
    const under = tierCol.clone().multiplyScalar(0.32);
    for (let k = 0; k < K; k++) {
      const a = rot + (k / K) * TAU;
      const rr = R * tipF[k];
      A.pos.push(Math.cos(a) * 0.07, yTop - drop * 0.55, Math.sin(a) * 0.07);
      A.pos.push(Math.cos(a) * rr, yTop - drop, Math.sin(a) * rr);
      for (let m = 0; m < 2; m++) {
        A.nor.push(0, -1, 0);
        A.col.push(under.r, under.g, under.b);
        A.tint.push(1);
        A.bias.push(false);
      }
    }
    for (let k = 0; k < K; k++) {
      const k1 = (k + 1) % K;
      const a = ub + k * 2;
      const b = ub + k1 * 2;
      A.idx.push(a, a + 1, b, b, a + 1, b + 1);
    }
  }

  // spire
  const spire = new THREE.ConeGeometry(0.17, 1.25, Math.max(5, Math.round(K / 2)), 1, true);
  spire.translate(0, PINE_H - 0.6, 0);
  const spireCol = pine.clone().lerp(pineL, 0.6);
  const snowTop = snow.clone();
  A.append(spire, spireCol, 1, true, (y, c) => {
    if (y > PINE_H - 0.5) {
      c.copy(snowTop);
      return 0.1;
    }
    return 1;
  });

  if (lod.mound) {
    const m = moundGeometry(0.9, 0.16, seed + 3, 8, 0.25);
    A.append(m, snow.clone().lerp(snowSh, 0.25), 0, false);
  }

  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(A.pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(A.nor, 3));
  g.setIndex(A.idx);
  g.computeVertexNormals();
  // soften foliage shading: bias normals upward (fluffy look), keep undersides dark
  const n = g.attributes.normal as THREE.BufferAttribute;
  const v = new THREE.Vector3();
  for (let i = 0; i < n.count; i++) {
    if (!A.bias[i]) continue;
    v.fromBufferAttribute(n, i);
    v.y += 0.55;
    v.normalize();
    n.setXYZ(i, v.x, v.y, v.z);
  }
  g.setAttribute('color', new THREE.Float32BufferAttribute(A.col, 3));
  g.setAttribute('tint', new THREE.Float32BufferAttribute(A.tint, 1));
  g.computeBoundingSphere();
  return g;
}

interface TreeInst {
  x: number;
  z: number;
  r: number;
  s: number;
  sy: number;
  rot: number;
  tx: number;
  tz: number;
  color: THREE.Color;
}

export function createForest(opts: ForestOptions): ArtHandle<THREE.Group> {
  const q = opts.quality;
  const rnd = rngFrom(opts.seed);
  const group = new THREE.Group();
  group.name = 'forest';
  const heightAt = opts.heightAt ?? (() => 0);
  const avoid = opts.avoid ?? [];
  const extra = opts.extra ?? [];
  const det = (n: number) => Math.max(6, Math.round(n * q.detail));

  const hero = buildPine(opts.seed * 7 + 1, {
    radial: det(14),
    tiers: 8,
    rings: [0, 0.3, 0.56, 0.78, 1],
    trunkSegs: 8,
    mound: true,
  });
  const near = buildPine(opts.seed * 7 + 2, {
    radial: det(11),
    tiers: 7,
    rings: [0, 0.45, 0.75, 1],
    trunkSegs: 6,
    mound: true,
  });
  const far = buildPine(opts.seed * 7 + 3, {
    radial: Math.max(6, Math.round(7 * Math.min(1, q.detail + 0.2))),
    tiers: 5,
    rings: [0, 0.6, 1],
    trunkSegs: 5,
    mound: false,
  });
  const mat = createForestMaterial(q);

  // ── ring placement (denser near the inner edge, Poisson-ish spacing) ──
  const N = Math.round(260 * q.density);
  const trees: TreeInst[] = [];
  const cell = 2.5;
  const grid = new Map<number, TreeInst[]>();
  const key = (cx: number, cz: number) => cx * 73856093 + cz * 19349663;
  const span = opts.outer - opts.inner;
  let attempts = 0;
  while (trees.length < N && attempts < N * 40) {
    attempts++;
    const r = opts.inner + span * Math.pow(rnd(), 1.6);
    const a = rnd() * TAU;
    const x = Math.cos(a) * r;
    const z = Math.sin(a) * r;
    if (avoid.some((c) => (x - c.x) ** 2 + (z - c.z) ** 2 < (c.r + 1.2) ** 2)) continue;
    if (extra.some((e) => (x - e.x) ** 2 + (z - e.z) ** 2 < (2.2 + e.scale) ** 2)) continue;
    const spacing = 2.3 + (r - opts.inner) * 0.035;
    const cx = Math.floor(x / cell);
    const cz = Math.floor(z / cell);
    let ok = true;
    for (let dx = -2; dx <= 2 && ok; dx++) {
      for (let dz = -2; dz <= 2 && ok; dz++) {
        const list = grid.get(key(cx + dx, cz + dz));
        if (!list) continue;
        for (const t of list) {
          if ((t.x - x) ** 2 + (t.z - z) ** 2 < spacing * spacing) {
            ok = false;
            break;
          }
        }
      }
    }
    if (!ok) continue;
    const k = (r - opts.inner) / span;
    const s = (0.95 + k * 0.95) * (0.8 + rnd() * 0.42);
    const b = 0.8 + rnd() * 0.32;
    const t: TreeInst = {
      x,
      z,
      r,
      s: s * (0.9 + rnd() * 0.2),
      sy: s * (0.88 + rnd() * 0.28),
      rot: rnd() * TAU,
      tx: (rnd() - 0.5) * 0.06,
      tz: (rnd() - 0.5) * 0.06,
      color: new THREE.Color(b * (0.9 + rnd() * 0.12), b, b * (0.94 + rnd() * 0.16)),
    };
    trees.push(t);
    const kk = key(cx, cz);
    const list = grid.get(kk);
    if (list) list.push(t);
    else grid.set(kk, [t]);
  }

  // ── instancing ──
  const m4 = new THREE.Matrix4();
  const quat = new THREE.Quaternion();
  const eul = new THREE.Euler();
  const pv = new THREE.Vector3();
  const sv = new THREE.Vector3();
  const makeMesh = (geo: THREE.BufferGeometry, list: TreeInst[], name: string): THREE.InstancedMesh | null => {
    if (list.length === 0) return null;
    const mesh = new THREE.InstancedMesh(geo, mat, list.length);
    list.forEach((t, i) => {
      pv.set(t.x, heightAt(t.x, t.z) - 0.06, t.z);
      quat.setFromEuler(eul.set(t.tx, t.rot, t.tz));
      sv.set(t.s, t.sy, t.s);
      m4.compose(pv, quat, sv);
      mesh.setMatrixAt(i, m4);
      mesh.setColorAt(i, t.color);
    });
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.computeBoundingSphere();
    mesh.name = name;
    group.add(mesh);
    return mesh;
  };

  // The inner (shadow-casting) band is split finer than the rest so the camera AND the
  // moon's shadow camera can frustum-cull most of it (an InstancedMesh culls as one sphere).
  const edgeSectors = q.tier === 'low' ? 4 : 8;
  const edgeS: TreeInst[][] = Array.from({ length: edgeSectors }, () => []);
  const nearS: TreeInst[][] = [[], [], [], []];
  const farS: TreeInst[][] = [[], [], [], []];
  for (const t of trees) {
    const ang = Math.atan2(t.z, t.x) + Math.PI;
    const sector = Math.floor((ang + Math.PI / 4) / (Math.PI / 2)) % 4;
    if (t.r < opts.inner + 6) edgeS[Math.floor((ang / TAU) * edgeSectors) % edgeSectors].push(t);
    else if (t.r < opts.inner + 20) nearS[sector].push(t);
    else farS[sector].push(t);
  }
  // Sectors on the far side from the moon can only throw shadows outward, away from the
  // play area (and outside the player-centred shadow box), so they skip the shadow pass.
  const mlen = Math.hypot(MOON_DIRECTION.x, MOON_DIRECTION.z) || 1;
  edgeS.forEach((l, i) => {
    const m = makeMesh(near, l, `forest-edge-${i}`);
    if (!m) return;
    const th = ((i + 0.5) / edgeSectors) * TAU - Math.PI;
    const facing = (Math.cos(th) * MOON_DIRECTION.x + Math.sin(th) * MOON_DIRECTION.z) / mlen;
    m.castShadow = q.shadows && q.tier === 'high' && facing > -0.3;
  });
  nearS.forEach((l, i) => makeMesh(near, l, `forest-near-${i}`));
  farS.forEach((l, i) => makeMesh(far, l, `forest-far-${i}`));

  if (extra.length > 0) {
    const ex: TreeInst[] = extra.map((e) => ({
      x: e.x,
      z: e.z,
      r: Math.hypot(e.x, e.z),
      s: e.scale,
      sy: e.scale * (1.02 + rnd() * 0.1),
      rot: rnd() * TAU,
      tx: 0,
      tz: 0,
      color: new THREE.Color(0.95 + rnd() * 0.1, 1, 0.98 + rnd() * 0.08),
    }));
    const heroMesh = makeMesh(hero, ex, 'forest-hero');
    if (heroMesh) {
      heroMesh.castShadow = q.shadows;
      heroMesh.receiveShadow = q.shadows;
    }
  } else {
    hero.dispose();
  }

  return {
    object: group,
    update(_dt: number, elapsed: number) {
      setEnvTime(elapsed);
    },
    dispose() {
      disposeOwned(group);
    },
  };
}
