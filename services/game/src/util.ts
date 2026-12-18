import { PRESENCE_TTL_S } from '@snowtogether/shared';
import type { PresencePlayer, RoomKind } from '@snowtogether/shared';
import { GameError } from './errors';
import type { ConnectionRecord } from './types';

export function ttlSeconds(nowMs: number, seconds: number = PRESENCE_TTL_S): number {
  return Math.floor(nowMs / 1000) + seconds;
}

export function isExpired(c: { ttl: number }, nowMs: number): boolean {
  return c.ttl * 1000 < nowMs;
}

export function parseRoomId(roomId: string): { kind: RoomKind; id: string } {
  const i = roomId.indexOf(':');
  const kind = roomId.slice(0, i);
  const id = roomId.slice(i + 1);
  if ((kind !== 'village' && kind !== 'arena') || !id) throw new GameError('BAD_REQUEST', 'Invalid room');
  return { kind, id };
}

export const villageRoom = (villageId: string) => `village:${villageId}`;
export const arenaRoom = (matchId: string) => `arena:${matchId}`;

export function toPresence(c: ConnectionRecord): PresencePlayer {
  return {
    playerId: c.playerId,
    name: c.name,
    avatar: c.avatar,
    villageId: c.villageId,
    role: c.role,
    x: round2(c.x),
    z: round2(c.z),
    dir: round3(c.dir),
    anim: c.anim,
    seq: c.seq,
  };
}

export const round2 = (n: number) => Math.round(n * 100) / 100;
export const round3 = (n: number) => Math.round(n * 1000) / 1000;

export function clone<T>(v: T): T {
  return structuredClone(v);
}
