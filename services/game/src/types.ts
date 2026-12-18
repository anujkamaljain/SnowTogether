/** Persistence records. These mirror the DynamoDB items (see services/api/src/aws/dynamoRepo.ts). */
import type {
  Anim,
  AvatarId,
  KioskGiftId,
  MatchMode,
  MatchResult,
  MatchState,
  OrnamentId,
  PresenceRole,
} from '@snowtogether/shared';

export interface PlayerRecord {
  playerId: string;
  name: string;
  avatar: AvatarId;
  villageId: string | null;
  /** sha256 hex of the current refresh token */
  refreshHash: string;
  refreshExpiresAt: number;
  createdAt: number;
  updatedAt: number;
}

export interface VillageMeta {
  villageId: string;
  name: string;
  ownerId: string;
  isPublic: boolean;
  /** Plain invite code — only ever returned to members. Lookup goes through the hashed INVITE mapping. */
  inviteCode: string;
  /** Season festival points. */
  score: number;
  memberCount: number;
  ornamentCount: number;
  createdAt: number;
  /** Bumped on membership changes. */
  version: number;
}

export interface MemberRecord {
  villageId: string;
  playerId: string;
  name: string;
  avatar: AvatarId;
  role: 'owner' | 'member';
  joinedAt: number;
}

export interface SlotRecord {
  slotId: number;
  itemId: OrnamentId | null;
  ownerId: string | null;
  ownerName: string | null;
  version: number;
  updatedAt: number;
}

export interface GiftInRecord {
  giftInId: string;
  /** recipient village */
  villageId: string;
  itemId: KioskGiftId;
  fromPlayerId: string;
  fromName: string;
  fromVillageId: string | null;
  fromVillageName: string | null;
  createdAt: number;
}

export interface ConnectionRecord {
  connectionId: string;
  playerId: string;
  name: string;
  avatar: AvatarId;
  villageId: string | null;
  roomId: string | null;
  role: PresenceRole;
  x: number;
  z: number;
  dir: number;
  anim: Anim;
  /** last accepted movement sequence number */
  seq: number;
  /** token-bucket movement budget in meters */
  budget: number;
  lastMoveAt: number;
  connectedAt: number;
  /** epoch SECONDS — DynamoDB TTL; expired records are filtered at read time */
  ttl: number;
}

export interface MatchPlayerRecord {
  playerId: string;
  name: string;
  avatar: AvatarId;
  ready: boolean;
}

export interface MatchSideRecord {
  villageId: string;
  villageName: string;
  players: MatchPlayerRecord[];
}

export interface MatchConfigRecord {
  durationMs: number;
  countdownMs: number;
  giftCount: number;
  giftPoints: number;
  maxPlayersPerSide: number;
}

export interface MatchRecord {
  matchId: string;
  mode: MatchMode;
  state: MatchState;
  hostPlayerId: string;
  createdAt: number;
  /** festival round the match counts toward (set at start) */
  roundId: number;
  sideA: MatchSideRecord;
  sideB: MatchSideRecord | null;
  /** frozen at start: villageId → playerIds */
  roster: Record<string, string[]> | null;
  startsAt: number | null;
  endsAt: number | null;
  seed: number | null;
  result: MatchResult | null;
  config: MatchConfigRecord;
  version: number;
  updatedAt: number;
}

export interface GiftRecord {
  giftId: string;
  x: number;
  z: number;
  claimedBy: string | null;
  claimedVillageId: string | null;
  claimedAt: number | null;
}

export interface FestivalRoundRecord {
  roundId: number;
  closedAt: number;
  revealAt: number;
  winnerIds: string[];
  winnerNames: string[];
  points: Record<string, number>;
  seed: number;
}
