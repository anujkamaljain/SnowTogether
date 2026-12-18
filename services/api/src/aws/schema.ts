/**
 * Physical AWS schema shared by the DynamoDB repo, the Lambda wiring and the
 * CDK stack (infra/). Keep this file dependency-free: the CDK app imports it.
 *
 * World    (pk, sk)        PLAYER#id/PROFILE · TICKET#hash/META · VILLAGE#id/{META, MEMBER#pid, SLOT#nn, GIFTIN#<ms13>#id}
 *                          INVITE#hash/META · GIFTCAP#pid#day/META · RANKED#roundId/VILLAGE#id
 *                          GSI byScore: lb (S) + score (N), projection ALL, sparse (only village META has `lb`)
 * Presence (connectionId)  GSI byRoom: roomId + connectionId, KEYS_ONLY, sparse (roomId absent when null)
 *                          GSI byPlayer: playerId, KEYS_ONLY
 * Matches  (pk, sk)        MATCH#id/{META, GIFT#gN, SCORE#vid, AWARD#vid} · FESTIVAL#roundId/{META, VPTS#vid}
 *                          GSI byOpen: openKey (S) + createdAt (N), projection ALL, sparse (openKey only while WAITING)
 * Every table uses the TTL attribute `ttl` (epoch seconds).
 */

export const TTL_ATTRIBUTE = 'ttl';

export const GSI = {
  /** World: season leaderboard (lb = SEASON_ID, score desc). */
  byScore: 'byScore',
  /** Presence: connections currently in a room. */
  byRoom: 'byRoom',
  /** Presence: connections of one player. */
  byPlayer: 'byPlayer',
  /** Matches: WAITING lobbies, newest first. */
  byOpen: 'byOpen',
} as const;

/** Matches-table items (META, GIFT, SCORE, AWARD) expire one week after the match. */
export const MATCH_ITEM_TTL_S = 7 * 86_400;

/** EventBridge Scheduler recovery finalize fires this long after endsAt. */
export const RECOVERY_FINALIZE_DELAY_MS = 90_000;

/** Lambda environment variable names (set by infra/, read by services/api/src/aws/*). */
export const ENV = {
  STAGE: 'STAGE',
  WORLD_TABLE: 'WORLD_TABLE',
  PRESENCE_TABLE: 'PRESENCE_TABLE',
  MATCHES_TABLE: 'MATCHES_TABLE',
  WS_MANAGEMENT_ENDPOINT: 'WS_MANAGEMENT_ENDPOINT',
  SESSION_SECRET_ARN: 'SESSION_SECRET_ARN',
  GAME_CONFIG_PARAM: 'GAME_CONFIG_PARAM',
  ALLOWED_ORIGINS: 'ALLOWED_ORIGINS',
  STATE_MACHINE_ARN: 'STATE_MACHINE_ARN',
  SCHEDULE_GROUP: 'SCHEDULE_GROUP',
  TIMER_FUNCTION_ARN: 'TIMER_FUNCTION_ARN',
  SCHEDULER_ROLE_ARN: 'SCHEDULER_ROLE_ARN',
  DLQ_ARN: 'DLQ_ARN',
} as const;

/** Custom CloudWatch metrics (Powertools EMF). Dimensions are fixed and low-cardinality: service + stage. */
export const METRICS = {
  namespace: 'SnowTogether',
  service: 'snowtogether',
} as const;
