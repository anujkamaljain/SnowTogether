export type ErrorCode =
  | 'BAD_REQUEST'
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'VILLAGE_FULL'
  | 'ALREADY_MEMBER'
  | 'ALREADY_IN_VILLAGE'
  | 'INVITE_TAKEN'
  | 'NOT_IN_VILLAGE'
  | 'OWNER_CANNOT_LEAVE'
  | 'MATCH_FULL'
  | 'SIDE_FULL'
  | 'MATCH_NOT_WAITING'
  | 'NOT_READY'
  | 'NOT_HOST'
  | 'ALREADY_RANKED'
  | 'RATE_LIMITED'
  | 'ROOM_FULL'
  | 'TOO_FAR'
  | 'TOO_EARLY'
  | 'INTERNAL';

const STATUS: Record<ErrorCode, number> = {
  BAD_REQUEST: 400,
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  VILLAGE_FULL: 409,
  ALREADY_MEMBER: 409,
  ALREADY_IN_VILLAGE: 409,
  INVITE_TAKEN: 409,
  NOT_IN_VILLAGE: 409,
  OWNER_CANNOT_LEAVE: 409,
  MATCH_FULL: 409,
  SIDE_FULL: 409,
  MATCH_NOT_WAITING: 409,
  NOT_READY: 409,
  NOT_HOST: 403,
  ALREADY_RANKED: 409,
  RATE_LIMITED: 429,
  ROOM_FULL: 409,
  TOO_FAR: 409,
  TOO_EARLY: 409,
  INTERNAL: 500,
};

export class GameError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  constructor(code: ErrorCode, message?: string) {
    super(message ?? code);
    this.name = 'GameError';
    this.code = code;
    this.status = STATUS[code];
  }
}

export function isGameError(e: unknown, code?: ErrorCode): e is GameError {
  return e instanceof GameError && (code === undefined || e.code === code);
}
