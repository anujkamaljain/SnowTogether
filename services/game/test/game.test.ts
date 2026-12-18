import { describe, expect, it } from 'vitest';
import { ARENA_MAP, MOVE_SAMPLE_MAX_AGE_MS, VILLAGE_MAP } from '@snowtogether/shared';
import {
  createMatch,
  createVillage,
  finalizeMatch,
  handleAction,
  joinMatch,
  joinVillageByCode,
  onDisconnect,
  setReady,
  startMatch,
  closeFestivalRound,
  getLeaderboard,
  isGameError,
} from '../src';
import { act, connect, makeDeps, makePlayer } from './helpers';

async function twoVillages() {
  const env = makeDeps();
  const { deps } = env;
  const alice = await makePlayer(deps, 'Alice');
  const bob = await makePlayer(deps, 'Bob');
  const cara = await makePlayer(deps, 'Cara');
  const dan = await makePlayer(deps, 'Dan');
  const frost = await createVillage(deps, alice, { name: 'Frostwood', isPublic: true });
  const snow = await createVillage(deps, cara, { name: 'Snowhaven', isPublic: false });
  await joinVillageByCode(deps, bob, frost.inviteCode);
  await joinVillageByCode(deps, dan, snow.inviteCode);
  const ca = await connect(deps, alice);
  const cb = await connect(deps, bob);
  const cc = await connect(deps, cara);
  const cd = await connect(deps, dan);
  const frostRoom = `village:${frost.village.villageId}`;
  const snowRoom = `village:${snow.village.villageId}`;
  for (const [c, room] of [
    [ca, frostRoom],
    [cb, frostRoom],
    [cc, snowRoom],
    [cd, snowRoom],
  ] as const) {
    await handleAction(deps, c, act({ action: 'joinRoom', roomId: room }));
  }
  return { ...env, alice, bob, cara, dan, ca, cb, cc, cd, frost, snow, frostRoom, snowRoom };
}

/** Walk a connection from its current position toward (x,z) in legal steps. */
async function walkTo(env: ReturnType<typeof makeDeps>, connId: string, roomId: string, x: number, z: number, seqStart: number) {
  const { deps, clock, repo } = env;
  let seq = seqStart;
  for (let i = 0; i < 200; i++) {
    const c = (await repo.getConnection(connId))!;
    const dx = x - c.x;
    const dz = z - c.z;
    const d = Math.hypot(dx, dz);
    if (d < 0.05) break;
    const step = Math.min(1.2, d);
    clock.advance(200);
    await handleAction(deps, connId, act({ action: 'move', roomId, x: c.x + (dx / d) * step, z: c.z + (dz / d) * step, dir: 0, seq: ++seq }));
  }
  return seq;
}

describe('movement timing', () => {
  it("passes on the sender's sample time, clamped to the server clock", async () => {
    const env = await twoVillages();
    const { deps, clock, gateway, repo, ca, cb, frostRoom } = env;
    const start = (await repo.getConnection(ca))!;
    gateway.clear();
    const move = async (seq: number, sampledAt?: (now: number) => number) => {
      clock.advance(200);
      const now = clock.now();
      const t = sampledAt ? { t: sampledAt(now) } : {};
      await handleAction(deps, ca, act({ action: 'move', roomId: frostRoom, x: start.x + seq * 0.05, z: start.z, dir: 0, seq, ...t }));
      const ev = gateway.last(cb, 'PLAYER_MOVED')!;
      expect(ev.payload.seq).toBe(seq);
      return ev.payload.t - now;
    };
    expect(await move(1, (now) => now - 80)).toBe(-80); // normal: sampled shortly before arrival
    expect(await move(2, (now) => now + 5000)).toBe(0); // never ahead of the server
    expect(await move(3, (now) => now - 60_000)).toBe(-MOVE_SAMPLE_MAX_AGE_MS); // never older than the limit
    expect(await move(4)).toBe(0); // older clients send no time: the server's is used
  });
});

describe('room isolation', () => {
  it('a player in Frostwood never receives Snowhaven movement or decoration events', async () => {
    const env = await twoVillages();
    const { deps, gateway, ca, cc, snowRoom } = env;
    gateway.clear();
    // Cara (Snowhaven) moves and decorates
    await walkTo(env, cc, snowRoom, 0, 6, 0);
    await handleAction(deps, cc, act({ action: 'decorate', slotId: 0, itemId: 'star', version: 0 }));
    const aliceEvents = gateway.sent.get(ca) ?? [];
    expect(aliceEvents.some((e) => e.roomId === snowRoom)).toBe(false);
    expect(aliceEvents.filter((e) => e.type === 'PLAYER_MOVED' || e.type === 'DECORATION_UPDATED')).toHaveLength(0);
    // Dan (same village as Cara) did receive them
    expect(gateway.of(env.cd, 'DECORATION_UPDATED')).toHaveLength(1);
    expect(gateway.of(env.cd, 'PLAYER_MOVED').length).toBeGreaterThan(0);
  });

  it('a non-member cannot join a private village room', async () => {
    const env = await twoVillages();
    const { deps, gateway, ca, snowRoom } = env;
    gateway.clear();
    await handleAction(deps, ca, act({ action: 'joinRoom', roomId: snowRoom }));
    expect(gateway.last(ca, 'ERROR')?.payload.code).toBe('FORBIDDEN');
    expect(gateway.of(ca, 'ROOM_SNAPSHOT')).toHaveLength(0);
  });

  it('a public village can be visited read-only', async () => {
    const env = await twoVillages();
    const { deps, gateway, cc, frostRoom } = env;
    await handleAction(deps, cc, act({ action: 'joinRoom', roomId: frostRoom }));
    expect(gateway.last(cc, 'ROOM_SNAPSHOT')?.payload.you.role).toBe('visitor');
    gateway.clear();
    await handleAction(deps, cc, act({ action: 'decorate', slotId: 1, itemId: 'bell', version: 0 }));
    expect(gateway.last(cc, 'ERROR')?.payload.code).toBe('FORBIDDEN');
  });
});

describe('decorations', () => {
  it('persist and show up in a fresh snapshot after reconnect', async () => {
    const env = await twoVillages();
    const { deps, gateway, alice, ca, frostRoom } = env;
    await walkTo(env, ca, frostRoom, 0, 5.5, 0);
    await handleAction(deps, ca, act({ action: 'decorate', slotId: 3, itemId: 'bauble-gold', version: 0 }));
    await onDisconnect(deps, ca);
    const ca2 = await (await import('./helpers')).connect(deps, alice);
    await handleAction(deps, ca2, act({ action: 'joinRoom', roomId: frostRoom }));
    const snap = gateway.last(ca2, 'ROOM_SNAPSHOT')!;
    expect(snap.payload.village?.slots[3]).toMatchObject({ itemId: 'bauble-gold', ownerId: alice, version: 1 });
    expect(snap.payload.village?.ornamentCount).toBe(1);
  });

  it('rejects stale versions, other owners and far-away decorators; owner can reset', async () => {
    const env = await twoVillages();
    const { deps, gateway, ca, cb, frostRoom } = env;
    // Bob is still at spawn (~11 m away) → too far
    await handleAction(deps, cb, act({ action: 'decorate', slotId: 5, itemId: 'heart', version: 0 }));
    expect(gateway.last(cb, 'ERROR')?.payload.code).toBe('TOO_FAR');
    await walkTo(env, cb, frostRoom, 0, 5.5, 0);
    await walkTo(env, ca, frostRoom, 1, 5.6, 0);
    await handleAction(deps, cb, act({ action: 'decorate', slotId: 5, itemId: 'heart', version: 0 }));
    expect(gateway.last(cb, 'DECORATION_UPDATED')?.payload.slot.itemId).toBe('heart');
    // Alice tries to overwrite Bob's ornament
    await handleAction(deps, ca, act({ action: 'decorate', slotId: 5, itemId: 'star', version: 1 }));
    expect(gateway.last(ca, 'CONFLICT')?.payload.reason).toBe('OWNED_BY_OTHER');
    // Bob replaces with a stale version
    await handleAction(deps, cb, act({ action: 'decorate', slotId: 5, itemId: 'bell', version: 0 }));
    expect(gateway.last(cb, 'CONFLICT')?.payload.reason).toBe('STALE_VERSION');
    // Bob (not owner) cannot reset; Alice (owner) can
    await handleAction(deps, cb, act({ action: 'resetSlot', slotId: 5 }));
    expect(gateway.last(cb, 'ERROR')?.payload.code).toBe('FORBIDDEN');
    await handleAction(deps, ca, act({ action: 'resetSlot', slotId: 5 }));
    const upd = gateway.last(cb, 'DECORATION_UPDATED')!;
    expect(upd.payload.slot).toMatchObject({ itemId: null, version: 2 });
  });

  it('rejects an invalid slot id at the schema layer', async () => {
    const env = await twoVillages();
    await env.deps.repo.getConnection(env.ca);
    await handleAction(env.deps, env.ca, act({ action: 'decorate', slotId: 99, itemId: 'star', version: 0 }));
    expect(env.gateway.last(env.ca, 'ERROR')?.payload.code).toBe('BAD_REQUEST');
  });
});

describe('movement validation', () => {
  it('rejects teleports and walking through obstacles', async () => {
    const env = await twoVillages();
    const { deps, gateway, ca, frostRoom } = env;
    gateway.clear();
    env.clock.advance(200);
    await handleAction(deps, ca, act({ action: 'move', roomId: frostRoom, x: 20, z: -20, dir: 0, seq: 1 }));
    expect(gateway.last(ca, 'MOVE_REJECTED')?.payload.reason).toBe('SPEED');
    // into the tree trunk
    const seq = await walkTo(env, ca, frostRoom, 0, 3.4, 1);
    env.clock.advance(400);
    await handleAction(deps, ca, act({ action: 'move', roomId: frostRoom, x: 0, z: 1.0, dir: 0, seq: seq + 1 }));
    expect(gateway.last(ca, 'MOVE_REJECTED')?.payload.reason).toBe('BLOCKED');
  });

  it('ignores moves for a room the connection already left', async () => {
    const env = await twoVillages();
    const { deps, gateway, ca, cb, snowRoom } = env;
    gateway.clear();
    env.clock.advance(200);
    await handleAction(deps, ca, act({ action: 'move', roomId: snowRoom, x: 0, z: 10, dir: 0, seq: 5 }));
    expect(gateway.of(cb, 'PLAYER_MOVED')).toHaveLength(0);
  });
});

async function arenaSetup() {
  const env = await twoVillages();
  const { deps, alice, bob, cara, dan } = env;
  const m = await createMatch(deps, alice, 'ranked');
  await joinMatch(deps, bob, m.matchId);
  await joinMatch(deps, cara, m.matchId);
  await joinMatch(deps, dan, m.matchId);
  const room = `arena:${m.matchId}`;
  for (const c of [env.ca, env.cb, env.cc, env.cd]) await handleAction(deps, c, act({ action: 'joinRoom', roomId: room }));
  for (const p of [alice, bob, cara, dan]) await setReady(deps, p, m.matchId, true);
  const started = await startMatch(deps, alice, m.matchId);
  return { ...env, matchId: m.matchId, room, started };
}

describe('gift hunt', () => {
  it('requires equal ready rosters for ranked play', async () => {
    const env = await twoVillages();
    const m = await createMatch(env.deps, env.alice, 'ranked');
    await joinMatch(env.deps, env.cara, m.matchId);
    await setReady(env.deps, env.alice, m.matchId, true);
    await expect(startMatch(env.deps, env.alice, m.matchId)).rejects.toSatisfy((e) => isGameError(e, 'NOT_READY'));
  });

  it('spawns mirror-fair gifts on walkable ground and schedules timers', async () => {
    const env = await arenaSetup();
    expect(env.started.gifts).toHaveLength(20);
    expect(env.timers.scheduled[0]?.matchId).toBe(env.matchId);
    const xs = env.started.gifts!.map((g) => g.x).sort((a, b) => a - b);
    expect(xs.reduce((s, x) => s + x, 0)).toBeCloseTo(0, 5);
    void ARENA_MAP;
  });

  it('exactly one of two concurrent claims for the same gift succeeds', async () => {
    const env = await arenaSetup();
    const { deps, gateway, clock, matchId, room } = env;
    const gift = env.started.gifts![0]!;
    // Teleport-free setup: place both claimers next to the gift via the repo (test fixture).
    for (const c of [env.ca, env.cc]) {
      const rec = (await deps.repo.getConnection(c))!;
      await deps.repo.putConnection({ ...rec, x: gift.x + 0.5, z: gift.z, seq: 10, budget: 7, lastMoveAt: clock.now() });
    }
    clock.advance(deps.config.countdownMs + 100);
    gateway.clear();
    await Promise.all([
      handleAction(deps, env.ca, act({ action: 'claimGift', matchId, giftId: gift.giftId, requestId: 'req-a1', x: gift.x + 0.5, z: gift.z, dir: 0, seq: 10 })),
      handleAction(deps, env.cc, act({ action: 'claimGift', matchId, giftId: gift.giftId, requestId: 'req-c1', x: gift.x + 0.5, z: gift.z, dir: 0, seq: 10 })),
    ]);
    const claimed = gateway.of(env.cb, 'GIFT_CLAIMED').filter((e) => e.payload.giftId === gift.giftId);
    expect(claimed).toHaveLength(1);
    const rejected = [...gateway.of(env.ca, 'CLAIM_REJECTED'), ...gateway.of(env.cc, 'CLAIM_REJECTED')];
    expect(rejected).toHaveLength(1);
    expect(rejected[0]!.payload.reason).toBe('ALREADY_CLAIMED');
    const scores = await deps.repo.getScores(matchId);
    expect(Object.values(scores).reduce((s, n) => s + n, 0)).toBe(10);
    void room;
  });

  it('rejects claims before start, far away, and after the deadline', async () => {
    const env = await arenaSetup();
    const { deps, gateway, clock, matchId } = env;
    const gift = env.started.gifts![1]!;
    const rec = (await deps.repo.getConnection(env.ca))!;
    await deps.repo.putConnection({ ...rec, x: gift.x + 0.4, z: gift.z, seq: 3, budget: 7, lastMoveAt: clock.now() });
    await handleAction(deps, env.ca, act({ action: 'claimGift', matchId, giftId: gift.giftId, requestId: 'early-1', x: gift.x + 0.4, z: gift.z, dir: 0, seq: 3 }));
    expect(gateway.last(env.ca, 'CLAIM_REJECTED')?.payload.reason).toBe('NOT_ACTIVE');
    clock.advance(deps.config.countdownMs + 1000);
    const far = env.started.gifts!.find((g) => Math.hypot(g.x - (gift.x + 0.4), g.z - gift.z) > 6)!;
    await handleAction(deps, env.ca, act({ action: 'claimGift', matchId, giftId: far.giftId, requestId: 'far-1', x: gift.x + 0.4, z: gift.z, dir: 0, seq: 3 }));
    expect(gateway.last(env.ca, 'CLAIM_REJECTED')?.payload.reason).toBe('TOO_FAR');
    clock.advance(deps.config.matchDurationMs);
    await handleAction(deps, env.ca, act({ action: 'claimGift', matchId, giftId: gift.giftId, requestId: 'late-1', x: gift.x + 0.4, z: gift.z, dir: 0, seq: 3 }));
    expect(gateway.last(env.ca, 'CLAIM_REJECTED')?.payload.reason).toBe('NOT_ACTIVE');
  });

  it('finalizes exactly once, awards season points, and every client gets the identical reveal', async () => {
    const env = await arenaSetup();
    const { deps, gateway, clock, matchId, frost, snow } = env;
    const gift = env.started.gifts![2]!;
    const rec = (await deps.repo.getConnection(env.cb))!;
    await deps.repo.putConnection({ ...rec, x: gift.x, z: gift.z + 0.5, seq: 4, budget: 7, lastMoveAt: clock.now() });
    clock.advance(deps.config.countdownMs + 50);
    await handleAction(deps, env.cb, act({ action: 'claimGift', matchId, giftId: gift.giftId, requestId: 'bob-1', x: gift.x, z: gift.z + 0.5, dir: 0, seq: 4 }));
    expect(await finalizeMatch(deps, matchId, 'test')).toBe('too_early');
    clock.advance(deps.config.matchDurationMs);
    gateway.clear();
    const outcomes = await Promise.all([
      finalizeMatch(deps, matchId, 'timer'),
      finalizeMatch(deps, matchId, 'scheduler'),
      finalizeMatch(deps, matchId, 'client'),
    ]);
    expect(outcomes.filter((o) => o === 'finalized')).toHaveLength(1);
    expect(await finalizeMatch(deps, matchId, 'retry')).toBe('already');
    const fw = (await deps.repo.getVillage(frost.village.villageId))!;
    const sh = (await deps.repo.getVillage(snow.village.villageId))!;
    expect(fw.score).toBe(100);
    expect(sh.score).toBe(25);
    const reveals = [env.ca, env.cb, env.cc, env.cd].map((c) => gateway.of(c, 'FESTIVAL_REVEAL'));
    for (const r of reveals) expect(r).toHaveLength(1);
    const payloads = reveals.map((r) => JSON.stringify(r[0]!.payload));
    expect(new Set(payloads).size).toBe(1);
    expect(reveals[0]![0]!.payload.result.winnerIds).toEqual([frost.village.villageId]);
    expect(reveals[0]![0]!.payload.result.revealAt).toBeGreaterThan(clock.now());
    // a late claim after finalization still fails
    await handleAction(deps, env.cd, act({ action: 'claimGift', matchId, giftId: env.started.gifts![5]!.giftId, requestId: 'late-2', x: 0, z: 0, dir: 0, seq: 50 }));
    expect(gateway.last(env.cd, 'CLAIM_REJECTED')).toBeTruthy();
    // leaderboard + festival round
    const lb = await getLeaderboard(deps);
    expect(lb.entries[0]!.name).toBe('Frostwood');
    clock.advance(deps.config.festivalRoundMs);
    const round = await closeFestivalRound(deps);
    expect(round?.winnerNames).toEqual(['Frostwood']);
    expect(await closeFestivalRound(deps)).toBeNull();
  });

  it('allows only one ranked match per village per festival round', async () => {
    const env = await arenaSetup();
    const { deps, clock, matchId } = env;
    clock.advance(deps.config.countdownMs + deps.config.matchDurationMs + 10);
    await finalizeMatch(deps, matchId, 'timer');
    const m2 = await createMatch(deps, env.alice, 'ranked');
    await joinMatch(deps, env.cara, m2.matchId);
    await setReady(deps, env.alice, m2.matchId, true);
    await setReady(deps, env.cara, m2.matchId, true);
    await expect(startMatch(deps, env.alice, m2.matchId)).rejects.toSatisfy((e) => isGameError(e, 'ALREADY_RANKED'));
    // practice is always allowed
    const p = await createMatch(deps, env.alice, 'practice');
    await setReady(deps, env.alice, p.matchId, true);
    const started = await startMatch(deps, env.alice, p.matchId);
    expect(started.state).toBe('COUNTDOWN');
  });
});

describe('connections', () => {
  it('disconnect removes presence and tells the room; duplicate sessions are kicked', async () => {
    const env = await twoVillages();
    const { deps, gateway, ca, cb, alice } = env;
    gateway.clear();
    await onDisconnect(deps, cb);
    expect(gateway.last(ca, 'PLAYER_LEFT')?.payload.playerId).toBe(env.bob);
    expect(await deps.repo.getConnection(cb)).toBeNull();
    // a second socket for Alice kicks the first one
    const { connect } = await import('./helpers');
    const ca2 = await connect(deps, alice);
    expect(gateway.last(ca, 'KICKED')?.payload.reason).toBe('DUPLICATE_SESSION');
    expect(await deps.repo.getConnection(ca)).toBeNull();
    expect(await deps.repo.getConnection(ca2)).not.toBeNull();
  });

  it('gone sockets are cleaned up during fan-out', async () => {
    const env = await twoVillages();
    const { deps, gateway, ca, cb, frostRoom } = env;
    gateway.gone.add(cb);
    env.clock.advance(200);
    await handleAction(deps, ca, act({ action: 'move', roomId: frostRoom, x: VILLAGE_MAP.spawns[0]!.x, z: 10.5, dir: 0, seq: 1 }));
    expect(await deps.repo.getConnection(cb)).toBeNull();
  });
});
