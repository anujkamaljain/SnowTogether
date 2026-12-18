/**
 * In-memory Repo — the reference implementation of every atomic operation.
 * Used by the local dev server and the test suite. Each method body runs
 * synchronously (no awaits in the middle), which makes it atomic in Node's
 * single-threaded event loop, mirroring DynamoDB transactions/conditions.
 * Optional JSON persistence keeps villages/decorations across restarts.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { MatchResult } from '@snowtogether/shared';
import { GameError } from './errors';
import type {
  BeginFinalizeResult,
  ClaimResult,
  PositionUpdate,
  Repo,
  RoomAssignment,
  SlotWriteResult,
  StartMatchResult,
} from './ports';
import type {
  ConnectionRecord,
  FestivalRoundRecord,
  GiftInRecord,
  GiftRecord,
  MatchRecord,
  MemberRecord,
  PlayerRecord,
  SlotRecord,
  VillageMeta,
} from './types';

const c = <T>(v: T): T => structuredClone(v);

interface Snapshot {
  players: [string, PlayerRecord][];
  villages: [string, VillageMeta][];
  members: [string, [string, MemberRecord][]][];
  slots: [string, [number, SlotRecord][]][];
  invites: [string, string][];
  giftsIn: [string, GiftInRecord[]][];
  giftCaps: [string, number][];
  matches: [string, MatchRecord][];
  gifts: [string, [string, GiftRecord][]][];
  scores: [string, [string, number][]][];
  rankedMarkers: string[];
  awardMarkers: string[];
  roundPoints: [number, [string, number][]][];
  festivalRounds: [number, FestivalRoundRecord][];
}

export class MemoryRepo implements Repo {
  private players = new Map<string, PlayerRecord>();
  private tickets = new Map<string, { playerId: string; expiresAt: number }>();
  private villages = new Map<string, VillageMeta>();
  private members = new Map<string, Map<string, MemberRecord>>();
  private slots = new Map<string, Map<number, SlotRecord>>();
  private invites = new Map<string, string>();
  private giftsIn = new Map<string, GiftInRecord[]>();
  private giftCaps = new Map<string, number>();
  private connections = new Map<string, ConnectionRecord>();
  private matches = new Map<string, MatchRecord>();
  private gifts = new Map<string, Map<string, GiftRecord>>();
  private scores = new Map<string, Map<string, number>>();
  private rankedMarkers = new Set<string>();
  private awardMarkers = new Set<string>();
  private roundPoints = new Map<number, Map<string, number>>();
  private festivalRounds = new Map<number, FestivalRoundRecord>();
  private saveTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly persistPath?: string) {
    if (persistPath && existsSync(persistPath)) {
      try {
        this.load(JSON.parse(readFileSync(persistPath, 'utf8')) as Snapshot);
      } catch (err) {
        console.warn('[memoryRepo] could not load', persistPath, String(err));
      }
    }
  }

  // ── persistence ──────────────────────────────────────────────────────────
  private dirty(): void {
    if (!this.persistPath || this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.flush();
    }, 400);
  }

  flush(): void {
    if (!this.persistPath) return;
    const snap: Snapshot = {
      players: [...this.players],
      villages: [...this.villages],
      members: [...this.members].map(([k, m]) => [k, [...m]]),
      slots: [...this.slots].map(([k, m]) => [k, [...m]]),
      invites: [...this.invites],
      giftsIn: [...this.giftsIn],
      giftCaps: [...this.giftCaps],
      matches: [...this.matches],
      gifts: [...this.gifts].map(([k, m]) => [k, [...m]]),
      scores: [...this.scores].map(([k, m]) => [k, [...m]]),
      rankedMarkers: [...this.rankedMarkers],
      awardMarkers: [...this.awardMarkers],
      roundPoints: [...this.roundPoints].map(([k, m]) => [k, [...m]]),
      festivalRounds: [...this.festivalRounds],
    };
    mkdirSync(dirname(this.persistPath), { recursive: true });
    const tmp = `${this.persistPath}.tmp`;
    writeFileSync(tmp, JSON.stringify(snap));
    renameSync(tmp, this.persistPath);
  }

  private load(s: Snapshot): void {
    this.players = new Map(s.players);
    this.villages = new Map(s.villages);
    this.members = new Map(s.members.map(([k, v]) => [k, new Map(v)]));
    this.slots = new Map(s.slots.map(([k, v]) => [k, new Map(v)]));
    this.invites = new Map(s.invites);
    this.giftsIn = new Map(s.giftsIn);
    this.giftCaps = new Map(s.giftCaps);
    this.matches = new Map(s.matches);
    this.gifts = new Map(s.gifts.map(([k, v]) => [k, new Map(v)]));
    this.scores = new Map(s.scores.map(([k, v]) => [k, new Map(v)]));
    this.rankedMarkers = new Set(s.rankedMarkers);
    this.awardMarkers = new Set(s.awardMarkers);
    this.roundPoints = new Map(s.roundPoints.map(([k, v]) => [k, new Map(v)]));
    this.festivalRounds = new Map(s.festivalRounds);
    // In-flight matches cannot survive a restart of the local timers; close them out.
    for (const m of this.matches.values()) {
      if (m.state === 'WAITING' || m.state === 'COUNTDOWN' || m.state === 'ACTIVE') m.state = 'CANCELLED';
    }
  }

  // ── players ──────────────────────────────────────────────────────────────
  async getPlayer(playerId: string) {
    const p = this.players.get(playerId);
    return p ? c(p) : null;
  }
  async createPlayer(p: PlayerRecord) {
    if (this.players.has(p.playerId)) throw new GameError('CONFLICT', 'Player exists');
    this.players.set(p.playerId, c(p));
    this.dirty();
  }
  async updatePlayer(playerId: string, patch: Partial<PlayerRecord>) {
    const p = this.players.get(playerId);
    if (!p) throw new GameError('NOT_FOUND', 'Player not found');
    Object.assign(p, c(patch));
    this.dirty();
  }

  // ── tickets ──────────────────────────────────────────────────────────────
  async putTicket(ticketHash: string, playerId: string, expiresAt: number) {
    this.tickets.set(ticketHash, { playerId, expiresAt });
  }
  async consumeTicket(ticketHash: string, now: number) {
    const t = this.tickets.get(ticketHash);
    if (!t) return null;
    this.tickets.delete(ticketHash);
    return t.expiresAt > now ? t.playerId : null;
  }

  // ── villages ─────────────────────────────────────────────────────────────
  async createVillage(meta: VillageMeta, owner: MemberRecord, inviteHash: string) {
    if (this.villages.has(meta.villageId)) throw new GameError('CONFLICT', 'Village exists');
    if (this.invites.has(inviteHash)) throw new GameError('INVITE_TAKEN', 'Invite collision');
    const p = this.players.get(owner.playerId);
    if (!p) throw new GameError('NOT_FOUND', 'Player not found');
    if (p.villageId) throw new GameError('ALREADY_IN_VILLAGE', 'Already in a village');
    this.villages.set(meta.villageId, c(meta));
    this.members.set(meta.villageId, new Map([[owner.playerId, c(owner)]]));
    this.invites.set(inviteHash, meta.villageId);
    p.villageId = meta.villageId;
    this.dirty();
  }
  async getVillage(villageId: string) {
    const v = this.villages.get(villageId);
    return v ? c(v) : null;
  }
  async listMembers(villageId: string) {
    return [...(this.members.get(villageId)?.values() ?? [])].map(c);
  }
  async getMember(villageId: string, playerId: string) {
    const m = this.members.get(villageId)?.get(playerId);
    return m ? c(m) : null;
  }
  async getVillageIdByInvite(inviteHash: string) {
    return this.invites.get(inviteHash) ?? null;
  }
  async addMember(member: MemberRecord, maxMembers: number) {
    const v = this.villages.get(member.villageId);
    if (!v) throw new GameError('NOT_FOUND', 'Village not found');
    const ms = this.members.get(member.villageId) ?? new Map<string, MemberRecord>();
    if (ms.has(member.playerId)) throw new GameError('ALREADY_MEMBER', 'Already a member');
    if (v.memberCount >= maxMembers) throw new GameError('VILLAGE_FULL', `Villages hold up to ${maxMembers} players`);
    const p = this.players.get(member.playerId);
    if (!p) throw new GameError('NOT_FOUND', 'Player not found');
    if (p.villageId) throw new GameError('ALREADY_IN_VILLAGE', 'Already in a village');
    ms.set(member.playerId, c(member));
    this.members.set(member.villageId, ms);
    v.memberCount += 1;
    v.version += 1;
    p.villageId = member.villageId;
    this.dirty();
  }
  async removeMember(villageId: string, playerId: string) {
    const ms = this.members.get(villageId);
    const v = this.villages.get(villageId);
    if (!ms?.has(playerId) || !v) throw new GameError('NOT_FOUND', 'Not a member');
    ms.delete(playerId);
    v.memberCount = Math.max(0, v.memberCount - 1);
    v.version += 1;
    const p = this.players.get(playerId);
    if (p) p.villageId = null;
    this.dirty();
  }
  async updateMemberProfile(villageId: string, playerId: string, name: string, avatar: MemberRecord['avatar']) {
    const m = this.members.get(villageId)?.get(playerId);
    if (m) {
      m.name = name;
      m.avatar = avatar;
      this.dirty();
    }
  }
  async listVillagesByScore(limit: number) {
    return [...this.villages.values()]
      .sort((a, b) => b.score - a.score || a.createdAt - b.createdAt)
      .slice(0, limit)
      .map(c);
  }
  async getSlot(villageId: string, slotId: number) {
    const s = this.slots.get(villageId)?.get(slotId);
    return s ? c(s) : null;
  }
  async listSlots(villageId: string) {
    return [...(this.slots.get(villageId)?.values() ?? [])].sort((a, b) => a.slotId - b.slotId).map(c);
  }
  async writeSlot(
    villageId: string,
    next: SlotRecord,
    cond: { expectedVersion: number; requireOwnerOrEmpty?: string },
    ornamentDelta: number,
  ): Promise<SlotWriteResult> {
    const v = this.villages.get(villageId);
    if (!v) throw new GameError('NOT_FOUND', 'Village not found');
    const map = this.slots.get(villageId) ?? new Map<number, SlotRecord>();
    const cur = map.get(next.slotId);
    const curVersion = cur?.version ?? 0;
    const ownerOk = !cond.requireOwnerOrEmpty || !cur?.ownerId || cur.ownerId === cond.requireOwnerOrEmpty;
    if (curVersion !== cond.expectedVersion || !ownerOk) {
      return {
        ok: false,
        current: c(cur ?? { slotId: next.slotId, itemId: null, ownerId: null, ownerName: null, version: 0, updatedAt: 0 }),
      };
    }
    map.set(next.slotId, c(next));
    this.slots.set(villageId, map);
    v.ornamentCount = Math.max(0, v.ornamentCount + ornamentDelta);
    this.dirty();
    return { ok: true };
  }
  async listGiftsIn(villageId: string, limit: number) {
    return (this.giftsIn.get(villageId) ?? [])
      .slice()
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, limit)
      .map(c);
  }
  async addGiftIn(gift: GiftInRecord, sender: { playerId: string; day: number }, cap: number) {
    const key = `${sender.playerId}#${sender.day}`;
    const n = this.giftCaps.get(key) ?? 0;
    if (n >= cap) return false;
    this.giftCaps.set(key, n + 1);
    const list = this.giftsIn.get(gift.villageId) ?? [];
    list.push(c(gift));
    this.giftsIn.set(gift.villageId, list);
    this.dirty();
    return true;
  }

  // ── presence ─────────────────────────────────────────────────────────────
  async putConnection(rec: ConnectionRecord) {
    this.connections.set(rec.connectionId, c(rec));
  }
  async getConnection(connectionId: string) {
    const r = this.connections.get(connectionId);
    return r ? c(r) : null;
  }
  async deleteConnection(connectionId: string) {
    const r = this.connections.get(connectionId);
    this.connections.delete(connectionId);
    return r ? c(r) : null;
  }
  async listConnectionIdsByPlayer(playerId: string) {
    return [...this.connections.values()].filter((r) => r.playerId === playerId).map((r) => r.connectionId);
  }
  async setConnectionRoom(connectionId: string, a: RoomAssignment) {
    const r = this.connections.get(connectionId);
    if (!r) throw new GameError('UNAUTHORIZED', 'Connection not registered');
    Object.assign(r, c(a));
  }
  async updatePosition(connectionId: string, roomId: string, next: PositionUpdate) {
    const r = this.connections.get(connectionId);
    if (!r || r.roomId !== roomId || r.seq >= next.seq) return false;
    Object.assign(r, c(next));
    return true;
  }
  async touchConnection(connectionId: string, ttl: number) {
    const r = this.connections.get(connectionId);
    if (r) r.ttl = ttl;
  }
  async listRoomConnectionIds(roomId: string) {
    return [...this.connections.values()].filter((r) => r.roomId === roomId).map((r) => r.connectionId);
  }
  async listRoomConnections(roomId: string, nowMs: number) {
    return [...this.connections.values()].filter((r) => r.roomId === roomId && r.ttl * 1000 >= nowMs).map(c);
  }
  async listAllConnectionIds(limit: number) {
    return [...this.connections.keys()].slice(0, limit);
  }

  // ── matches ──────────────────────────────────────────────────────────────
  async createMatch(m: MatchRecord) {
    if (this.matches.has(m.matchId)) throw new GameError('CONFLICT', 'Match exists');
    this.matches.set(m.matchId, c(m));
    this.dirty();
  }
  async getMatch(matchId: string) {
    const m = this.matches.get(matchId);
    return m ? c(m) : null;
  }
  async getGift(matchId: string, giftId: string) {
    const g = this.gifts.get(matchId)?.get(giftId);
    return g ? c(g) : null;
  }
  async listGifts(matchId: string) {
    return [...(this.gifts.get(matchId)?.values() ?? [])].map(c);
  }
  async getScores(matchId: string) {
    return Object.fromEntries(this.scores.get(matchId) ?? []);
  }
  async listOpenMatches(limit: number) {
    return [...this.matches.values()]
      .filter((m) => m.state === 'WAITING')
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, limit)
      .map(c);
  }
  async saveMatch(m: MatchRecord, expectedVersion: number) {
    const cur = this.matches.get(m.matchId);
    if (!cur || cur.version !== expectedVersion) return false;
    this.matches.set(m.matchId, c(m));
    this.dirty();
    return true;
  }
  async startMatch(
    m: MatchRecord,
    expectedVersion: number,
    gifts: GiftRecord[],
    rankedMarkers: { roundId: number; villageId: string; ttl: number }[],
  ): Promise<StartMatchResult> {
    const cur = this.matches.get(m.matchId);
    if (!cur || cur.version !== expectedVersion || cur.state !== 'WAITING') return { ok: false, reason: 'VERSION' };
    const keys = rankedMarkers.map((k) => `${k.roundId}#${k.villageId}`);
    if (keys.some((k) => this.rankedMarkers.has(k))) return { ok: false, reason: 'ALREADY_RANKED' };
    for (const k of keys) this.rankedMarkers.add(k);
    this.matches.set(m.matchId, c(m));
    this.gifts.set(m.matchId, new Map(gifts.map((g) => [g.giftId, c(g)])));
    this.scores.set(m.matchId, new Map(Object.keys(m.roster ?? {}).map((v) => [v, 0])));
    this.dirty();
    return { ok: true };
  }
  async claimGift(input: {
    matchId: string;
    giftId: string;
    playerId: string;
    villageId: string;
    connectionId: string;
    expectedSeq: number;
    now: number;
    points: number;
  }): Promise<ClaimResult> {
    const m = this.matches.get(input.matchId);
    const gift = this.gifts.get(input.matchId)?.get(input.giftId);
    if (!m || !gift) return { ok: false, reason: 'NOT_FOUND' };
    const active =
      (m.state === 'COUNTDOWN' || m.state === 'ACTIVE') &&
      m.startsAt !== null &&
      m.endsAt !== null &&
      m.startsAt <= input.now &&
      m.endsAt > input.now;
    if (!active) return { ok: false, reason: 'NOT_ACTIVE' };
    const conn = this.connections.get(input.connectionId);
    if (!conn || conn.seq !== input.expectedSeq) return { ok: false, reason: 'STALE_POSITION' };
    if (gift.claimedBy) return { ok: false, reason: 'ALREADY_CLAIMED' };
    gift.claimedBy = input.playerId;
    gift.claimedVillageId = input.villageId;
    gift.claimedAt = input.now;
    const sc = this.scores.get(input.matchId) ?? new Map<string, number>();
    sc.set(input.villageId, (sc.get(input.villageId) ?? 0) + input.points);
    this.scores.set(input.matchId, sc);
    this.dirty();
    return { ok: true };
  }
  async markMatchActive(matchId: string, now: number) {
    const m = this.matches.get(matchId);
    if (m && m.state === 'COUNTDOWN' && m.startsAt !== null && m.startsAt <= now) {
      m.state = 'ACTIVE';
      this.dirty();
    }
  }
  async shortenMatch(matchId: string, newEndsAt: number) {
    const m = this.matches.get(matchId);
    if (!m || !(m.state === 'COUNTDOWN' || m.state === 'ACTIVE') || m.endsAt === null || m.endsAt <= newEndsAt) return false;
    m.endsAt = newEndsAt;
    this.dirty();
    return true;
  }
  async beginFinalize(matchId: string, now: number): Promise<BeginFinalizeResult> {
    const m = this.matches.get(matchId);
    if (!m) return 'not_found';
    if (m.state === 'FINISHED') return 'finished';
    if (m.state === 'FINALIZING') return 'resumed';
    if (m.state === 'WAITING' || m.state === 'CANCELLED') return 'not_started';
    if (m.endsAt === null || m.endsAt > now) return 'too_early';
    m.state = 'FINALIZING';
    this.dirty();
    return 'started';
  }
  async completeFinalize(
    matchId: string,
    result: MatchResult,
    awards: { villageId: string; points: number }[],
    roundId: number,
  ): Promise<'ok' | 'already'> {
    const m = this.matches.get(matchId);
    if (!m || m.state !== 'FINALIZING') return 'already';
    const keys = awards.map((a) => `${matchId}#${a.villageId}`);
    if (keys.some((k) => this.awardMarkers.has(k))) return 'already';
    for (const k of keys) this.awardMarkers.add(k);
    const rp = this.roundPoints.get(roundId) ?? new Map<string, number>();
    for (const a of awards) {
      const v = this.villages.get(a.villageId);
      if (v) v.score += a.points;
      rp.set(a.villageId, (rp.get(a.villageId) ?? 0) + a.points);
    }
    if (awards.length) this.roundPoints.set(roundId, rp);
    m.state = 'FINISHED';
    m.result = c(result);
    m.version += 1;
    this.dirty();
    return 'ok';
  }

  // ── festival ─────────────────────────────────────────────────────────────
  async getRoundPoints(roundId: number) {
    return Object.fromEntries(this.roundPoints.get(roundId) ?? []);
  }
  async putFestivalRound(r: FestivalRoundRecord) {
    if (this.festivalRounds.has(r.roundId)) return false;
    this.festivalRounds.set(r.roundId, c(r));
    this.dirty();
    return true;
  }
  async getFestivalRound(roundId: number) {
    const r = this.festivalRounds.get(roundId);
    return r ? c(r) : null;
  }

  // ── test helpers ─────────────────────────────────────────────────────────
  /** Number of live connections (tests). */
  connectionCount(): number {
    return this.connections.size;
  }
}
