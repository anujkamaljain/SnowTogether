import { MAX_GIFTS_IN_SNAPSHOT, TREE_SLOT_COUNT } from '@snowtogether/shared';
import type {
  GiftInState,
  GiftState,
  MatchSnapshot,
  MemberState,
  SlotState,
  VillageState,
  VillageSummary,
} from '@snowtogether/shared';
import type { GameDeps } from './ports';
import type { GiftInRecord, GiftRecord, MatchRecord, MemberRecord, SlotRecord, VillageMeta } from './types';

export function emptySlot(slotId: number): SlotRecord {
  return { slotId, itemId: null, ownerId: null, ownerName: null, version: 0, updatedAt: 0 };
}

export function toSlotState(s: SlotRecord): SlotState {
  return {
    slotId: s.slotId,
    itemId: s.itemId,
    ownerId: s.ownerId,
    ownerName: s.ownerName,
    version: s.version,
    updatedAt: s.updatedAt,
  };
}

export function toVillageSummary(v: VillageMeta): VillageSummary {
  return {
    villageId: v.villageId,
    name: v.name,
    ownerId: v.ownerId,
    isPublic: v.isPublic,
    score: v.score,
    memberCount: v.memberCount,
    ornamentCount: v.ornamentCount,
    createdAt: v.createdAt,
    version: v.version,
  };
}

export function toMemberState(m: MemberRecord): MemberState {
  return { playerId: m.playerId, name: m.name, avatar: m.avatar, role: m.role, joinedAt: m.joinedAt };
}

export function toGiftInState(g: GiftInRecord): GiftInState {
  return {
    giftInId: g.giftInId,
    itemId: g.itemId,
    fromName: g.fromName,
    fromVillageName: g.fromVillageName,
    createdAt: g.createdAt,
  };
}

export function sortMembers(members: MemberRecord[]): MemberRecord[] {
  return members.slice().sort((a, b) => a.joinedAt - b.joinedAt || a.playerId.localeCompare(b.playerId));
}

/** Full, consistent village snapshot. `includeInvite` only for members. */
export async function loadVillageState(
  deps: GameDeps,
  villageId: string,
  includeInvite: boolean,
): Promise<VillageState | null> {
  const [meta, members, slots, giftsIn] = await Promise.all([
    deps.repo.getVillage(villageId),
    deps.repo.listMembers(villageId),
    deps.repo.listSlots(villageId),
    deps.repo.listGiftsIn(villageId, MAX_GIFTS_IN_SNAPSHOT),
  ]);
  if (!meta) return null;
  const bySlot = new Map(slots.map((s) => [s.slotId, s]));
  const fullSlots: SlotState[] = [];
  for (let i = 0; i < TREE_SLOT_COUNT; i++) fullSlots.push(toSlotState(bySlot.get(i) ?? emptySlot(i)));
  const state: VillageState = {
    ...toVillageSummary(meta),
    members: sortMembers(members).map(toMemberState),
    slots: fullSlots,
    giftsIn: giftsIn.map(toGiftInState),
  };
  if (includeInvite) state.inviteCode = meta.inviteCode;
  return state;
}

export function toGiftState(g: GiftRecord): GiftState {
  return { giftId: g.giftId, x: g.x, z: g.z, claimedBy: g.claimedBy, claimedVillageId: g.claimedVillageId };
}

export function matchSnapshot(m: MatchRecord, gifts: GiftRecord[] | null, scores: Record<string, number>): MatchSnapshot {
  const started = m.state !== 'WAITING' && m.state !== 'CANCELLED';
  return {
    matchId: m.matchId,
    mode: m.mode,
    state: m.state,
    hostPlayerId: m.hostPlayerId,
    createdAt: m.createdAt,
    roundId: m.roundId,
    sides: [
      { villageId: m.sideA.villageId, villageName: m.sideA.villageName, players: m.sideA.players.map((p) => ({ ...p })) },
      m.sideB
        ? { villageId: m.sideB.villageId, villageName: m.sideB.villageName, players: m.sideB.players.map((p) => ({ ...p })) }
        : null,
    ],
    roster: m.roster,
    startsAt: m.startsAt,
    endsAt: m.endsAt,
    gifts: started && gifts ? gifts.slice().sort(giftOrder).map(toGiftState) : null,
    scores: { ...scores },
    result: m.result,
    version: m.version,
    config: { ...m.config },
  };
}

function giftOrder(a: GiftRecord, b: GiftRecord): number {
  return Number(a.giftId.slice(1)) - Number(b.giftId.slice(1));
}

export async function loadMatchSnapshot(deps: GameDeps, m: MatchRecord): Promise<MatchSnapshot> {
  if (m.state === 'WAITING' || m.state === 'CANCELLED') return matchSnapshot(m, null, {});
  const [gifts, scores] = await Promise.all([deps.repo.listGifts(m.matchId), deps.repo.getScores(m.matchId)]);
  return matchSnapshot(m, gifts, scores);
}
