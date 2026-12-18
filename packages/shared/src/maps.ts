/**
 * Map definitions shared by the 3D client (visual layout) and the server
 * (collision/proximity validation). Coordinates are meters on the ground plane:
 * +X = east, +Z = south, Y is up (ground is y = 0 inside the play area).
 *
 * Heading convention ("dir"): forward vector = (sin(dir), cos(dir)) on X/Z.
 * dir = 0 faces south (+Z), dir = π faces north (−Z). In Three.js this is
 * simply `object.rotation.y = dir` for a model whose local forward is +Z.
 */

export interface Vec2 {
  x: number;
  z: number;
}

export interface CircleObstacle {
  kind: 'circle';
  x: number;
  z: number;
  r: number;
  tag?: string;
}

export interface BoxObstacle {
  kind: 'box';
  x: number;
  z: number;
  /** half width along local X */
  hw: number;
  /** half depth along local Z */
  hd: number;
  /** rotation around Y (radians), Three.js convention */
  rot: number;
  tag?: string;
}

export type Obstacle = CircleObstacle | BoxObstacle;

export type PlayArea =
  | { kind: 'circle'; x: number; z: number; r: number }
  | { kind: 'rect'; minX: number; maxX: number; minZ: number; maxZ: number };

export interface SpawnPoint extends Vec2 {
  dir: number;
}

export interface Placement extends Vec2 {
  rot: number;
}

export type PathDef =
  | { kind: 'ring'; x: number; z: number; r0: number; r1: number }
  | { kind: 'line'; from: Vec2; to: Vec2; width: number }
  | { kind: 'disc'; x: number; z: number; r: number };

export interface MapBase {
  id: 'village' | 'arena';
  play: PlayArea;
  obstacles: Obstacle[];
}

export interface VillageMapDef extends MapBase {
  id: 'village';
  spawns: SpawnPoint[];
  portalExit: SpawnPoint;
  tree: Vec2 & { r: number };
  portal: Placement & { triggerR: number; pillarOffset: number };
  bonfire: Vec2 & { r: number };
  benches: Placement[];
  kiosk: Placement & { hw: number; hd: number; interactR: number };
  /** Four member cabins; index i belongs to the i-th member (by join order). */
  cabins: (Placement & { hw: number; hd: number })[];
  lamps: Vec2[];
  snowmen: Placement[];
  pines: (Vec2 & { scale: number })[];
  rocks: (Vec2 & { r: number; rot: number })[];
  pond: Vec2 & { r: number };
  paths: PathDef[];
  /** Inner/outer radius of the decorative forest ring outside the play area. */
  forestRing: { inner: number; outer: number };
}

export interface ArenaMapDef extends MapBase {
  id: 'arena';
  spawnsA: SpawnPoint[];
  spawnsB: SpawnPoint[];
  stage: Vec2 & { w: number; d: number };
  centerpiece: Vec2 & { r: number };
  forts: (Placement & { hw: number; hd: number })[];
  iceBlocks: (Placement & { half: number })[];
  pillars: (Vec2 & { r: number })[];
  giftPiles: (Vec2 & { r: number })[];
  /** Mirror-symmetric gift spawn pairs (east point, west point) so both teams get a fair field. */
  giftSpawnPairs: [Vec2, Vec2][];
  forestRing: { inner: number; outer: number };
}

export type MapDef = VillageMapDef | ArenaMapDef;

// ── helpers ─────────────────────────────────────────────────────────────────

const DEG = Math.PI / 180;
const r2 = (n: number) => Math.round(n * 100) / 100;

/** Polar → XZ. Angle in degrees, clockwise from north (−Z) toward east (+X). */
export function polar(deg: number, r: number, cx = 0, cz = 0): Vec2 {
  return { x: r2(cx + r * Math.sin(deg * DEG)), z: r2(cz - r * Math.cos(deg * DEG)) };
}

/** Rotation (rotation.y) that makes a model's local +Z face the target point. */
export function faceToward(from: Vec2, to: Vec2): number {
  return Math.atan2(to.x - from.x, to.z - from.z);
}

// ── Village ─────────────────────────────────────────────────────────────────

const CENTER: Vec2 = { x: 0, z: 0 };
const CABIN_HW = 3.0;
const CABIN_HD = 2.5;

function buildVillage(): VillageMapDef {
  const cabinSpots: [number, number][] = [
    [310, 17], // north-west
    [50, 17], // north-east
    [210, 19], // south-west
    [150, 19], // south-east
  ];
  const cabins = cabinSpots.map(([deg, r]) => {
    const p = polar(deg, r);
    return { ...p, rot: faceToward(p, CENTER), hw: CABIN_HW, hd: CABIN_HD };
  });

  const bonfire = { ...polar(110, 13), r: 1.2 };
  const benches = [90, 210, 330].map((deg) => {
    const p = polar(deg, 3.0, bonfire.x, bonfire.z);
    return { ...p, rot: faceToward(p, bonfire) };
  });

  const kioskPos = polar(250, 13);
  const kiosk = { ...kioskPos, rot: faceToward(kioskPos, CENTER), hw: 2.1, hd: 1.2, interactR: 4.2 };

  const portal = { x: 0, z: -20, rot: 0, triggerR: 1.7, pillarOffset: 2.1 };

  const lamps: Vec2[] = [
    ...[25, 80, 130, 230, 280, 335].map((deg) => polar(deg, 9.5)),
    { x: -2.4, z: -14.5 },
    { x: 2.4, z: -14.5 },
    { x: -2.4, z: 15.5 },
    { x: 2.4, z: 15.5 },
  ];

  const snowmenPos: Vec2[] = [
    { x: 6, z: 12 },
    { x: -20.5, z: -2 },
    { x: 20.5, z: -2 },
  ];
  const snowmen = snowmenPos.map((p) => ({ ...p, rot: faceToward(p, CENTER) }));

  const pines = (
    [
      [20, 25, 1.0],
      [340, 25, 1.1],
      [85, 24, 0.9],
      [275, 24, 1.0],
      [120, 25, 1.15],
      [240, 25, 0.95],
      [165, 26, 1.05],
      [195, 26, 0.9],
      [35, 26, 1.2],
      [325, 26, 1.0],
    ] as [number, number, number][]
  ).map(([deg, r, scale]) => ({ ...polar(deg, r), scale }));

  const rocks = [
    { x: -17.5, z: -17.5, r: 0.9, rot: 0.4 },
    { x: 17.8, z: -16.8, r: 0.7, rot: 1.9 },
    { x: -24.5, z: 5.5, r: 0.8, rot: 2.6 },
    { x: 24.2, z: 6.2, r: 0.9, rot: 0.9 },
    { x: 4.5, z: -25.5, r: 0.6, rot: 3.3 },
  ];

  const pond = { x: 0, z: 22, r: 4.2 };

  const paths: PathDef[] = [
    { kind: 'ring', x: 0, z: 0, r0: 5.4, r1: 8.3 },
    { kind: 'line', from: { x: 0, z: -8 }, to: { x: 0, z: -18.6 }, width: 3.2 },
    { kind: 'line', from: { x: 0, z: 8 }, to: { x: 0, z: 18.2 }, width: 2.8 },
    ...cabinSpots.map(([deg, r]) => ({
      kind: 'line' as const,
      from: polar(deg, 8),
      to: polar(deg, r - CABIN_HD - 0.4),
      width: 2.2,
    })),
    { kind: 'line', from: polar(110, 8), to: polar(110, 10.2), width: 2.4 },
    { kind: 'disc', x: bonfire.x, z: bonfire.z, r: 4.6 },
    { kind: 'line', from: polar(250, 8), to: polar(250, 11.2), width: 2.6 },
    { kind: 'disc', ...polar(250, 10.6), r: 2.2 },
  ];

  const obstacles: Obstacle[] = [
    { kind: 'circle', x: 0, z: 0, r: 2.4, tag: 'tree' },
    { kind: 'circle', x: bonfire.x, z: bonfire.z, r: bonfire.r, tag: 'bonfire' },
    ...benches.map((b) => ({ kind: 'box' as const, x: b.x, z: b.z, hw: 1.1, hd: 0.3, rot: b.rot, tag: 'bench' })),
    { kind: 'box', x: kiosk.x, z: kiosk.z, hw: kiosk.hw, hd: kiosk.hd, rot: kiosk.rot, tag: 'kiosk' },
    ...cabins.map((c, i) => ({ kind: 'box' as const, x: c.x, z: c.z, hw: c.hw, hd: c.hd, rot: c.rot, tag: `cabin${i}` })),
    { kind: 'circle', x: portal.x - portal.pillarOffset, z: portal.z, r: 0.55, tag: 'portal' },
    { kind: 'circle', x: portal.x + portal.pillarOffset, z: portal.z, r: 0.55, tag: 'portal' },
    ...lamps.map((l) => ({ kind: 'circle' as const, x: l.x, z: l.z, r: 0.22, tag: 'lamp' })),
    ...snowmen.map((s) => ({ kind: 'circle' as const, x: s.x, z: s.z, r: 0.75, tag: 'snowman' })),
    ...pines.map((p) => ({ kind: 'circle' as const, x: p.x, z: p.z, r: r2(0.9 * p.scale), tag: 'pine' })),
    ...rocks.map((k) => ({ kind: 'circle' as const, x: k.x, z: k.z, r: k.r, tag: 'rock' })),
  ];

  return {
    id: 'village',
    play: { kind: 'circle', x: 0, z: 0, r: 28 },
    obstacles,
    spawns: [
      { x: -1.5, z: 11, dir: Math.PI },
      { x: 1.5, z: 11, dir: Math.PI },
      { x: -3, z: 12.5, dir: Math.PI },
      { x: 3, z: 12.5, dir: Math.PI },
    ],
    portalExit: { x: 0, z: -16.5, dir: 0 },
    tree: { x: 0, z: 0, r: 2.4 },
    portal,
    bonfire,
    benches,
    kiosk,
    cabins,
    lamps,
    snowmen,
    pines,
    rocks,
    pond,
    paths,
    forestRing: { inner: 29.5, outer: 70 },
  };
}

// ── Arena (Festival Plaza) ──────────────────────────────────────────────────

function mirror(p: Vec2): Vec2 {
  return { x: -p.x, z: p.z };
}

function buildArena(): ArenaMapDef {
  const forts = [
    { x: 12, z: -9, rot: 0, hw: 2.6, hd: 0.6 },
    { x: 12, z: 9, rot: 0, hw: 2.6, hd: 0.6 },
  ];
  const iceBlocks = [
    { x: 6, z: -12.5, rot: Math.PI / 7, half: 1 },
    { x: 6, z: 12.5, rot: -Math.PI / 7, half: 1 },
    { x: 14.5, z: 0, rot: Math.PI / 4, half: 1 },
  ];
  const pillarsEast = [
    { x: 4.5, z: -5, r: 0.35 },
    { x: 4.5, z: 5, r: 0.35 },
  ];
  const allForts = [...forts, ...forts.map((f) => ({ ...f, x: -f.x, rot: -f.rot }))];
  const allBlocks = [...iceBlocks, ...iceBlocks.map((b) => ({ ...b, x: -b.x, rot: -b.rot }))];
  const pillars = [...pillarsEast, ...pillarsEast.map((p) => ({ ...p, x: -p.x }))];
  const giftPiles = [
    { x: 0, z: -14.5, r: 1.3 },
    { x: 0, z: 14.5, r: 1.3 },
  ];
  const centerpiece = { x: 0, z: 0, r: 2.3 };

  const east: Vec2[] = [
    { x: 2.2, z: -16.2 },
    { x: 3.0, z: -9.5 },
    { x: 1.8, z: -5.8 },
    { x: 7.5, z: -6.5 },
    { x: 9.5, z: -14.5 },
    { x: 13.5, z: -15.5 },
    { x: 17.5, z: -12.0 },
    { x: 20.5, z: -16.5 },
    { x: 12.0, z: -4.5 },
    { x: 19.5, z: -6.5 },
    { x: 7.5, z: 1.5 },
    { x: 10.8, z: 3.8 },
    { x: 2.5, z: 7.0 },
    { x: 7.0, z: 9.0 },
    { x: 3.2, z: 11.5 },
    { x: 10.0, z: 14.8 },
    { x: 15.0, z: 12.5 },
    { x: 20.0, z: 9.5 },
    { x: 17.5, z: 5.5 },
    { x: 20.5, z: 16.0 },
    { x: 5.5, z: -1.5 },
    { x: 14.5, z: -10.8 },
  ];
  const giftSpawnPairs = east.map((p) => [p, mirror(p)] as [Vec2, Vec2]);

  const obstacles: Obstacle[] = [
    { kind: 'circle', x: centerpiece.x, z: centerpiece.z, r: centerpiece.r, tag: 'centerpiece' },
    ...allForts.map((f) => ({ kind: 'box' as const, x: f.x, z: f.z, hw: f.hw, hd: f.hd, rot: f.rot, tag: 'fort' })),
    ...allBlocks.map((b) => ({ kind: 'box' as const, x: b.x, z: b.z, hw: b.half, hd: b.half, rot: b.rot, tag: 'ice' })),
    ...pillars.map((p) => ({ kind: 'circle' as const, x: p.x, z: p.z, r: p.r, tag: 'pillar' })),
    ...giftPiles.map((g) => ({ kind: 'circle' as const, x: g.x, z: g.z, r: g.r, tag: 'giftpile' })),
  ];

  return {
    id: 'arena',
    play: { kind: 'rect', minX: -22, maxX: 22, minZ: -18, maxZ: 18 },
    obstacles,
    spawnsA: [
      { x: -18.5, z: -2, dir: Math.PI / 2 },
      { x: -18.5, z: 2, dir: Math.PI / 2 },
      { x: -20.5, z: 0, dir: Math.PI / 2 },
      { x: -20.5, z: 4, dir: Math.PI / 2 },
    ],
    spawnsB: [
      { x: 18.5, z: -2, dir: -Math.PI / 2 },
      { x: 18.5, z: 2, dir: -Math.PI / 2 },
      { x: 20.5, z: 0, dir: -Math.PI / 2 },
      { x: 20.5, z: 4, dir: -Math.PI / 2 },
    ],
    stage: { x: 0, z: -22.5, w: 18, d: 4 },
    centerpiece,
    forts: allForts,
    iceBlocks: allBlocks,
    pillars,
    giftPiles,
    giftSpawnPairs,
    forestRing: { inner: 34, outer: 75 },
  };
}

export const VILLAGE_MAP: VillageMapDef = buildVillage();
export const ARENA_MAP: ArenaMapDef = buildArena();

export function mapForRoom(roomId: string): MapDef {
  return roomId.startsWith('arena:') ? ARENA_MAP : VILLAGE_MAP;
}

/** Pick `count` gift positions (pairs first, mirror-fair) from a server seed. */
export function pickGiftSpawns(seed: number, count: number, rnd: (seed: number) => () => number): Vec2[] {
  const pairs = ARENA_MAP.giftSpawnPairs.slice();
  const r = rnd(seed);
  for (let i = pairs.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    const t = pairs[i]!;
    pairs[i] = pairs[j]!;
    pairs[j] = t;
  }
  const out: Vec2[] = [];
  for (const [a, b] of pairs) {
    if (out.length < count) out.push(a);
    if (out.length < count) out.push(b);
    if (out.length >= count) break;
  }
  return out;
}
