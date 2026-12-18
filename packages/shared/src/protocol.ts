/**
 * Wire protocol. Client → server WebSocket actions are validated with Zod on
 * the server. Every server event uses the envelope
 *   { type, roomId?, requestId?, version?, serverTime, payload }.
 * API Gateway routes WebSocket frames by `$request.body.action`.
 */
import * as z from 'zod';
import { AVATAR_IDS, EMOTE_IDS, KIOSK_GIFT_IDS, ORNAMENT_IDS } from './catalog';
import type { AvatarId, EmoteId, KioskGiftId, OrnamentId } from './catalog';
import { INVITE_CODE_LENGTH, NAME_MAX, NAME_MIN, TREE_SLOT_COUNT, VILLAGE_NAME_MAX, VILLAGE_NAME_MIN } from './constants';

// ── Primitive schemas ───────────────────────────────────────────────────────

export const ID_PATTERN = /^[a-z]_[a-z0-9]{8,32}$/;
export const IdSchema = z.string().regex(ID_PATTERN);
export const RoomIdSchema = z.string().regex(/^(village|arena):[a-z]_[a-z0-9]{8,32}$/);
export const AvatarIdSchema = z.enum(AVATAR_IDS);
export const OrnamentIdSchema = z.enum(ORNAMENT_IDS);
export const EmoteIdSchema = z.enum(EMOTE_IDS);
export const KioskGiftIdSchema = z.enum(KIOSK_GIFT_IDS);
export const RequestIdSchema = z.string().min(4).max(64).regex(/^[A-Za-z0-9_-]+$/);

/** Letters (any script), digits, space and a few safe punctuation marks. */
const NAME_RE = /^[\p{L}\p{N}][\p{L}\p{N} _.'-]*$/u;

export function normalizeName(s: string): string {
  return s.normalize('NFC').replace(/\s+/g, ' ').trim();
}

export const PlayerNameSchema = z
  .string()
  .transform(normalizeName)
  .pipe(z.string().min(NAME_MIN).max(NAME_MAX).regex(NAME_RE, 'Use letters, numbers, spaces, . _ \' -'));

export const VillageNameSchema = z
  .string()
  .transform(normalizeName)
  .pipe(z.string().min(VILLAGE_NAME_MIN).max(VILLAGE_NAME_MAX).regex(NAME_RE, 'Use letters, numbers, spaces, . _ \' -'));

export const InviteCodeSchema = z
  .string()
  .transform((s) => s.replace(/[\s-]/g, '').toUpperCase())
  .pipe(z.string().length(INVITE_CODE_LENGTH).regex(/^[A-Z0-9]+$/));

const Coord = z.number().finite().min(-500).max(500);
const Dir = z.number().finite().min(-20).max(20);

// ── Client → server (WebSocket) ─────────────────────────────────────────────

export const JoinRoomAction = z.object({
  action: z.literal('joinRoom'),
  roomId: RoomIdSchema,
  /** Optional preferred entry point (village only). */
  entry: z.enum(['spawn', 'portal']).optional(),
  /** Optional position hint when re-joining the same village after a reconnect. */
  x: Coord.optional(),
  z: Coord.optional(),
  requestId: RequestIdSchema.optional(),
});

export const LeaveRoomAction = z.object({
  action: z.literal('leaveRoom'),
  requestId: RequestIdSchema.optional(),
});

export const PingAction = z.object({
  action: z.literal('ping'),
  /** client performance-free wall clock (ms) echoed back for RTT/offset estimation */
  t: z.number().finite(),
});

export const AnimSchema = z.enum(['idle', 'walk', 'run']);
export type Anim = z.infer<typeof AnimSchema>;

export const MoveAction = z.object({
  action: z.literal('move'),
  roomId: RoomIdSchema,
  x: Coord,
  z: Coord,
  dir: Dir,
  seq: z.number().int().min(1).max(2 ** 31),
  anim: AnimSchema.optional(),
  /** When the position was sampled, on the sender's server-synced clock (ms). The server clamps it. */
  t: z.number().finite().optional(),
});

export const DecorateAction = z.object({
  action: z.literal('decorate'),
  slotId: z.number().int().min(0).max(TREE_SLOT_COUNT - 1),
  /** null removes your own ornament from the slot */
  itemId: OrnamentIdSchema.nullable(),
  /** the slot version the client last saw (optimistic concurrency) */
  version: z.number().int().min(0),
  requestId: RequestIdSchema.optional(),
});

export const ResetSlotAction = z.object({
  action: z.literal('resetSlot'),
  /** owner only: clear one slot, or all slots when omitted */
  slotId: z.number().int().min(0).max(TREE_SLOT_COUNT - 1).optional(),
  requestId: RequestIdSchema.optional(),
});

export const ClaimGiftAction = z.object({
  action: z.literal('claimGift'),
  matchId: IdSchema,
  giftId: z.string().regex(/^g\d{1,3}$/),
  requestId: RequestIdSchema,
  /** latest local position — validated exactly like a move before the claim */
  x: Coord,
  z: Coord,
  dir: Dir,
  seq: z.number().int().min(1).max(2 ** 31),
});

export const EmoteAction = z.object({
  action: z.literal('emote'),
  emote: EmoteIdSchema,
});

export const FinalizeAction = z.object({
  action: z.literal('finalize'),
  matchId: IdSchema,
});

export const ClientActionSchema = z.discriminatedUnion('action', [
  JoinRoomAction,
  LeaveRoomAction,
  PingAction,
  MoveAction,
  DecorateAction,
  ResetSlotAction,
  ClaimGiftAction,
  EmoteAction,
  FinalizeAction,
]);

export type JoinRoomAction = z.infer<typeof JoinRoomAction>;
export type MoveAction = z.infer<typeof MoveAction>;
export type DecorateAction = z.infer<typeof DecorateAction>;
export type ResetSlotAction = z.infer<typeof ResetSlotAction>;
export type ClaimGiftAction = z.infer<typeof ClaimGiftAction>;
export type ClientAction = z.infer<typeof ClientActionSchema>;
export type ClientActionName = ClientAction['action'];
export const CLIENT_ACTIONS: readonly ClientActionName[] = [
  'joinRoom',
  'leaveRoom',
  'ping',
  'move',
  'decorate',
  'resetSlot',
  'claimGift',
  'emote',
  'finalize',
];

/** Max accepted WebSocket frame (bytes). API Gateway allows more; we keep it tight. */
export const MAX_ACTION_BYTES = 2048;

// ── HTTP request bodies ─────────────────────────────────────────────────────

export const CreateSessionBody = z.object({
  name: PlayerNameSchema.optional(),
  avatar: AvatarIdSchema.optional(),
  /** resume an existing guest identity */
  playerId: IdSchema.optional(),
  refreshToken: z.string().min(16).max(128).optional(),
});

export const UpdateProfileBody = z
  .object({
    name: PlayerNameSchema.optional(),
    avatar: AvatarIdSchema.optional(),
  })
  .refine((b) => b.name !== undefined || b.avatar !== undefined, 'Nothing to update');

export const CreateVillageBody = z.object({
  name: VillageNameSchema,
  isPublic: z.boolean().default(true),
});

export const JoinVillageBody = z.object({
  code: InviteCodeSchema,
  /** leave the current village (if allowed) and join this one */
  switchVillage: z.boolean().optional(),
});

export const CreateMatchBody = z.object({
  mode: z.enum(['ranked', 'practice']),
});

export const ReadyBody = z.object({
  ready: z.boolean(),
});

export const SendGiftBody = z.object({
  toVillageId: IdSchema,
  itemId: KioskGiftIdSchema,
});

// ── Shared state shapes ─────────────────────────────────────────────────────

export type MatchMode = 'ranked' | 'practice';
export type MatchState = 'WAITING' | 'COUNTDOWN' | 'ACTIVE' | 'FINALIZING' | 'FINISHED' | 'CANCELLED';
export type RoomKind = 'village' | 'arena';
export type PresenceRole = 'member' | 'visitor' | 'competitor' | 'spectator';

export interface PresencePlayer {
  playerId: string;
  name: string;
  avatar: AvatarId;
  villageId: string | null;
  role: PresenceRole;
  x: number;
  z: number;
  dir: number;
  anim: Anim;
  seq: number;
}

export interface SlotState {
  slotId: number;
  itemId: OrnamentId | null;
  ownerId: string | null;
  ownerName: string | null;
  version: number;
  updatedAt: number;
}

export interface MemberState {
  playerId: string;
  name: string;
  avatar: AvatarId;
  role: 'owner' | 'member';
  joinedAt: number;
}

export interface VillageSummary {
  villageId: string;
  name: string;
  ownerId: string;
  isPublic: boolean;
  /** season festival points */
  score: number;
  memberCount: number;
  ornamentCount: number;
  createdAt: number;
  version: number;
}

export interface GiftInState {
  giftInId: string;
  itemId: KioskGiftId;
  fromName: string;
  fromVillageName: string | null;
  createdAt: number;
}

export interface VillageState extends VillageSummary {
  members: MemberState[];
  slots: SlotState[];
  giftsIn: GiftInState[];
  /** only present for members */
  inviteCode?: string;
}

export interface MatchPlayerState {
  playerId: string;
  name: string;
  avatar: AvatarId;
  ready: boolean;
}

export interface MatchSideState {
  villageId: string;
  villageName: string;
  players: MatchPlayerState[];
}

export interface GiftState {
  giftId: string;
  x: number;
  z: number;
  claimedBy: string | null;
  claimedVillageId: string | null;
}

export interface MatchResult {
  winnerIds: string[];
  scores: Record<string, number>;
  /** season festival points awarded (ranked only) */
  awards: Record<string, number>;
  revealAt: number;
  fireworksSeed: number;
  finalizedAt: number;
  topCollector: { playerId: string; name: string; gifts: number } | null;
  villageNames: Record<string, string>;
}

export interface MatchSnapshot {
  matchId: string;
  mode: MatchMode;
  state: MatchState;
  hostPlayerId: string;
  createdAt: number;
  roundId: number;
  sides: [MatchSideState, MatchSideState | null];
  /** frozen at start: villageId → playerIds */
  roster: Record<string, string[]> | null;
  startsAt: number | null;
  endsAt: number | null;
  gifts: GiftState[] | null;
  scores: Record<string, number>;
  result: MatchResult | null;
  version: number;
  config: { durationMs: number; countdownMs: number; giftCount: number; giftPoints: number; maxPlayersPerSide: number };
}

export interface RoomSnapshot {
  roomId: string;
  kind: RoomKind;
  you: { playerId: string; x: number; z: number; dir: number; seq: number; role: PresenceRole };
  players: PresencePlayer[];
  village: VillageState | null;
  match: MatchSnapshot | null;
}

export interface FestivalRoundEvent {
  roundId: number;
  revealAt: number;
  winnerIds: string[];
  winnerNames: string[];
  points: Record<string, number>;
  seed: number;
}

// ── Server → client events ──────────────────────────────────────────────────

export interface Envelope<T extends string, P> {
  type: T;
  roomId?: string;
  requestId?: string;
  version?: number;
  serverTime: number;
  payload: P;
}

export interface ServerEventMap {
  ROOM_SNAPSHOT: RoomSnapshot;
  PLAYER_JOINED: { player: PresencePlayer };
  PLAYER_LEFT: { playerId: string };
  /** `t`: when the position was sampled (the sender's clock, clamped by the server); receivers interpolate on it. */
  PLAYER_MOVED: { playerId: string; x: number; z: number; dir: number; seq: number; anim: Anim; t: number };
  MOVE_REJECTED: { x: number; z: number; dir: number; seq: number; reason: string };
  DECORATION_UPDATED: { slot: SlotState; ornamentCount: number; byPlayerId: string };
  CONFLICT: { slot: SlotState; reason: string };
  GIFT_CLAIMED: { matchId: string; giftId: string; playerId: string; villageId: string };
  SCORE_UPDATED: { matchId: string; scores: Record<string, number>; claimed: number };
  CLAIM_REJECTED: { matchId: string; giftId: string; reason: string };
  MATCH_UPDATED: { match: MatchSnapshot };
  MATCH_STARTED: { match: MatchSnapshot };
  MATCH_ENDED: { matchId: string; scores: Record<string, number> };
  FESTIVAL_REVEAL: { matchId: string; result: MatchResult };
  FESTIVAL_ROUND: FestivalRoundEvent;
  VILLAGE_UPDATED: { village: VillageSummary; members: MemberState[] };
  GIFT_RECEIVED: { gift: GiftInState };
  EMOTE: { playerId: string; emote: EmoteId };
  PONG: { t: number };
  KICKED: { reason: 'DUPLICATE_SESSION' | 'REMOVED' };
  ERROR: { code: string; message: string };
}

export type ServerEventType = keyof ServerEventMap;
export type ServerEvent = { [K in ServerEventType]: Envelope<K, ServerEventMap[K]> }[ServerEventType];
export type ServerEventOf<K extends ServerEventType> = Envelope<K, ServerEventMap[K]>;

export function makeEvent<K extends ServerEventType>(
  type: K,
  payload: ServerEventMap[K],
  serverTime: number,
  extra?: { roomId?: string; requestId?: string; version?: number },
): ServerEventOf<K> {
  const ev: ServerEventOf<K> = { type, serverTime, payload } as ServerEventOf<K>;
  if (extra?.roomId) ev.roomId = extra.roomId;
  if (extra?.requestId) ev.requestId = extra.requestId;
  if (extra?.version !== undefined) ev.version = extra.version;
  return ev;
}

// ── HTTP responses ──────────────────────────────────────────────────────────

export interface ProfileState {
  playerId: string;
  name: string;
  avatar: AvatarId;
  villageId: string | null;
  village: VillageSummary | null;
}

export interface SessionResponse {
  playerId: string;
  accessToken: string;
  accessExpiresAt: number;
  refreshToken: string;
  profile: ProfileState;
}

export interface TicketResponse {
  ticket: string;
  expiresAt: number;
}

export interface CreateVillageResponse {
  village: VillageState;
  inviteCode: string;
}

export interface LeaderboardEntry {
  rank: number;
  villageId: string;
  name: string;
  score: number;
  memberCount: number;
  ornamentCount: number;
  isPublic: boolean;
}

export interface LeaderboardResponse {
  seasonId: string;
  entries: LeaderboardEntry[];
  roundId: number;
  roundEndsAt: number;
  lastRound: FestivalRoundEvent | null;
}

export interface ApiErrorBody {
  error: { code: string; message: string };
}

export type HealthResponse = { ok: true; stage: string; serverTime: number; version: string };

export type { AvatarId, EmoteId, KioskGiftId, OrnamentId };
