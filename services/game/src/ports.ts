/**
 * Ports: everything the game rules need from the outside world. The AWS
 * adapters (DynamoDB, API Gateway Management API, Step Functions, EventBridge
 * Scheduler) and the local dev adapters (in-memory, ws, setTimeout) both
 * implement these, so the rules are identical in both environments.
 *
 * Atomicity contract: every method documented as "atomic" must either fully
 * apply or not apply at all (DynamoDB TransactWriteItems / conditional writes).
 */
import type { Anim, GameConfig, MatchResult, PresenceRole, ServerEvent } from '@snowtogether/shared';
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

export type SlotWriteResult = { ok: true } | { ok: false; current: SlotRecord };
export type StartMatchResult = { ok: true } | { ok: false; reason: 'VERSION' | 'ALREADY_RANKED' };
export type ClaimFailure = 'ALREADY_CLAIMED' | 'NOT_ACTIVE' | 'STALE_POSITION' | 'CONTENTION' | 'NOT_FOUND';
export type ClaimResult = { ok: true } | { ok: false; reason: ClaimFailure };
/**
 * started  – this call moved the match COUNTDOWN/ACTIVE → FINALIZING
 * resumed  – the match was already FINALIZING (a previous attempt crashed or is concurrent)
 * finished – already FINISHED (nothing to do)
 * too_early – endsAt has not passed yet
 * not_started – still WAITING / CANCELLED
 */
export type BeginFinalizeResult = 'started' | 'resumed' | 'finished' | 'too_early' | 'not_found' | 'not_started';

export interface PositionUpdate {
  x: number;
  z: number;
  dir: number;
  anim: Anim;
  seq: number;
  budget: number;
  lastMoveAt: number;
  ttl: number;
}

export interface RoomAssignment {
  roomId: string | null;
  role: PresenceRole;
  x: number;
  z: number;
  dir: number;
  anim: Anim;
  seq: number;
  budget: number;
  lastMoveAt: number;
  ttl: number;
}

export interface Repo {
  // ── players ───────────────────────────────────────────────────────────────
  getPlayer(playerId: string): Promise<PlayerRecord | null>;
  /** Throws GameError('CONFLICT') if the player id already exists. */
  createPlayer(p: PlayerRecord): Promise<void>;
  updatePlayer(
    playerId: string,
    patch: Partial<Pick<PlayerRecord, 'name' | 'avatar' | 'refreshHash' | 'refreshExpiresAt' | 'updatedAt'>>,
  ): Promise<void>;

  // ── single-use WebSocket tickets ─────────────────────────────────────────
  putTicket(ticketHash: string, playerId: string, expiresAt: number): Promise<void>;
  /** Atomic delete-and-return. Returns playerId when present and expiresAt > now, else null. */
  consumeTicket(ticketHash: string, now: number): Promise<string | null>;

  // ── villages ──────────────────────────────────────────────────────────────
  /**
   * Atomic: put META (cond not exists) + owner MEMBER + INVITE#hash mapping
   * (cond not exists) + set player.villageId (cond player exists and has no village).
   * Throws GameError('INVITE_TAKEN') when the invite hash collides,
   * GameError('ALREADY_IN_VILLAGE') when the player already has a village.
   */
  createVillage(meta: VillageMeta, owner: MemberRecord, inviteHash: string): Promise<void>;
  getVillage(villageId: string): Promise<VillageMeta | null>;
  listMembers(villageId: string): Promise<MemberRecord[]>;
  getMember(villageId: string, playerId: string): Promise<MemberRecord | null>;
  getVillageIdByInvite(inviteHash: string): Promise<string | null>;
  /**
   * Atomic: META.memberCount += 1 (cond memberCount < maxMembers), META.version += 1,
   * put MEMBER (cond not exists), player.villageId = member.villageId (cond player has no village).
   * Throws GameError 'NOT_FOUND' | 'VILLAGE_FULL' | 'ALREADY_MEMBER' | 'ALREADY_IN_VILLAGE'.
   */
  addMember(member: MemberRecord, maxMembers: number): Promise<void>;
  /** Atomic: delete MEMBER (cond exists), META.memberCount -= 1, META.version += 1, player.villageId = null. */
  removeMember(villageId: string, playerId: string): Promise<void>;
  /** Best-effort denormalized profile refresh on the MEMBER item. */
  updateMemberProfile(villageId: string, playerId: string, name: string, avatar: MemberRecord['avatar']): Promise<void>;
  /** Highest season score first (DynamoDB: sparse GSI on the leaderboard key). */
  listVillagesByScore(limit: number): Promise<VillageMeta[]>;

  getSlot(villageId: string, slotId: number): Promise<SlotRecord | null>;
  /** Only slots that were ever written. */
  listSlots(villageId: string): Promise<SlotRecord[]>;
  /**
   * Atomic conditional slot write. Conditions: the stored version equals
   * cond.expectedVersion (0 means "never written"); when cond.requireOwnerOrEmpty
   * is set, the stored ownerId must be null/absent or equal to it.
   * On success META.ornamentCount += ornamentDelta in the same transaction.
   * On condition failure returns the current slot (empty slot with version 0 if absent).
   */
  writeSlot(
    villageId: string,
    next: SlotRecord,
    cond: { expectedVersion: number; requireOwnerOrEmpty?: string },
    ornamentDelta: number,
  ): Promise<SlotWriteResult>;

  /** Newest first. */
  listGiftsIn(villageId: string, limit: number): Promise<GiftInRecord[]>;
  /**
   * Atomic: increment the sender's daily counter (cond counter < cap) and store
   * the gift with a TTL (epoch seconds). Returns false when the cap is reached.
   */
  addGiftIn(gift: GiftInRecord, sender: { playerId: string; day: number }, cap: number, ttl: number): Promise<boolean>;

  // ── presence / connections ───────────────────────────────────────────────
  putConnection(c: ConnectionRecord): Promise<void>;
  /** Strongly consistent read. */
  getConnection(connectionId: string): Promise<ConnectionRecord | null>;
  /** Deletes and returns the old record (null if absent). */
  deleteConnection(connectionId: string): Promise<ConnectionRecord | null>;
  listConnectionIdsByPlayer(playerId: string): Promise<string[]>;
  /** Moves a connection into a room (or out with roomId null) and resets its movement state. */
  setConnectionRoom(connectionId: string, a: RoomAssignment): Promise<void>;
  /** Conditional: applies only if the stored roomId === roomId and stored seq < next.seq. */
  updatePosition(connectionId: string, roomId: string, next: PositionUpdate): Promise<boolean>;
  /** Refresh TTL (heartbeat). */
  touchConnection(connectionId: string, ttl: number): Promise<void>;
  listRoomConnectionIds(roomId: string): Promise<string[]>;
  /** Full records, expired ones (ttl < now) filtered out. */
  listRoomConnections(roomId: string, nowMs: number): Promise<ConnectionRecord[]>;
  listAllConnectionIds(limit: number): Promise<string[]>;

  // ── matches ───────────────────────────────────────────────────────────────
  /** Also indexes the match as "open" while it is WAITING. */
  createMatch(m: MatchRecord): Promise<void>;
  getMatch(matchId: string): Promise<MatchRecord | null>;
  getGift(matchId: string, giftId: string): Promise<GiftRecord | null>;
  listGifts(matchId: string): Promise<GiftRecord[]>;
  /** villageId → round points. */
  getScores(matchId: string): Promise<Record<string, number>>;
  /** Most recent WAITING matches first. */
  listOpenMatches(limit: number): Promise<MatchRecord[]>;
  /**
   * Replace the match META if the stored version === expectedVersion
   * (caller sets m.version = expectedVersion + 1). Keeps the open-index entry
   * while m.state === 'WAITING', removes it otherwise. Returns false on version conflict.
   */
  saveMatch(m: MatchRecord, expectedVersion: number): Promise<boolean>;
  /**
   * Atomic start: match META (cond version, removes open index) + one GIFT item
   * per gift (unclaimed) + a zero SCORE item per roster village + ranked markers
   * RANKED#roundId / VILLAGE#id (cond not exists, with TTL). Marker collision →
   * { ok: false, reason: 'ALREADY_RANKED' }; version conflict → 'VERSION'.
   */
  startMatch(
    m: MatchRecord,
    expectedVersion: number,
    gifts: GiftRecord[],
    rankedMarkers: { roundId: number; villageId: string; ttl: number }[],
  ): Promise<StartMatchResult>;
  /**
   * Atomic gift claim:
   *  - condition-check match META: state ∈ {COUNTDOWN, ACTIVE} AND startsAt <= now AND endsAt > now
   *  - condition-check the connection: seq = expectedSeq (position used for the proximity check is current)
   *  - update GIFT: set claimedBy/claimedVillageId/claimedAt (cond claimedBy absent/null)
   *  - update SCORE#villageId: ADD points
   * Maps cancellation reasons to ClaimFailure (gift → ALREADY_CLAIMED, match → NOT_ACTIVE,
   * connection → STALE_POSITION, TransactionConflict → CONTENTION).
   */
  claimGift(input: {
    matchId: string;
    giftId: string;
    playerId: string;
    villageId: string;
    connectionId: string;
    expectedSeq: number;
    now: number;
    points: number;
  }): Promise<ClaimResult>;
  /** Best effort: COUNTDOWN → ACTIVE when startsAt <= now. */
  markMatchActive(matchId: string, now: number): Promise<void>;
  /** Conditional: state ∈ {COUNTDOWN, ACTIVE} AND endsAt > newEndsAt → set endsAt = newEndsAt. */
  shortenMatch(matchId: string, newEndsAt: number): Promise<boolean>;
  /** Conditional transition COUNTDOWN/ACTIVE → FINALIZING when endsAt <= now. */
  beginFinalize(matchId: string, now: number): Promise<BeginFinalizeResult>;
  /**
   * Atomic, exactly-once: for each award put AWARD#villageId marker (cond not
   * exists) + VILLAGE META score ADD points + festival round points ADD
   * (FESTIVAL#roundId / VPTS#villageId); match META → FINISHED with result
   * (cond state = FINALIZING). Returns 'already' when the condition fails
   * because another invocation completed it.
   */
  completeFinalize(
    matchId: string,
    result: MatchResult,
    awards: { villageId: string; points: number }[],
    roundId: number,
  ): Promise<'ok' | 'already'>;

  // ── festival rounds ──────────────────────────────────────────────────────
  getRoundPoints(roundId: number): Promise<Record<string, number>>;
  /** Cond not exists — true only for the first closer. */
  putFestivalRound(r: FestivalRoundRecord): Promise<boolean>;
  getFestivalRound(roundId: number): Promise<FestivalRoundRecord | null>;
}

export interface Gateway {
  /** Push an event to one WebSocket connection. Returns false when the connection is gone (HTTP 410). */
  send(connectionId: string, event: ServerEvent): Promise<boolean>;
  /** Force-close a connection (best effort). */
  close(connectionId: string): Promise<void>;
}

export interface MatchTimers {
  /** Arrange for a 'start' tick at startsAt and a 'finalize' tick at endsAt (+ a recovery finalize). */
  schedule(m: { matchId: string; startsAt: number; endsAt: number }): Promise<void>;
}

export interface Clock {
  now(): number;
}

export interface Logger {
  debug(msg: string, data?: Record<string, unknown>): void;
  info(msg: string, data?: Record<string, unknown>): void;
  warn(msg: string, data?: Record<string, unknown>): void;
  error(msg: string, data?: Record<string, unknown>): void;
}

export type MetricName =
  | 'MoveAccepted'
  | 'MoveRejected'
  | 'GiftClaimed'
  | 'GiftConflict'
  | 'DecorationUpdated'
  | 'DecorationConflict'
  | 'MatchStarted'
  | 'FinalizeOk'
  | 'FinalizeFailed'
  | 'StaleConnection'
  | 'RoomJoined'
  | 'FestivalRoundClosed';

export interface Metrics {
  count(name: MetricName, value?: number): void;
}

export interface GameDeps {
  repo: Repo;
  gateway: Gateway;
  clock: Clock;
  timers: MatchTimers;
  log: Logger;
  metrics: Metrics;
  config: GameConfig;
}

export const consoleLogger = (prefix = 'game'): Logger => ({
  debug: () => {},
  info: (msg, data) => console.log(`[${prefix}] ${msg}`, data ? JSON.stringify(data) : ''),
  warn: (msg, data) => console.warn(`[${prefix}] ${msg}`, data ? JSON.stringify(data) : ''),
  error: (msg, data) => console.error(`[${prefix}] ${msg}`, data ? JSON.stringify(data) : ''),
});

export const noopMetrics: Metrics = { count: () => {} };
export const systemClock: Clock = { now: () => Date.now() };
