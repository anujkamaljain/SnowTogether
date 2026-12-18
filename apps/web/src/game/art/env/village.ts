/**
 * Village environment composer: ground, forest ring, member cabins, bonfire +
 * benches, gift kiosk, arena portal, lamps, snowmen, rocks, string lights,
 * decor (kept off paths and colliders), sky and snowfall.
 *
 * Static props are merged into one uber-material mesh + one light-pool batch.
 */
import * as THREE from 'three';
import type { Obstacle, PathDef, VillageMapDef } from '@snowtogether/shared';
import { type ArtHandle, type QualitySettings, PALETTE } from '../common';
import { type BonfireHandle, createBonfire, logBenchGeometry } from './bonfire';
import { type CabinHandle, createCabin } from './cabin';
import { createForest } from './forest';
import { createVillageGround, villageGroundHeight } from './ground';
import { type KioskHandle, createKiosk } from './kiosk';
import { getSharedPoolMaterial, getSharedUberMaterial } from './materials';
import { type BulbData, createBulbMaterial, createBulbPoints } from './particles';
import { type PortalHandle, createPortal } from './portal';
import {
  FESTIVE_BULBS,
  candyCaneGeometry,
  cratesGeometry,
  fenceGeometry,
  groundLanternGeometry,
  lampPostKit,
  rockGeometry,
  sledGeometry,
  snowballPileGeometry,
  snowmanGeometry,
  stringLightParts,
  woodpileGeometry,
} from './props';
import { type SkyHandle, createSky } from './sky';
import { type SnowfallHandle, createSnowfall } from './snowfall';
import { GeoBuilder, PoolBatch, disposeOwned, setEnvTime, tm } from './util';

export interface VillageEnvHandle extends ArtHandle<THREE.Group> {
  sky: SkyHandle;
  snowfall: SnowfallHandle;
  cabins: CabinHandle[];
  kiosk: KioskHandle;
  portal: PortalHandle;
  bonfire: BonfireHandle;
}

// ── clearance checks against the shared map (decor must stay off paths/colliders) ──

function hitsObstacle(o: Obstacle, x: number, z: number, r: number): boolean {
  const dx = x - o.x;
  const dz = z - o.z;
  if (o.kind === 'circle') return Math.hypot(dx, dz) < o.r + r;
  const c = Math.cos(o.rot);
  const s = Math.sin(o.rot);
  const lx = dx * c - dz * s;
  const lz = dx * s + dz * c;
  return Math.abs(lx) < o.hw + r && Math.abs(lz) < o.hd + r;
}

function hitsPath(p: PathDef, x: number, z: number, r: number): boolean {
  if (p.kind === 'disc') return Math.hypot(x - p.x, z - p.z) < p.r + r;
  if (p.kind === 'ring') {
    const d = Math.hypot(x - p.x, z - p.z);
    return d > p.r0 - r && d < p.r1 + r;
  }
  const ax = p.from.x;
  const az = p.from.z;
  const bx = p.to.x - ax;
  const bz = p.to.z - az;
  const l2 = bx * bx + bz * bz || 1;
  const t = Math.max(0, Math.min(1, ((x - ax) * bx + (z - az) * bz) / l2));
  return Math.hypot(x - (ax + bx * t), z - (az + bz * t)) < p.width / 2 + r;
}

/** Local offset (lx, lz) of a placement → world XZ. */
function toWorld(px: number, pz: number, rot: number, lx: number, lz: number): [number, number] {
  const c = Math.cos(rot);
  const s = Math.sin(rot);
  return [px + lx * c + lz * s, pz - lx * s + lz * c];
}

export function buildVillageEnvironment(map: VillageMapDef, q: QualitySettings): VillageEnvHandle {
  const group = new THREE.Group();
  group.name = 'village-env';
  const handles: ArtHandle<THREE.Object3D>[] = [];
  const own = <T extends ArtHandle<THREE.Object3D>>(h: T): T => {
    handles.push(h);
    group.add(h.object);
    return h;
  };

  const sky = own(createSky(q));
  own(createVillageGround(map, q));
  own(
    createForest({
      seed: 7,
      quality: q,
      inner: map.forestRing.inner,
      outer: map.forestRing.outer,
      extra: map.pines.map((p) => ({ x: p.x, z: p.z, scale: p.scale })),
      heightAt: villageGroundHeight,
    }),
  );

  // ── interactive set pieces ──
  const cabins = map.cabins.map((c, i) => {
    const h = own(createCabin(i * 7 + 3, q));
    h.object.position.set(c.x, 0, c.z);
    h.object.rotation.y = c.rot;
    return h;
  });
  const bonfire = own(createBonfire(q));
  bonfire.object.position.set(map.bonfire.x, 0, map.bonfire.z);
  const kiosk = own(createKiosk(q));
  kiosk.object.position.set(map.kiosk.x, 0, map.kiosk.z);
  kiosk.object.rotation.y = map.kiosk.rot;
  const portal = own(createPortal(q));
  portal.object.position.set(map.portal.x, 0, map.portal.z);
  portal.object.rotation.y = map.portal.rot;

  // ── static props batch ──
  const statics = new THREE.Group();
  statics.name = 'village-statics';
  group.add(statics);
  const b = new GeoBuilder();
  const pools = new PoolBatch();
  const kits: THREE.BufferGeometry[] = [];
  const kit = (g: THREE.BufferGeometry) => {
    kits.push(g);
    return g;
  };
  const place = (g: THREE.BufferGeometry, x: number, z: number, rot = 0, y = 0) => b.addStamped(g, tm(x, y, z, 0, rot, 0), true);
  const clear = (x: number, z: number, r: number) =>
    Math.hypot(x, z) + r < 29 && !map.obstacles.some((o) => hitsObstacle(o, x, z, r)) && !map.paths.some((p) => hitsPath(p, x, z, r));
  const skipped: string[] = [];
  /** Place a decor kit if its footprint (circle r, or a capsule of length `len` along local X) is clear. */
  const decor = (g: THREE.BufferGeometry, x: number, z: number, rot: number, r: number, len = 0) => {
    const n = len > 0 ? 3 : 1;
    for (let i = 0; i < n; i++) {
      const t = n === 1 ? 0 : (i / (n - 1) - 0.5) * len;
      const [sx, sz] = toWorld(x, z, rot, t, 0);
      if (!clear(sx, sz, r)) {
        skipped.push(`${x.toFixed(1)},${z.toFixed(1)}`);
        return false;
      }
    }
    place(g, x, z, rot);
    return true;
  };

  // lamps: ring lamps wear wreaths and face the tree, path lamps face their path
  const lampWreath = lampPostKit(q, { wreath: true, seed: 3 });
  const lampPlain = lampPostKit(q, { wreath: false, seed: 4 });
  kit(lampWreath.geometry);
  kit(lampPlain.geometry);
  map.lamps.forEach((l, i) => {
    const ring = Math.abs(Math.hypot(l.x, l.z) - 9.5) < 0.6;
    const k = ring ? lampWreath : lampPlain;
    const rot = ring ? Math.atan2(-l.x, -l.z) : Math.atan2(-l.x, 0);
    place(k.geometry, l.x, l.z, rot);
    for (const p of k.pools) pools.add(l.x + p.x, l.z + p.z, p.rx, p.rz, p.color, p.intensity * (i % 2 === 0 ? 1 : 0.92));
  });

  // snowmen (face the tree, per the map)
  map.snowmen.forEach((s, i) => {
    const g = kit(snowmanGeometry(100 + i * 17, q));
    place(g, s.x, s.z, s.rot);
  });

  // rocks
  map.rocks.forEach((r, i) => {
    const g = kit(rockGeometry(200 + i * 13, r.r, q.tier === 'low' ? 1 : 2));
    place(g, r.x, r.z, r.rot);
  });

  // benches around the bonfire (long axis X, facing the fire)
  const bench = kit(logBenchGeometry(5, q));
  for (const be of map.benches) place(bench, be.x, be.z, be.rot);

  // ── decor (validated against paths + colliders; skipped when blocked) ──
  const woodpile = kit(woodpileGeometry(61));
  for (const [ci, side] of [
    [0, -1],
    [1, 1],
  ] as [number, number][]) {
    const c = map.cabins[ci];
    if (!c) continue;
    const [x, z] = toWorld(c.x, c.z, c.rot, side * (c.hw + 0.75), -1.0);
    decor(woodpile, x, z, c.rot + Math.PI / 2, 0.45, 0.5);
  }
  {
    const k = map.kiosk;
    const [x, z] = toWorld(k.x, k.z, k.rot, -0.6, -(k.hd + 0.9));
    decor(kit(cratesGeometry(71)), x, z, k.rot, 0.5, 1.4);
  }
  const fence = kit(fenceGeometry(3.2, 81));
  const pond = map.pond;
  decor(fence, pond.x - pond.r - 1.5, pond.z + 0.6, Math.PI / 2, 0.25, 3.2);
  decor(fence, pond.x + pond.r + 1.5, pond.z + 0.6, -Math.PI / 2, 0.25, 3.2);
  decor(kit(sledGeometry()), pond.x - pond.r - 3.2, pond.z + 0.6, 0.5, 0.35, 0.8);
  decor(kit(snowballPileGeometry(91)), 4.6, 12.9, 0.3, 0.4);
  const cane = kit(candyCaneGeometry(1.5, 0.07));
  decor(cane, -2.25, -8.9, Math.PI, 0.25);
  decor(cane, 2.25, -8.9, 0, 0.25);
  const lantern = kit(groundLanternGeometry(41));
  const pathLanterns: [number, number][] = [];
  for (const z of [-11.2, -12.9, -16.6, -18.4]) for (const x of [-2.0, 2.0]) pathLanterns.push([x, z]);
  for (const [x, z] of pathLanterns) {
    if (decor(lantern, x, z, 0.4, 0.2)) pools.add(x, z, 0.95, 0.95, PALETTE.windowGlow, 0.32);
  }

  // ── string lights linking the ring lamps and lining the portal path ──
  const lampTop = (i: number): THREE.Vector3 | null => {
    const l = map.lamps[i];
    return l ? new THREE.Vector3(l.x, 2.52, l.z) : null;
  };
  const pillar = (s: number) =>
    new THREE.Vector3(map.portal.x + s * map.portal.pillarOffset * Math.cos(map.portal.rot), 2.95, map.portal.z - s * map.portal.pillarOffset * Math.sin(map.portal.rot));
  const ringIdx = (deg: number) =>
    map.lamps.findIndex((l) => Math.abs(Math.hypot(l.x, l.z) - 9.5) < 0.6 && Math.abs(((Math.atan2(l.x, -l.z) * 180) / Math.PI + 360) % 360 - deg) < 3);
  const pathIdx = (x: number, z: number) => map.lamps.findIndex((l) => Math.abs(l.x - x) < 0.1 && Math.abs(l.z - z) < 0.1);
  const strand = (pts: (THREE.Vector3 | null)[]): THREE.Vector3[] => pts.filter((p): p is THREE.Vector3 => p !== null);
  const strands: THREE.Vector3[][] = [
    strand([pillar(-1), lampTop(pathIdx(-2.4, -14.5)), lampTop(ringIdx(335)), lampTop(ringIdx(280)), lampTop(ringIdx(230))]),
    strand([pillar(1), lampTop(pathIdx(2.4, -14.5)), lampTop(ringIdx(25)), lampTop(ringIdx(80)), lampTop(ringIdx(130))]),
    strand([lampTop(pathIdx(-2.4, -14.5)), lampTop(pathIdx(2.4, -14.5))]),
    strand([lampTop(pathIdx(-2.4, 15.5)), lampTop(pathIdx(2.4, 15.5))]),
  ];
  const bulbs: BulbData = { positions: [], colors: [], phases: [], sizes: [] };
  strands.forEach((pts, i) => {
    if (pts.length < 2) return;
    const parts = stringLightParts(pts, q, { colors: i < 2 ? FESTIVE_BULBS : ['#ffd08a', '#ffbf2e', '#ff3048'], sag: i < 2 ? undefined : 0.35 });
    if (parts.wire) b.addStamped(parts.wire, null, false);
    bulbs.positions.push(...parts.bulbs.positions);
    bulbs.colors.push(...parts.bulbs.colors);
    bulbs.phases.push(...parts.bulbs.phases);
    bulbs.sizes.push(...parts.bulbs.sizes);
  });
  const bulbMat = createBulbMaterial();
  if (bulbs.positions.length > 0) statics.add(createBulbPoints(bulbs, bulbMat));

  const staticGeo = b.build();
  for (const g of kits) g.dispose();
  if (staticGeo) {
    const mesh = new THREE.Mesh(staticGeo, getSharedUberMaterial());
    mesh.castShadow = q.shadows;
    mesh.receiveShadow = q.shadows;
    mesh.name = 'village-props';
    statics.add(mesh);
  }
  const poolMesh = pools.build(getSharedPoolMaterial());
  if (poolMesh) statics.add(poolMesh);
  statics.userData.skippedDecor = skipped;

  const snowfall = own(createSnowfall(q));

  return {
    object: group,
    sky,
    snowfall,
    cabins,
    kiosk,
    portal,
    bonfire,
    update(dt: number, elapsed: number) {
      setEnvTime(elapsed);
      for (const h of handles) h.update?.(dt, elapsed);
    },
    dispose() {
      for (const h of handles) h.dispose?.();
      disposeOwned(statics);
    },
  };
}
