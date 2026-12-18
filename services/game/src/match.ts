/**
 * Gift Hunt competition.
 * Lifecycle: WAITING → COUNTDOWN → ACTIVE → FINALIZING → FINISHED
 * Timestamps written by the server (startsAt/endsAt) decide the real start and
 * end — never client clocks. Finalization is exactly-once: a conditional
 * transition to FINALIZING, then one transaction that writes award markers,
 * season points and the FINISHED state. Retries (Step Functions, EventBridge
 * Scheduler recovery, client-requested finalize) are therefore harmless.
 */
import {
  ARENA_MAP,
  GIFT_CLAIM_RADIUS,
  GIFT_CLAIM_TOLERANCE,
  distance,
  hashString,
  makeEvent,
  mulberry32,
  pickGiftSpawns,
  roundIdAt,
} from '@snowtogether/shared';
import type { ClaimGiftAction, MatchMode, MatchResult, MatchSnapshot } from '@snowtogether/shared';
import { broadcastToRoom, sendTo } from './broadcast';
import { GameError } from './errors';
import { newId, randomSeed } from './ids';
import { checkMove } from './movement';
import type { GameDeps } from './ports';
import { loadMatchSnapshot, matchSnapshot } from './snapshots';
import type { GiftRecord, MatchRecord } from './types';
import { announceVillage, requirePlayer } from './village';
import { arenaRoom, round2, round3, ttlSeconds } from './util';

const OPEN_MATCH_MAX_AGE_MS = 30 * 60_000;

export function sideIndexOf(m: MatchRecord, playerId: string): 0 | 1 | -1 {
  if (m.sideA.players.some((p) => p.playerId === playerId)) return 0;
  if (m.sideB?.players.some((p) => p.playerId === playerId)) return 1;
  return -1;
}

export function rosterVillageOf(m: MatchRecord, playerId: string): string | null {
  if (!m.roster) return null;
  for (const [villageId, ids] of Object.entries(m.roster)) if (ids.includes(playerId)) return villageId;
  return null;
}

async function mutateMatch(
  deps: GameDeps,
  matchId: string,
  fn: (m: MatchRecord) => boolean | void,
): Promise<MatchRecord> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const cur = await deps.repo.getMatch(matchId);
    if (!cur) throw new GameError('NOT_FOUND', 'Match not found');
    const next = structuredClone(cur);
    if (fn(next) === false) return cur;
    next.version = cur.version + 1;
    next.updatedAt = deps.clock.now();
    if (await deps.repo.saveMatch(next, cur.version)) return next;
  }
  throw new GameError('CONFLICT', 'The lobby is busy — please try again');
}

async function publishLobby(deps: GameDeps, m: MatchRecord): Promise<MatchSnapshot> {
  const snap = matchSnapshot(m, null, {});
  const room = arenaRoom(m.matchId);
  await broadcastToRoom(deps, room, makeEvent('MATCH_UPDATED', { match: snap }, deps.clock.now(), { roomId: room, version: m.version }));
  return snap;
}

export async function createMatch(deps: GameDeps, playerId: string, mode: MatchMode): Promise<MatchSnapshot> {
  const player = await requirePlayer(deps, playerId);
  if (!player.villageId) throw new GameError('NOT_IN_VILLAGE', 'Join or create a village first');
  const village = await deps.repo.getVillage(player.villageId);
  if (!village) throw new GameError('NOT_IN_VILLAGE', 'Your village no longer exists');
  const now = deps.clock.now();
  const cfg = deps.config;
  const m: MatchRecord = {
    matchId: newId('m'),
    mode,
    state: 'WAITING',
    hostPlayerId: playerId,
    createdAt: now,
    roundId: roundIdAt(now, cfg.festivalRoundMs),
    sideA: {
      villageId: village.villageId,
      villageName: village.name,
      players: [{ playerId, name: player.name, avatar: player.avatar, ready: false }],
    },
    sideB: null,
    roster: null,
    startsAt: null,
    endsAt: null,
    seed: null,
    result: null,
    config: {
      durationMs: cfg.matchDurationMs,
      countdownMs: cfg.countdownMs,
      giftCount: cfg.giftCount,
      giftPoints: cfg.giftPoints,
      maxPlayersPerSide: cfg.maxPlayersPerSide,
    },
    version: 1,
    updatedAt: now,
  };
  await deps.repo.createMatch(m);
  deps.log.info('match created', { route: 'POST /matches', matchId: m.matchId, mode });
  return matchSnapshot(m, null, {});
}

export async function listOpenMatches(deps: GameDeps): Promise<MatchSnapshot[]> {
  const now = deps.clock.now();
  const open = await deps.repo.listOpenMatches(20);
  return open
    .filter((m) => m.state === 'WAITING' && now - m.createdAt < OPEN_MATCH_MAX_AGE_MS)
    .map((m) => matchSnapshot(m, null, {}));
}

export async function getMatchForPlayer(deps: GameDeps, matchId: string): Promise<MatchSnapshot> {
  const m = await deps.repo.getMatch(matchId);
  if (!m) throw new GameError('NOT_FOUND', 'Match not found');
  return loadMatchSnapshot(deps, m);
}

export async function joinMatch(deps: GameDeps, playerId: string, matchId: string): Promise<MatchSnapshot> {
  const player = await requirePlayer(deps, playerId);
  if (!player.villageId) throw new GameError('NOT_IN_VILLAGE', 'Join or create a village first');
  const village = await deps.repo.getVillage(player.villageId);
  if (!village) throw new GameError('NOT_IN_VILLAGE', 'Your village no longer exists');
  const m = await mutateMatch(deps, matchId, (m) => {
    if (m.state !== 'WAITING') throw new GameError('MATCH_NOT_WAITING', 'This match already started');
    if (sideIndexOf(m, playerId) >= 0) return false;
    const me = { playerId, name: player.name, avatar: player.avatar, ready: false };
    const max = m.config.maxPlayersPerSide;
    if (m.sideA.villageId === village.villageId) {
      if (m.sideA.players.length >= max) throw new GameError('SIDE_FULL', 'Your village side is full');
      m.sideA.players.push(me);
    } else if (!m.sideB) {
      m.sideB = { villageId: village.villageId, villageName: village.name, players: [me] };
    } else if (m.sideB.villageId === village.villageId) {
      if (m.sideB.players.length >= max) throw new GameError('SIDE_FULL', 'Your village side is full');
      m.sideB.players.push(me);
    } else {
      throw new GameError('MATCH_FULL', 'Two villages are already in this match');
    }
  });
  return publishLobby(deps, m);
}

export async function setReady(deps: GameDeps, playerId: string, matchId: string, ready: boolean): Promise<MatchSnapshot> {
  const m = await mutateMatch(deps, matchId, (m) => {
    if (m.state !== 'WAITING') throw new GameError('MATCH_NOT_WAITING', 'This match already started');
    const p = [...m.sideA.players, ...(m.sideB?.players ?? [])].find((x) => x.playerId === playerId);
    if (!p) throw new GameError('FORBIDDEN', 'Join the match first');
    if (p.ready === ready) return false;
    p.ready = ready;
  });
  return publishLobby(deps, m);
}

export async function leaveMatch(deps: GameDeps, playerId: string, matchId: string): Promise<MatchSnapshot> {
  const m = await mutateMatch(deps, matchId, (m) => {
    if (m.state !== 'WAITING') return false; // after start, leaving is just leaving the room
    const idx = sideIndexOf(m, playerId);
    if (idx < 0) return false;
    if (idx === 0) m.sideA.players = m.sideA.players.filter((p) => p.playerId !== playerId);
    else if (m.sideB) m.sideB.players = m.sideB.players.filter((p) => p.playerId !== playerId);
    if (m.sideB && m.sideB.players.length === 0) m.sideB = null;
    if (m.sideA.players.length === 0) {
      if (m.sideB) {
        m.sideA = m.sideB;
        m.sideB = null;
      } else {
        m.state = 'CANCELLED';
      }
    }
    if (m.hostPlayerId === playerId) {
      const next = m.sideA.players[0] ?? m.sideB?.players[0];
      if (next) m.hostPlayerId = next.playerId;
    }
  });
  return publishLobby(deps, m);
}

export async function startMatch(deps: GameDeps, playerId: string, matchId: string): Promise<MatchSnapshot> {
  const m = await deps.repo.getMatch(matchId);
  if (!m) throw new GameError('NOT_FOUND', 'Match not found');
  if (m.state !== 'WAITING') throw new GameError('MATCH_NOT_WAITING', 'This match already started');
  if (m.hostPlayerId !== playerId) throw new GameError('NOT_HOST', 'Only the host can start the match');
  const readyA = m.sideA.players.filter((p) => p.ready);
  const readyB = m.sideB?.players.filter((p) => p.ready) ?? [];
  if (m.mode === 'ranked') {
    if (!m.sideB) throw new GameError('NOT_READY', 'Ranked matches need a rival village');
    if (readyA.length === 0 || readyA.length !== readyB.length) {
      throw new GameError('NOT_READY', 'Ranked needs the same number of ready players on both sides');
    }
  } else if (readyA.length + readyB.length === 0) {
    throw new GameError('NOT_READY', 'At least one player must be ready');
  }
  const now = deps.clock.now();
  const roster: Record<string, string[]> = {};
  if (readyA.length) roster[m.sideA.villageId] = readyA.map((p) => p.playerId);
  if (m.sideB && readyB.length) roster[m.sideB.villageId] = readyB.map((p) => p.playerId);
  const seed = randomSeed();
  const startsAt = now + m.config.countdownMs;
  const endsAt = startsAt + m.config.durationMs;
  const gifts: GiftRecord[] = pickGiftSpawns(seed, m.config.giftCount, mulberry32).map((p, i) => ({
    giftId: `g${i + 1}`,
    x: p.x,
    z: p.z,
    claimedBy: null,
    claimedVillageId: null,
    claimedAt: null,
  }));
  const roundId = roundIdAt(now, deps.config.festivalRoundMs);
  const next: MatchRecord = {
    ...structuredClone(m),
    state: 'COUNTDOWN',
    roster,
    seed,
    startsAt,
    endsAt,
    roundId,
    version: m.version + 1,
    updatedAt: now,
  };
  const markerTtl = Math.floor((now + deps.config.festivalRoundMs * 2) / 1000);
  const markers = m.mode === 'ranked' ? Object.keys(roster).map((villageId) => ({ roundId, villageId, ttl: markerTtl })) : [];
  const res = await deps.repo.startMatch(next, m.version, gifts, markers);
  if (!res.ok) {
    if (res.reason === 'ALREADY_RANKED') {
      throw new GameError(
        'ALREADY_RANKED',
        'One of these villages already played its ranked match this festival round — try a practice match!',
      );
    }
    throw new GameError('CONFLICT', 'The lobby changed — please try again');
  }
  deps.metrics.count('MatchStarted');
  deps.log.info('match started', { route: 'POST /matches/start', matchId, mode: m.mode });
  try {
    await deps.timers.schedule({ matchId, startsAt, endsAt });
  } catch (err) {
    // Clients and the recovery path can still finalize; never block the start.
    deps.log.error('timer schedule failed', { matchId, err: String(err) });
  }
  const zeroScores = Object.fromEntries(Object.keys(roster).map((v) => [v, 0]));
  const snap = matchSnapshot(next, gifts, zeroScores);
  const room = arenaRoom(matchId);
  await broadcastToRoom(deps, room, makeEvent('MATCH_STARTED', { match: snap }, now, { roomId: room, version: next.version }));
  return snap;
}

// ── Atomic gift claim (WebSocket) ───────────────────────────────────────────

export async function claimGift(deps: GameDeps, connectionId: string, a: ClaimGiftAction): Promise<void> {
  const room = arenaRoom(a.matchId);
  const now = deps.clock.now();
  const reject = async (reason: string) => {
    deps.metrics.count('GiftConflict');
    await sendTo(
      deps,
      connectionId,
      makeEvent('CLAIM_REJECTED', { matchId: a.matchId, giftId: a.giftId, reason }, now, {
        roomId: room,
        requestId: a.requestId,
      }),
    );
  };

  let conn = await deps.repo.getConnection(connectionId);
  if (!conn || conn.roomId !== room) return reject('NOT_IN_MATCH');
  const match = await deps.repo.getMatch(a.matchId);
  if (!match) return reject('NOT_FOUND');
  const villageId = rosterVillageOf(match, conn.playerId);
  if (!villageId) return reject('NOT_IN_ROSTER');
  if (
    !(match.state === 'COUNTDOWN' || match.state === 'ACTIVE') ||
    match.startsAt === null ||
    match.endsAt === null ||
    now < match.startsAt ||
    now >= match.endsAt
  ) {
    return reject('NOT_ACTIVE');
  }

  // The claim carries the player's latest position: validate it exactly like a
  // move so out-of-order delivery of move/claim frames can't break proximity.
  let pos = { x: conn.x, z: conn.z, seq: conn.seq };
  if (a.seq > conn.seq) {
    const check = checkMove({ prev: conn, next: a, now, map: ARENA_MAP });
    if (check.ok) {
      const applied = await deps.repo.updatePosition(connectionId, room, {
        x: a.x,
        z: a.z,
        dir: a.dir,
        anim: 'run',
        seq: a.seq,
        budget: check.budget,
        lastMoveAt: now,
        ttl: ttlSeconds(now),
      });
      if (applied) {
        pos = { x: a.x, z: a.z, seq: a.seq };
        void broadcastToRoom(
          deps,
          room,
          makeEvent(
            'PLAYER_MOVED',
            { playerId: conn.playerId, x: round2(a.x), z: round2(a.z), dir: round3(a.dir), seq: a.seq, anim: 'run', t: now },
            now,
            { roomId: room },
          ),
          { except: connectionId },
        );
      } else {
        conn = (await deps.repo.getConnection(connectionId)) ?? conn;
        pos = { x: conn.x, z: conn.z, seq: conn.seq };
      }
    } else if (check.reason !== 'STALE') {
      deps.metrics.count('MoveRejected');
      await sendTo(
        deps,
        connectionId,
        makeEvent('MOVE_REJECTED', { x: conn.x, z: conn.z, dir: conn.dir, seq: conn.seq, reason: check.reason }, now, {
          roomId: room,
        }),
      );
    }
  }

  const gift = await deps.repo.getGift(a.matchId, a.giftId);
  if (!gift) return reject('NOT_FOUND');
  if (gift.claimedBy) return reject('ALREADY_CLAIMED');
  if (distance(pos.x, pos.z, gift.x, gift.z) > GIFT_CLAIM_RADIUS + GIFT_CLAIM_TOLERANCE) return reject('TOO_FAR');

  let res = await deps.repo.claimGift({
    matchId: a.matchId,
    giftId: a.giftId,
    playerId: conn.playerId,
    villageId,
    connectionId,
    expectedSeq: pos.seq,
    now,
    points: match.config.giftPoints,
  });
  if (!res.ok && (res.reason === 'STALE_POSITION' || res.reason === 'CONTENTION')) {
    // Re-read and retry once with the newest accepted position.
    const fresh = await deps.repo.getConnection(connectionId);
    if (fresh && fresh.roomId === room && distance(fresh.x, fresh.z, gift.x, gift.z) <= GIFT_CLAIM_RADIUS + GIFT_CLAIM_TOLERANCE) {
      res = await deps.repo.claimGift({
        matchId: a.matchId,
        giftId: a.giftId,
        playerId: fresh.playerId,
        villageId,
        connectionId,
        expectedSeq: fresh.seq,
        now: deps.clock.now(),
        points: match.config.giftPoints,
      });
    }
  }
  if (!res.ok) return reject(res.reason);

  deps.metrics.count('GiftClaimed');
  deps.log.info('gift claimed', { route: 'claimGift', matchId: a.matchId, giftId: a.giftId, outcome: 'ok' });
  const scores = await deps.repo.getScores(a.matchId);
  for (const v of Object.keys(match.roster ?? {})) scores[v] ??= 0;
  const claimed = Math.round(Object.values(scores).reduce((s, n) => s + n, 0) / match.config.giftPoints);
  const t = deps.clock.now();
  await broadcastToRoom(
    deps,
    room,
    makeEvent('GIFT_CLAIMED', { matchId: a.matchId, giftId: a.giftId, playerId: conn.playerId, villageId }, t, {
      roomId: room,
      requestId: a.requestId,
    }),
  );
  await broadcastToRoom(deps, room, makeEvent('SCORE_UPDATED', { matchId: a.matchId, scores, claimed }, t, { roomId: room }));

  // Every gift found → end the round right away instead of idling.
  if (claimed >= match.config.giftCount) {
    if (await deps.repo.shortenMatch(a.matchId, t)) await finalizeMatch(deps, a.matchId, 'all-claimed');
  }
}

// ── Finalization (exactly once) ─────────────────────────────────────────────

export type FinalizeOutcome = 'finalized' | 'already' | 'too_early' | 'not_found' | 'not_started';

export async function finalizeMatch(deps: GameDeps, matchId: string, source: string): Promise<FinalizeOutcome> {
  const now = deps.clock.now();
  const begin = await deps.repo.beginFinalize(matchId, now);
  if (begin === 'not_found' || begin === 'not_started' || begin === 'too_early') return begin;
  if (begin === 'finished') return 'already';

  try {
    const match = await deps.repo.getMatch(matchId);
    if (!match || !match.roster) return 'not_found';
    const [gifts, rawScores] = await Promise.all([deps.repo.listGifts(matchId), deps.repo.getScores(matchId)]);
    const villages = Object.keys(match.roster);
    const scores: Record<string, number> = {};
    for (const v of villages) scores[v] = rawScores[v] ?? 0;
    const max = Math.max(...villages.map((v) => scores[v]!));
    const winnerIds = villages.filter((v) => scores[v] === max);

    const awards: Record<string, number> = {};
    const sp = deps.config.seasonPoints;
    if (match.mode === 'ranked' && villages.length === 2) {
      if (winnerIds.length === 2) for (const v of villages) awards[v] = sp.tie;
      else for (const v of villages) awards[v] = winnerIds.includes(v) ? sp.win : sp.loss;
    }

    const counts = new Map<string, number>();
    for (const g of gifts) if (g.claimedBy) counts.set(g.claimedBy, (counts.get(g.claimedBy) ?? 0) + 1);
    let topCollector: MatchResult['topCollector'] = null;
    const everyone = [...match.sideA.players, ...(match.sideB?.players ?? [])];
    for (const [pid, n] of counts) {
      if (!topCollector || n > topCollector.gifts) {
        topCollector = { playerId: pid, name: everyone.find((p) => p.playerId === pid)?.name ?? 'Player', gifts: n };
      }
    }
    const villageNames: Record<string, string> = { [match.sideA.villageId]: match.sideA.villageName };
    if (match.sideB) villageNames[match.sideB.villageId] = match.sideB.villageName;

    const result: MatchResult = {
      winnerIds,
      scores,
      awards,
      revealAt: now + deps.config.revealDelayMs,
      fireworksSeed: (hashString(matchId) ^ (match.seed ?? 0)) >>> 0,
      finalizedAt: now,
      topCollector,
      villageNames,
    };
    const outcome = await deps.repo.completeFinalize(
      matchId,
      result,
      Object.entries(awards).map(([villageId, points]) => ({ villageId, points })),
      match.roundId,
    );
    if (outcome === 'already') return 'already';

    deps.metrics.count('FinalizeOk');
    deps.log.info('match finalized', { route: 'finalize', matchId, source, winners: winnerIds.length, outcome: 'ok' });
    const room = arenaRoom(matchId);
    await broadcastToRoom(deps, room, makeEvent('MATCH_ENDED', { matchId, scores }, now, { roomId: room }));
    await broadcastToRoom(deps, room, makeEvent('FESTIVAL_REVEAL', { matchId, result }, deps.clock.now(), { roomId: room }));
    if (Object.keys(awards).length) await Promise.all(Object.keys(awards).map((v) => announceVillage(deps, v)));
    return 'finalized';
  } catch (err) {
    deps.metrics.count('FinalizeFailed');
    deps.log.error('finalize failed', { matchId, source, err: String(err) });
    throw err;
  }
}

/** Timer entrypoint (Step Functions / EventBridge Scheduler / local setTimeout). */
export async function onMatchTimer(deps: GameDeps, input: { kind: 'start' | 'finalize'; matchId: string }): Promise<string> {
  if (input.kind === 'start') {
    await deps.repo.markMatchActive(input.matchId, deps.clock.now());
    return 'active';
  }
  const outcome = await finalizeMatch(deps, input.matchId, 'timer');
  // Let the orchestrator retry if its wait finished a hair before endsAt.
  if (outcome === 'too_early') throw new GameError('TOO_EARLY', 'Match has not ended yet');
  return outcome;
}

/** Any connected client may ask for finalization after endsAt; the server validates the deadline. */
export async function requestFinalize(deps: GameDeps, connectionId: string, matchId: string): Promise<void> {
  const conn = await deps.repo.getConnection(connectionId);
  if (!conn || conn.roomId !== arenaRoom(matchId)) return;
  const outcome = await finalizeMatch(deps, matchId, 'client');
  if (outcome === 'already') {
    // The requester may have missed the reveal; send it the finished state.
    const m = await deps.repo.getMatch(matchId);
    if (m?.result) {
      await sendTo(deps, connectionId, makeEvent('FESTIVAL_REVEAL', { matchId, result: m.result }, deps.clock.now(), { roomId: arenaRoom(matchId) }));
    }
  }
}
