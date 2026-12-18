/** Villages: creation, invites, membership, tree decoration and the gift kiosk. */
import {
  DAILY_GIFT_CAP,
  DECORATE_RADIUS,
  GIFT_IN_TTL_S,
  MAX_VILLAGE_MEMBERS,
  TREE_SLOT_COUNT,
  VILLAGE_MAP,
  dayKey,
  distance,
  makeEvent,
} from '@snowtogether/shared';
import type { DecorateAction, KioskGiftId, ResetSlotAction, VillageState } from '@snowtogether/shared';
import { broadcastToRoom, sendTo } from './broadcast';
import { GameError, isGameError } from './errors';
import { inviteHash, newId, newInviteCode } from './ids';
import type { GameDeps } from './ports';
import {
  emptySlot,
  loadVillageState,
  sortMembers,
  toGiftInState,
  toMemberState,
  toSlotState,
  toVillageSummary,
} from './snapshots';
import type { GiftInRecord, MemberRecord, PlayerRecord, SlotRecord, VillageMeta } from './types';
import { parseRoomId, villageRoom } from './util';

export async function requirePlayer(deps: GameDeps, playerId: string): Promise<PlayerRecord> {
  const p = await deps.repo.getPlayer(playerId);
  if (!p) throw new GameError('UNAUTHORIZED', 'Unknown player');
  return p;
}

export async function createVillage(
  deps: GameDeps,
  playerId: string,
  input: { name: string; isPublic: boolean },
): Promise<{ village: VillageState; inviteCode: string }> {
  const player = await requirePlayer(deps, playerId);
  if (player.villageId) throw new GameError('ALREADY_IN_VILLAGE', 'You already belong to a village');
  const now = deps.clock.now();
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = newInviteCode();
    const villageId = newId('v');
    const meta: VillageMeta = {
      villageId,
      name: input.name,
      ownerId: playerId,
      isPublic: input.isPublic,
      inviteCode: code,
      score: 0,
      memberCount: 1,
      ornamentCount: 0,
      createdAt: now,
      version: 1,
    };
    const owner: MemberRecord = {
      villageId,
      playerId,
      name: player.name,
      avatar: player.avatar,
      role: 'owner',
      joinedAt: now,
    };
    try {
      await deps.repo.createVillage(meta, owner, inviteHash(code));
    } catch (e) {
      if (isGameError(e, 'INVITE_TAKEN')) continue;
      throw e;
    }
    deps.log.info('village created', { route: 'POST /villages', villageId });
    const village = await loadVillageState(deps, villageId, true);
    return { village: village!, inviteCode: code };
  }
  throw new GameError('CONFLICT', 'Could not allocate an invite code, please retry');
}

export async function joinVillageByCode(
  deps: GameDeps,
  playerId: string,
  code: string,
  switchVillage = false,
): Promise<VillageState> {
  const villageId = await deps.repo.getVillageIdByInvite(inviteHash(code));
  if (!villageId) throw new GameError('NOT_FOUND', 'No village uses that invite code');
  const player = await requirePlayer(deps, playerId);
  if (player.villageId === villageId) return (await loadVillageState(deps, villageId, true))!;
  if (player.villageId) {
    if (!switchVillage) throw new GameError('ALREADY_IN_VILLAGE', 'Leave your current village first');
    await leaveVillage(deps, playerId);
  }
  const now = deps.clock.now();
  await deps.repo.addMember(
    { villageId, playerId, name: player.name, avatar: player.avatar, role: 'member', joinedAt: now },
    MAX_VILLAGE_MEMBERS,
  );
  deps.log.info('village joined', { route: 'POST /villages/join', villageId });
  await announceVillage(deps, villageId);
  return (await loadVillageState(deps, villageId, true))!;
}

export async function leaveVillage(deps: GameDeps, playerId: string): Promise<void> {
  const player = await requirePlayer(deps, playerId);
  if (!player.villageId) throw new GameError('NOT_IN_VILLAGE', 'You are not in a village');
  const villageId = player.villageId;
  const [meta, member] = await Promise.all([deps.repo.getVillage(villageId), deps.repo.getMember(villageId, playerId)]);
  if (meta && member?.role === 'owner' && meta.memberCount > 1) {
    throw new GameError('OWNER_CANNOT_LEAVE', 'The village owner can leave once they are the last member');
  }
  await deps.repo.removeMember(villageId, playerId);
  await announceVillage(deps, villageId);
}

/** Tell everyone in the village room about membership/score changes. */
export async function announceVillage(deps: GameDeps, villageId: string): Promise<void> {
  const [meta, members] = await Promise.all([deps.repo.getVillage(villageId), deps.repo.listMembers(villageId)]);
  if (!meta) return;
  const room = villageRoom(villageId);
  await broadcastToRoom(
    deps,
    room,
    makeEvent(
      'VILLAGE_UPDATED',
      { village: toVillageSummary(meta), members: sortMembers(members).map(toMemberState) },
      deps.clock.now(),
      { roomId: room, version: meta.version },
    ),
  );
}

export async function getVillageForPlayer(deps: GameDeps, playerId: string, villageId: string): Promise<VillageState> {
  const meta = await deps.repo.getVillage(villageId);
  if (!meta) throw new GameError('NOT_FOUND', 'Village not found');
  const member = await deps.repo.getMember(villageId, playerId);
  if (!member && !meta.isPublic) throw new GameError('FORBIDDEN', 'This village is private');
  return (await loadVillageState(deps, villageId, !!member))!;
}

// ── Decoration (WebSocket) ──────────────────────────────────────────────────

async function requireVillageMember(deps: GameDeps, connectionId: string) {
  const conn = await deps.repo.getConnection(connectionId);
  if (!conn || !conn.roomId) throw new GameError('FORBIDDEN', 'Join your village first');
  const { kind, id: villageId } = parseRoomId(conn.roomId);
  if (kind !== 'village') throw new GameError('FORBIDDEN', 'Decorations happen in a village');
  // Re-check membership on every action (never trust room role alone).
  const member = await deps.repo.getMember(villageId, conn.playerId);
  if (!member) throw new GameError('FORBIDDEN', 'Only villagers can decorate this tree');
  return { conn, villageId, member };
}

export async function decorate(deps: GameDeps, connectionId: string, a: DecorateAction): Promise<void> {
  const { conn, villageId, member } = await requireVillageMember(deps, connectionId);
  const now = deps.clock.now();
  const room = villageRoom(villageId);
  if (distance(conn.x, conn.z, VILLAGE_MAP.tree.x, VILLAGE_MAP.tree.z) > DECORATE_RADIUS) {
    throw new GameError('TOO_FAR', 'Walk closer to the tree to decorate');
  }
  const current = (await deps.repo.getSlot(villageId, a.slotId)) ?? emptySlot(a.slotId);
  const conflict = async (slot: SlotRecord, reason: string) => {
    deps.metrics.count('DecorationConflict');
    await sendTo(
      deps,
      connectionId,
      makeEvent('CONFLICT', { slot: toSlotState(slot), reason }, now, { roomId: room, requestId: a.requestId }),
    );
  };
  if (current.ownerId && current.ownerId !== conn.playerId) return conflict(current, 'OWNED_BY_OTHER');
  if (current.version !== a.version) return conflict(current, 'STALE_VERSION');
  if (a.itemId === null && !current.itemId) return; // nothing to remove
  if (a.itemId !== null && a.itemId === current.itemId) return; // no change
  const next: SlotRecord = {
    slotId: a.slotId,
    itemId: a.itemId,
    ownerId: a.itemId ? conn.playerId : null,
    ownerName: a.itemId ? member.name : null,
    version: current.version + 1,
    updatedAt: now,
  };
  const delta = (next.itemId ? 1 : 0) - (current.itemId ? 1 : 0);
  const res = await deps.repo.writeSlot(villageId, next, { expectedVersion: a.version, requireOwnerOrEmpty: conn.playerId }, delta);
  if (!res.ok) return conflict(res.current, 'RACE');
  deps.metrics.count('DecorationUpdated');
  const meta = await deps.repo.getVillage(villageId);
  deps.log.info('decorated', { route: 'decorate', room, slotId: a.slotId, outcome: 'ok' });
  await broadcastToRoom(
    deps,
    room,
    makeEvent(
      'DECORATION_UPDATED',
      { slot: toSlotState(next), ornamentCount: meta?.ornamentCount ?? 0, byPlayerId: conn.playerId },
      now,
      { roomId: room, requestId: a.requestId, version: next.version },
    ),
  );
}

export async function resetSlots(deps: GameDeps, connectionId: string, a: ResetSlotAction): Promise<void> {
  const { villageId, member, conn } = await requireVillageMember(deps, connectionId);
  if (member.role !== 'owner') throw new GameError('FORBIDDEN', 'Only the village owner can reset ornaments');
  const now = deps.clock.now();
  const room = villageRoom(villageId);
  const targets =
    a.slotId !== undefined
      ? [(await deps.repo.getSlot(villageId, a.slotId)) ?? emptySlot(a.slotId)]
      : await deps.repo.listSlots(villageId);
  for (const cur of targets) {
    if (!cur.itemId || cur.slotId < 0 || cur.slotId >= TREE_SLOT_COUNT) continue;
    const next: SlotRecord = { ...emptySlot(cur.slotId), version: cur.version + 1, updatedAt: now };
    const res = await deps.repo.writeSlot(villageId, next, { expectedVersion: cur.version }, -1);
    if (!res.ok) continue;
    const meta = await deps.repo.getVillage(villageId);
    await broadcastToRoom(
      deps,
      room,
      makeEvent(
        'DECORATION_UPDATED',
        { slot: toSlotState(next), ornamentCount: meta?.ornamentCount ?? 0, byPlayerId: conn.playerId },
        now,
        { roomId: room, requestId: a.requestId, version: next.version },
      ),
    );
  }
}

// ── Gift kiosk (P1, non-scoring, capped) ────────────────────────────────────

export async function sendKioskGift(
  deps: GameDeps,
  playerId: string,
  input: { toVillageId: string; itemId: KioskGiftId },
): Promise<{ remainingToday: number | null }> {
  const player = await requirePlayer(deps, playerId);
  if (player.villageId === input.toVillageId) throw new GameError('BAD_REQUEST', 'Send gifts to other villages');
  const target = await deps.repo.getVillage(input.toVillageId);
  if (!target) throw new GameError('NOT_FOUND', 'Village not found');
  const fromVillage = player.villageId ? await deps.repo.getVillage(player.villageId) : null;
  const now = deps.clock.now();
  const gift: GiftInRecord = {
    giftInId: newId('g'),
    villageId: input.toVillageId,
    itemId: input.itemId,
    fromPlayerId: playerId,
    fromName: player.name,
    fromVillageId: fromVillage?.villageId ?? null,
    fromVillageName: fromVillage?.name ?? null,
    createdAt: now,
  };
  const ok = await deps.repo.addGiftIn(
    gift,
    { playerId, day: dayKey(now) },
    DAILY_GIFT_CAP,
    Math.floor(now / 1000) + GIFT_IN_TTL_S,
  );
  if (!ok) throw new GameError('RATE_LIMITED', `You can send ${DAILY_GIFT_CAP} gifts per day — come back tomorrow!`);
  const room = villageRoom(input.toVillageId);
  await broadcastToRoom(deps, room, makeEvent('GIFT_RECEIVED', { gift: toGiftInState(gift) }, now, { roomId: room }));
  return { remainingToday: null };
}
