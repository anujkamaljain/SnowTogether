/**
 * Game-wide constants. All distances are meters, all times are UTC epoch
 * milliseconds unless suffixed with _S (seconds). Every numeric game rule is a
 * configurable design default (see GameConfig), not an external requirement.
 */

export const GAME_NAME = 'SnowTogether';
export const PROTOCOL_VERSION = 1;

// ── Movement ────────────────────────────────────────────────────────────────
export const PLAYER_RADIUS = 0.45;
export const PLAYER_RUN_SPEED = 6.2; // m/s
export const PLAYER_WALK_SPEED = 2.6; // m/s
/** Client sends position updates at 5 Hz while moving. */
export const MOVE_SEND_INTERVAL_MS = 200;
/** Server allows this multiple of the max speed (network jitter, clock skew). */
export const MOVE_SPEED_TOLERANCE = 1.3;
/** Token-bucket movement budget (meters) — absorbs bursts of queued packets. */
export const MOVE_BUDGET_MAX_M = 7.5;
export const MOVE_BUDGET_INITIAL_M = 4;
/** Server collision uses a slightly smaller radius than the client so legal client moves never get rejected. */
export const SERVER_COLLISION_MARGIN = 0.15;
/** A move's sample time may be at most this far behind the server clock (and never ahead of it). */
export const MOVE_SAMPLE_MAX_AGE_MS = 1000;

// ── Rooms & presence ────────────────────────────────────────────────────────
export const MAX_VILLAGE_MEMBERS = 4;
export const MIN_VILLAGE_MEMBERS = 2;
export const MAX_ROOM_CONNECTIONS = 16;
export const PRESENCE_TTL_S = 180;
export const HEARTBEAT_MS = 25_000;

// ── Village ─────────────────────────────────────────────────────────────────
export const TREE_SLOT_COUNT = 12;
/** Must be within this distance of the tree centre to decorate. */
export const DECORATE_RADIUS = 9;
export const DAILY_GIFT_CAP = 3;
export const GIFT_IN_TTL_S = 7 * 86400;
export const MAX_GIFTS_IN_SNAPSHOT = 16;

// ── Arena / Gift Hunt ───────────────────────────────────────────────────────
/** Client auto-claims inside this radius. */
export const GIFT_CLAIM_RADIUS = 1.8;
/** Extra slack the server allows on top of the claim radius. */
export const GIFT_CLAIM_TOLERANCE = 0.9;

// ── Identity ────────────────────────────────────────────────────────────────
export const ACCESS_TOKEN_TTL_S = 12 * 3600;
export const REFRESH_TOKEN_TTL_S = 30 * 86400;
export const WS_TICKET_TTL_S = 60;
export const NAME_MIN = 2;
export const NAME_MAX = 16;
export const VILLAGE_NAME_MIN = 3;
export const VILLAGE_NAME_MAX = 24;
export const INVITE_CODE_LENGTH = 6;
/** No I, L, O, 0, 1 — easy to read aloud and type on a phone. */
export const INVITE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

// ── Season ──────────────────────────────────────────────────────────────────
export const SEASON_ID = 'S1';
export const LEADERBOARD_LIMIT = 50;

export interface SeasonPoints {
  win: number;
  loss: number;
  tie: number;
}

/** Tunable rules. Deployed stacks can override these through SSM Parameter Store. */
export interface GameConfig {
  matchDurationMs: number;
  countdownMs: number;
  giftCount: number;
  giftPoints: number;
  maxPlayersPerSide: number;
  /** Delay between finalization and the synchronized reveal/fireworks. */
  revealDelayMs: number;
  /** Length of a festival round (one ranked match per village per round). */
  festivalRoundMs: number;
  seasonPoints: SeasonPoints;
}

export const DEFAULT_GAME_CONFIG: GameConfig = {
  matchDurationMs: 60_000,
  countdownMs: 5_000,
  giftCount: 20,
  giftPoints: 10,
  maxPlayersPerSide: 2,
  revealDelayMs: 3_000,
  festivalRoundMs: 30 * 60_000,
  seasonPoints: { win: 100, loss: 25, tie: 50 },
};

export function mergeGameConfig(partial: Partial<GameConfig> | null | undefined): GameConfig {
  if (!partial) return { ...DEFAULT_GAME_CONFIG, seasonPoints: { ...DEFAULT_GAME_CONFIG.seasonPoints } };
  const num = (v: unknown, d: number, min: number, max: number) =>
    typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : d;
  const d = DEFAULT_GAME_CONFIG;
  return {
    matchDurationMs: num(partial.matchDurationMs, d.matchDurationMs, 15_000, 300_000),
    countdownMs: num(partial.countdownMs, d.countdownMs, 1_000, 30_000),
    giftCount: Math.round(num(partial.giftCount, d.giftCount, 2, 40)),
    giftPoints: Math.round(num(partial.giftPoints, d.giftPoints, 1, 1000)),
    maxPlayersPerSide: Math.round(num(partial.maxPlayersPerSide, d.maxPlayersPerSide, 1, 4)),
    revealDelayMs: num(partial.revealDelayMs, d.revealDelayMs, 1_000, 15_000),
    festivalRoundMs: num(partial.festivalRoundMs, d.festivalRoundMs, 60_000, 7 * 86_400_000),
    seasonPoints: {
      win: Math.round(num(partial.seasonPoints?.win, d.seasonPoints.win, 0, 10_000)),
      loss: Math.round(num(partial.seasonPoints?.loss, d.seasonPoints.loss, 0, 10_000)),
      tie: Math.round(num(partial.seasonPoints?.tie, d.seasonPoints.tie, 0, 10_000)),
    },
  };
}

export function roundIdAt(now: number, roundMs: number): number {
  return Math.floor(now / roundMs);
}

export function roundWindow(roundId: number, roundMs: number): { start: number; end: number } {
  return { start: roundId * roundMs, end: (roundId + 1) * roundMs };
}

/** UTC day key, e.g. 20261218 — used for daily caps. */
export function dayKey(now: number): number {
  const d = new Date(now);
  return d.getUTCFullYear() * 10000 + (d.getUTCMonth() + 1) * 100 + d.getUTCDate();
}
