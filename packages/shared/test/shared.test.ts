import { describe, expect, it } from 'vitest';
import {
  ARENA_MAP,
  ClientActionSchema,
  PLAYER_RADIUS,
  VILLAGE_MAP,
  isWalkable,
  mulberry32,
  pickGiftSpawns,
  slideMove,
  InviteCodeSchema,
  PlayerNameSchema,
} from '../src';

describe('maps', () => {
  it('spawn points are walkable', () => {
    for (const s of VILLAGE_MAP.spawns) expect(isWalkable(VILLAGE_MAP, s.x, s.z, PLAYER_RADIUS)).toBe(true);
    expect(isWalkable(VILLAGE_MAP, VILLAGE_MAP.portalExit.x, VILLAGE_MAP.portalExit.z, PLAYER_RADIUS)).toBe(true);
    for (const s of [...ARENA_MAP.spawnsA, ...ARENA_MAP.spawnsB]) expect(isWalkable(ARENA_MAP, s.x, s.z, PLAYER_RADIUS)).toBe(true);
  });

  it('every gift spawn candidate is reachable and mirrored', () => {
    for (const [a, b] of ARENA_MAP.giftSpawnPairs) {
      expect(isWalkable(ARENA_MAP, a.x, a.z, 0.8)).toBe(true);
      expect(isWalkable(ARENA_MAP, b.x, b.z, 0.8)).toBe(true);
      expect(b.x).toBe(-a.x);
      expect(b.z).toBe(a.z);
    }
  });

  it('the portal trigger is reachable between the pillars', () => {
    expect(isWalkable(VILLAGE_MAP, VILLAGE_MAP.portal.x, VILLAGE_MAP.portal.z, PLAYER_RADIUS)).toBe(true);
  });

  it('gift spawns are deterministic per seed', () => {
    const a = pickGiftSpawns(42, 20, mulberry32);
    const b = pickGiftSpawns(42, 20, mulberry32);
    expect(a).toEqual(b);
    expect(new Set(a.map((p) => `${p.x},${p.z}`)).size).toBe(20);
  });
});

describe('collision', () => {
  it('slides around the tree instead of passing through it', () => {
    const r = slideMove(VILLAGE_MAP, 0, 6, 0, -6, PLAYER_RADIUS);
    expect(Math.hypot(r.x, r.z)).toBeGreaterThanOrEqual(2.4 + PLAYER_RADIUS - 1e-3);
  });

  it('stays inside the play circle', () => {
    const r = slideMove(VILLAGE_MAP, 0, 10, 0, 60, PLAYER_RADIUS);
    expect(Math.hypot(r.x, r.z)).toBeLessThanOrEqual(28 - PLAYER_RADIUS + 1e-6);
  });

  it('cannot slide into a rotated cabin box', () => {
    const cabin = VILLAGE_MAP.cabins[0]!;
    const r = slideMove(VILLAGE_MAP, 0, 0.0001 - 9, cabin.x, cabin.z, PLAYER_RADIUS);
    expect(isWalkable(VILLAGE_MAP, r.x, r.z, PLAYER_RADIUS - 0.01)).toBe(true);
  });
});

describe('protocol', () => {
  it('validates actions', () => {
    expect(ClientActionSchema.safeParse({ action: 'move', roomId: 'village:v_abcdefgh12', x: 1, z: 2, dir: 0, seq: 1 }).success).toBe(true);
    expect(ClientActionSchema.safeParse({ action: 'move', roomId: 'village:../../etc', x: 1, z: 2, dir: 0, seq: 1 }).success).toBe(false);
    expect(ClientActionSchema.safeParse({ action: 'decorate', slotId: 12, itemId: 'star', version: 0 }).success).toBe(false);
    expect(ClientActionSchema.safeParse({ action: 'nope' }).success).toBe(false);
  });

  it('normalizes names and invite codes', () => {
    expect(PlayerNameSchema.parse('  Anu   K ')).toBe('Anu K');
    expect(PlayerNameSchema.safeParse('<script>').success).toBe(false);
    expect(InviteCodeSchema.parse('ab3-k9z')).toBe('AB3K9Z');
  });
});
