/**
 * Authoritative movement validation. Lambda is not a tick-based game server, so
 * every accepted move is validated against the previous accepted position that
 * lives in the shared presence record:
 *   - strictly increasing sequence numbers (late/duplicate packets are ignored)
 *   - token-bucket speed check: budget refills at maxSpeed × tolerance per
 *     second of server time and each move spends its displacement
 *   - map bounds + collision along the whole segment (no tunnelling)
 */
import {
  MOVE_BUDGET_MAX_M,
  MOVE_SAMPLE_MAX_AGE_MS,
  MOVE_SPEED_TOLERANCE,
  PLAYER_RADIUS,
  PLAYER_RUN_SPEED,
  SERVER_COLLISION_MARGIN,
  distance,
  insidePlay,
  makeEvent,
  mapForRoom,
  segmentWalkable,
} from '@snowtogether/shared';
import type { Anim, MapBase, MoveAction } from '@snowtogether/shared';
import { broadcastToRoom, sendTo } from './broadcast';
import type { GameDeps } from './ports';
import { round2, round3, ttlSeconds } from './util';

export type MoveCheck =
  | { ok: true; budget: number }
  | { ok: false; reason: 'STALE' | 'SPEED' | 'BLOCKED' | 'BOUNDS' };

export interface MoveCheckInput {
  prev: { x: number; z: number; seq: number; budget: number; lastMoveAt: number };
  next: { x: number; z: number; seq: number };
  now: number;
  map: MapBase;
}

export function checkMove({ prev, next, now, map }: MoveCheckInput): MoveCheck {
  if (next.seq <= prev.seq) return { ok: false, reason: 'STALE' };
  const elapsedS = Math.min(5, Math.max(0, (now - prev.lastMoveAt) / 1000));
  const budget = Math.min(MOVE_BUDGET_MAX_M, prev.budget + PLAYER_RUN_SPEED * MOVE_SPEED_TOLERANCE * elapsedS);
  const dist = distance(prev.x, prev.z, next.x, next.z);
  if (dist > budget + 0.05) return { ok: false, reason: 'SPEED' };
  const r = PLAYER_RADIUS - SERVER_COLLISION_MARGIN;
  if (!insidePlay(map.play, next.x, next.z, r)) return { ok: false, reason: 'BOUNDS' };
  if (dist > 1e-4 && !segmentWalkable(map, prev.x, prev.z, next.x, next.z, r)) return { ok: false, reason: 'BLOCKED' };
  return { ok: true, budget: Math.max(0, budget - dist) };
}

/**
 * When the sender sampled the position, on its server-synced clock. Receivers
 * interpolate on this, so uplink and Lambda jitter don't show as uneven speed.
 * Purely cosmetic (validation uses server time), but kept within
 * [now - MOVE_SAMPLE_MAX_AGE_MS, now]; without one the server time is used.
 */
export function sampleTime(t: number | undefined, now: number): number {
  if (t === undefined || !Number.isFinite(t)) return now;
  return Math.min(now, Math.max(now - MOVE_SAMPLE_MAX_AGE_MS, Math.round(t)));
}

export async function handleMove(deps: GameDeps, connectionId: string, a: MoveAction): Promise<void> {
  const conn = await deps.repo.getConnection(connectionId);
  // Late messages from a previous room are ignored (room switch safety).
  if (!conn || conn.roomId !== a.roomId || conn.role === 'spectator') return;
  const now = deps.clock.now();
  const check = checkMove({ prev: conn, next: a, now, map: mapForRoom(a.roomId) });
  if (!check.ok) {
    if (check.reason === 'STALE') return;
    deps.metrics.count('MoveRejected');
    deps.log.info('move rejected', { route: 'move', room: a.roomId, reason: check.reason });
    await sendTo(
      deps,
      connectionId,
      makeEvent(
        'MOVE_REJECTED',
        { x: conn.x, z: conn.z, dir: conn.dir, seq: conn.seq, reason: check.reason },
        now,
        { roomId: a.roomId },
      ),
    );
    return;
  }
  const anim: Anim = a.anim ?? 'run';
  const applied = await deps.repo.updatePosition(connectionId, a.roomId, {
    x: a.x,
    z: a.z,
    dir: a.dir,
    anim,
    seq: a.seq,
    budget: check.budget,
    lastMoveAt: now,
    ttl: ttlSeconds(now),
  });
  if (!applied) return; // a newer move or a room switch won the race
  deps.metrics.count('MoveAccepted');
  await broadcastToRoom(
    deps,
    a.roomId,
    makeEvent(
      'PLAYER_MOVED',
      { playerId: conn.playerId, x: round2(a.x), z: round2(a.z), dir: round3(a.dir), seq: a.seq, anim, t: sampleTime(a.t, now) },
      now,
      { roomId: a.roomId },
    ),
    { except: connectionId },
  );
}
