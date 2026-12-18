/**
 * Guest identity. The server issues short-lived HS256 access tokens (signed
 * with a key that only lives server-side — Secrets Manager in AWS) and opaque
 * refresh tokens stored as SHA-256 hashes. WebSockets authenticate with a
 * single-use 60-second ticket so long-lived tokens never appear in URLs/logs.
 * Client-supplied player IDs are never trusted.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { GameError } from '@snowtogether/game';

export interface AccessTokenPayload {
  sub: string;
  iat: number;
  exp: number;
  typ: 'access';
}

const b64url = (s: string) => Buffer.from(s).toString('base64url');
const HEADER = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));

export function signAccessToken(secret: string, playerId: string, nowMs: number, ttlS: number): { token: string; expiresAt: number } {
  const iat = Math.floor(nowMs / 1000);
  const payload: AccessTokenPayload = { sub: playerId, iat, exp: iat + ttlS, typ: 'access' };
  const body = b64url(JSON.stringify(payload));
  const sig = createHmac('sha256', secret).update(`${HEADER}.${body}`).digest('base64url');
  return { token: `${HEADER}.${body}.${sig}`, expiresAt: payload.exp * 1000 };
}

export function verifyAccessToken(secret: string, token: string, nowMs: number): AccessTokenPayload | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [h, b, s] = parts as [string, string, string];
  if (h !== HEADER) return null;
  const expected = createHmac('sha256', secret).update(`${h}.${b}`).digest();
  let given: Buffer;
  try {
    given = Buffer.from(s, 'base64url');
  } catch {
    return null;
  }
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  try {
    const p = JSON.parse(Buffer.from(b, 'base64url').toString('utf8')) as AccessTokenPayload;
    if (p.typ !== 'access' || typeof p.sub !== 'string' || typeof p.exp !== 'number') return null;
    if (p.exp * 1000 <= nowMs) return null;
    return p;
  } catch {
    return null;
  }
}

export function bearerPlayerId(secret: string, authorization: string | undefined, nowMs: number): string {
  const m = /^Bearer\s+(.+)$/i.exec(authorization ?? '');
  if (!m) throw new GameError('UNAUTHORIZED', 'Missing access token');
  const p = verifyAccessToken(secret, m[1]!.trim(), nowMs);
  if (!p) throw new GameError('UNAUTHORIZED', 'Session expired — please sign in again');
  return p.sub;
}

export function safeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  return timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
}

export function ticketHash(ticket: string): string {
  return createHmac('sha256', 'ws-ticket').update(ticket).digest('hex');
}
