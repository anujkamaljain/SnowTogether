/** Connections, room membership, presence fan-out, heartbeat and emotes. */
import {
  ARENA_MAP,
  MAX_ROOM_CONNECTIONS,
  MOVE_BUDGET_INITIAL_M,
  PLAYER_RADIUS,
  VILLAGE_MAP,
  hashString,
  isWalkable,
  makeEvent,
} from '@snowtogether/shared';
import type { EmoteId, JoinRoomAction, PresencePlayer, PresenceRole, SpawnPoint } from '@snowtogether/shared';
import { broadcastToRoom, sendTo } from './broadcast';
import { GameError } from './errors';
import { rosterVillageOf, sideIndexOf } from './match';
import type { GameDeps } from './ports';
import { loadMatchSnapshot, loadVillageState } from './snapshots';
import type { ConnectionRecord } from './types';
import { arenaRoom, isExpired, parseRoomId, toPresence, ttlSeconds } from './util';
import { requirePlayer } from './village';

/** $connect after the ticket was verified. Older sockets of the same player are kicked. */
export async function onConnect(deps: GameDeps, connectionId: string, playerId: string): Promise<void> {
  const player = await requirePlayer(deps, playerId);
  const now = deps.clock.now();
  const older = await deps.repo.listConnectionIdsByPlayer(playerId);
  await Promise.all(older.filter((id) => id !== connectionId).map((id) => kickConnection(deps, id, 'DUPLICATE_SESSION')));
  const rec: ConnectionRecord = {
    connectionId,
    playerId,
    name: player.name,
    avatar: player.avatar,
    villageId: player.villageId,
    roomId: null,
    role: 'member',
    x: 0,
    z: 0,
    dir: 0,
    anim: 'idle',
    seq: 0,
    budget: 0,
    lastMoveAt: now,
    connectedAt: now,
    ttl: ttlSeconds(now),
  };
  await deps.repo.putConnection(rec);
}

export async function kickConnection(deps: GameDeps, connectionId: string, reason: 'DUPLICATE_SESSION' | 'REMOVED'): Promise<void> {
  const rec = await deps.repo.deleteConnection(connectionId);
  const now = deps.clock.now();
  await deps.gateway.send(connectionId, makeEvent('KICKED', { reason }, now)).catch(() => false);
  await deps.gateway.close(connectionId).catch(() => undefined);
  if (rec?.roomId) {
    await broadcastToRoom(deps, rec.roomId, makeEvent('PLAYER_LEFT', { playerId: rec.playerId }, now, { roomId: rec.roomId }));
  }
}

export async function onDisconnect(deps: GameDeps, connectionId: string): Promise<void> {
  const rec = await deps.repo.deleteConnection(connectionId);
  if (rec?.roomId) {
    await broadcastToRoom(
      deps,
      rec.roomId,
      makeEvent('PLAYER_LEFT', { playerId: rec.playerId }, deps.clock.now(), { roomId: rec.roomId }),
    );
  }
}

async function requireConnection(deps: GameDeps, connectionId: string): Promise<ConnectionRecord> {
  const c = await deps.repo.getConnection(connectionId);
  if (!c) throw new GameError('UNAUTHORIZED', 'Connection not registered — reconnect');
  return c;
}

/** Room switch: validates permissions, assigns a spawn, notifies old + new room and sends a fresh snapshot. */
export async function joinRoom(deps: GameDeps, connectionId: string, a: JoinRoomAction): Promise<void> {
  const conn = await requireConnection(deps, connectionId);
  const now = deps.clock.now();
  const { kind, id } = parseRoomId(a.roomId);
  const roomId = a.roomId;
  let role: PresenceRole;
  let spawn: SpawnPoint;
  let village = null;
  let match = null;

  if (kind === 'village') {
    const meta = await deps.repo.getVillage(id);
    if (!meta) throw new GameError('NOT_FOUND', 'Village not found');
    const member = await deps.repo.getMember(id, conn.playerId);
    if (member) role = 'member';
    else if (meta.isPublic) role = 'visitor';
    else throw new GameError('FORBIDDEN', 'This village is private');
    if (role !== 'member' && conn.roomId !== roomId) {
      const present = await deps.repo.listRoomConnectionIds(roomId);
      if (present.length >= MAX_ROOM_CONNECTIONS) throw new GameError('ROOM_FULL', 'This village is crowded right now');
    }
    if (a.x !== undefined && a.z !== undefined && (conn.roomId === roomId || conn.roomId === null) && isWalkable(VILLAGE_MAP, a.x, a.z, PLAYER_RADIUS)) {
      spawn = { x: a.x, z: a.z, dir: conn.dir };
    } else if (a.entry === 'portal') {
      spawn = VILLAGE_MAP.portalExit;
    } else {
      spawn = VILLAGE_MAP.spawns[hashString(conn.playerId) % VILLAGE_MAP.spawns.length]!;
    }
    village = await loadVillageState(deps, id, !!member);
  } else {
    const m = await deps.repo.getMatch(id);
    if (!m) throw new GameError('NOT_FOUND', 'Match not found');
    const side = sideIndexOf(m, conn.playerId);
    if (side < 0) throw new GameError('FORBIDDEN', 'Join the match lobby first');
    role = m.state === 'WAITING' || rosterVillageOf(m, conn.playerId) ? 'competitor' : 'spectator';
    const sidePlayers = side === 0 ? m.sideA.players : m.sideB!.players;
    const idx = Math.max(0, sidePlayers.findIndex((p) => p.playerId === conn.playerId));
    const spawns = side === 0 ? ARENA_MAP.spawnsA : ARENA_MAP.spawnsB;
    spawn = spawns[idx % spawns.length]!;
    match = await loadMatchSnapshot(deps, m);
  }

  const prevRoom = conn.roomId;
  await deps.repo.setConnectionRoom(connectionId, {
    roomId,
    role,
    x: spawn.x,
    z: spawn.z,
    dir: spawn.dir,
    anim: 'idle',
    seq: 0,
    budget: MOVE_BUDGET_INITIAL_M,
    lastMoveAt: now,
    ttl: ttlSeconds(now),
  });
  const self: ConnectionRecord = { ...conn, roomId, role, x: spawn.x, z: spawn.z, dir: spawn.dir, anim: 'idle', seq: 0 };

  if (prevRoom && prevRoom !== roomId) {
    await broadcastToRoom(deps, prevRoom, makeEvent('PLAYER_LEFT', { playerId: conn.playerId }, now, { roomId: prevRoom }));
  }

  // Room roster (GSI reads are eventually consistent: make sure we include ourselves, dedupe by player).
  const records = await deps.repo.listRoomConnections(roomId, now);
  const byPlayer = new Map<string, PresencePlayer>();
  for (const r of records) {
    if (r.connectionId === connectionId || isExpired(r, now)) continue;
    if (r.roomId !== roomId) continue;
    byPlayer.set(r.playerId, toPresence(r));
  }
  byPlayer.set(conn.playerId, toPresence(self));

  deps.metrics.count('RoomJoined');
  deps.log.info('room joined', { route: 'joinRoom', room: roomId, role });

  await broadcastToRoom(deps, roomId, makeEvent('PLAYER_JOINED', { player: toPresence(self) }, now, { roomId }), {
    except: connectionId,
  });
  await sendTo(
    deps,
    connectionId,
    makeEvent(
      'ROOM_SNAPSHOT',
      {
        roomId,
        kind,
        you: { playerId: conn.playerId, x: spawn.x, z: spawn.z, dir: spawn.dir, seq: 0, role },
        players: [...byPlayer.values()],
        village,
        match,
      },
      now,
      { roomId, requestId: a.requestId },
    ),
  );
}

export async function leaveRoom(deps: GameDeps, connectionId: string): Promise<void> {
  const conn = await requireConnection(deps, connectionId);
  if (!conn.roomId) return;
  const now = deps.clock.now();
  const prev = conn.roomId;
  await deps.repo.setConnectionRoom(connectionId, {
    roomId: null,
    role: 'member',
    x: 0,
    z: 0,
    dir: 0,
    anim: 'idle',
    seq: 0,
    budget: 0,
    lastMoveAt: now,
    ttl: ttlSeconds(now),
  });
  await broadcastToRoom(deps, prev, makeEvent('PLAYER_LEFT', { playerId: conn.playerId }, now, { roomId: prev }));
}

export async function ping(deps: GameDeps, connectionId: string, t: number): Promise<void> {
  const now = deps.clock.now();
  await deps.repo.touchConnection(connectionId, ttlSeconds(now));
  await sendTo(deps, connectionId, makeEvent('PONG', { t }, deps.clock.now()));
}

export async function emote(deps: GameDeps, connectionId: string, e: EmoteId): Promise<void> {
  const conn = await deps.repo.getConnection(connectionId);
  if (!conn?.roomId) return;
  await broadcastToRoom(
    deps,
    conn.roomId,
    makeEvent('EMOTE', { playerId: conn.playerId, emote: e }, deps.clock.now(), { roomId: conn.roomId }),
    { except: connectionId },
  );
}

/** Refresh the denormalized name/avatar on a live connection after a profile edit. */
export async function refreshConnectionsForPlayer(deps: GameDeps, playerId: string): Promise<void> {
  const player = await deps.repo.getPlayer(playerId);
  if (!player) return;
  const ids = await deps.repo.listConnectionIdsByPlayer(playerId);
  for (const id of ids) {
    const c = await deps.repo.getConnection(id);
    if (!c) continue;
    await deps.repo.putConnection({ ...c, name: player.name, avatar: player.avatar, villageId: player.villageId });
  }
}

export { arenaRoom };
