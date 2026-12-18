/** Transport-agnostic HTTP router (API Gateway HTTP API payload v2 → this, or the local server). */
import {
  ACCESS_TOKEN_TTL_S,
  CreateMatchBody,
  CreateSessionBody,
  CreateVillageBody,
  JoinVillageBody,
  REFRESH_TOKEN_TTL_S,
  ReadyBody,
  SendGiftBody,
  UpdateProfileBody,
  WS_TICKET_TTL_S,
  AVATAR_IDS,
} from '@snowtogether/shared';
import type { ProfileState, SessionResponse, TicketResponse } from '@snowtogether/shared';
import {
  GameError,
  createMatch,
  createVillage,
  getLeaderboard,
  getMatchForPlayer,
  getVillageForPlayer,
  isGameError,
  joinMatch,
  joinVillageByCode,
  leaveMatch,
  leaveVillage,
  listOpenMatches,
  newId,
  randomToken,
  refreshConnectionsForPlayer,
  sendKioskGift,
  setReady,
  sha256Hex,
  startMatch,
  toVillageSummary,
  announceVillage,
} from '@snowtogether/game';
import type { PlayerRecord } from '@snowtogether/game';
import type { z } from 'zod';
import { bearerPlayerId, safeEqualHex, signAccessToken, ticketHash } from './auth';
import type { ApiDeps } from './deps';

export interface HttpRequest {
  method: string;
  /** path without stage prefix, e.g. /villages/v_abc/join */
  path: string;
  headers: Record<string, string | undefined>;
  query: Record<string, string | undefined>;
  body: string | null;
}

export interface HttpResponse {
  status: number;
  body: unknown;
  headers?: Record<string, string>;
}

const MAX_BODY = 8 * 1024;

function lowerHeaders(h: Record<string, string | undefined>): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(h)) out[k.toLowerCase()] = v;
  return out;
}

function parseBody<S extends z.ZodType>(schema: S, raw: string | null): z.infer<S> {
  if (raw && raw.length > MAX_BODY) throw new GameError('BAD_REQUEST', 'Body too large');
  let json: unknown = {};
  if (raw && raw.trim()) {
    try {
      json = JSON.parse(raw);
    } catch {
      throw new GameError('BAD_REQUEST', 'Invalid JSON');
    }
  }
  const r = schema.safeParse(json);
  if (!r.success) {
    const issue = r.error.issues[0];
    throw new GameError('BAD_REQUEST', issue ? `${issue.path.join('.') || 'body'}: ${issue.message}` : 'Invalid body');
  }
  return r.data;
}

async function profileOf(deps: ApiDeps, p: PlayerRecord): Promise<ProfileState> {
  const village = p.villageId ? await deps.repo.getVillage(p.villageId) : null;
  return {
    playerId: p.playerId,
    name: p.name,
    avatar: p.avatar,
    villageId: village ? p.villageId : null,
    village: village ? toVillageSummary(village) : null,
  };
}

async function createSession(deps: ApiDeps, raw: string | null): Promise<SessionResponse> {
  const body = parseBody(CreateSessionBody, raw);
  const now = deps.clock.now();
  const refreshToken = randomToken(32);
  const refreshHash = sha256Hex(refreshToken);
  const refreshExpiresAt = now + REFRESH_TOKEN_TTL_S * 1000;

  if (body.playerId && body.refreshToken) {
    const p = await deps.repo.getPlayer(body.playerId);
    if (p && p.refreshExpiresAt > now && safeEqualHex(p.refreshHash, sha256Hex(body.refreshToken))) {
      await deps.repo.updatePlayer(p.playerId, { refreshHash, refreshExpiresAt, updatedAt: now });
      const access = signAccessToken(deps.secret, p.playerId, now, ACCESS_TOKEN_TTL_S);
      return {
        playerId: p.playerId,
        accessToken: access.token,
        accessExpiresAt: access.expiresAt,
        refreshToken,
        profile: await profileOf(deps, p),
      };
    }
    if (!body.name) throw new GameError('UNAUTHORIZED', 'Session expired — choose a name to start again');
  }
  if (!body.name) throw new GameError('BAD_REQUEST', 'Choose a display name');
  const player: PlayerRecord = {
    playerId: newId('p'),
    name: body.name,
    avatar: body.avatar ?? AVATAR_IDS[Math.floor(Math.random() * AVATAR_IDS.length)]!,
    villageId: null,
    refreshHash,
    refreshExpiresAt,
    createdAt: now,
    updatedAt: now,
  };
  await deps.repo.createPlayer(player);
  deps.log.info('session created', { route: 'POST /sessions' });
  const access = signAccessToken(deps.secret, player.playerId, now, ACCESS_TOKEN_TTL_S);
  return {
    playerId: player.playerId,
    accessToken: access.token,
    accessExpiresAt: access.expiresAt,
    refreshToken,
    profile: await profileOf(deps, player),
  };
}

type Handler = (deps: ApiDeps, req: HttpRequest, params: Record<string, string>, playerId: string | null) => Promise<unknown>;

interface Route {
  method: string;
  pattern: RegExp;
  keys: string[];
  auth: boolean;
  handler: Handler;
  status?: number;
}

function route(method: string, path: string, auth: boolean, handler: Handler, status?: number): Route {
  const keys: string[] = [];
  const pattern = new RegExp(
    '^' +
      path.replace(/\{(\w+)\}/g, (_, k: string) => {
        keys.push(k);
        return '([a-z]_[a-z0-9]{8,32})';
      }) +
      '/?$',
  );
  return { method, pattern, keys, auth, handler, status };
}

const routes: Route[] = [
  route('GET', '/health', false, async (deps) => ({
    ok: true,
    stage: deps.stage,
    serverTime: deps.clock.now(),
    version: '1.0.0',
  })),
  route('POST', '/sessions', false, async (deps, req) => createSession(deps, req.body), 201),
  route('GET', '/me', true, async (deps, _req, _p, pid) => {
    const p = await deps.repo.getPlayer(pid!);
    if (!p) throw new GameError('UNAUTHORIZED', 'Unknown player');
    return profileOf(deps, p);
  }),
  route('PATCH', '/me', true, async (deps, req, _p, pid) => {
    const body = parseBody(UpdateProfileBody, req.body);
    const p = await deps.repo.getPlayer(pid!);
    if (!p) throw new GameError('UNAUTHORIZED', 'Unknown player');
    const name = body.name ?? p.name;
    const avatar = body.avatar ?? p.avatar;
    await deps.repo.updatePlayer(p.playerId, { name, avatar, updatedAt: deps.clock.now() });
    if (p.villageId) {
      await deps.repo.updateMemberProfile(p.villageId, p.playerId, name, avatar);
      await announceVillage(deps, p.villageId);
    }
    await refreshConnectionsForPlayer(deps, p.playerId);
    return profileOf(deps, { ...p, name, avatar });
  }),
  route('POST', '/ws-ticket', true, async (deps, _req, _p, pid): Promise<TicketResponse> => {
    const now = deps.clock.now();
    const ticket = randomToken(24);
    const expiresAt = now + WS_TICKET_TTL_S * 1000;
    await deps.repo.putTicket(ticketHash(ticket), pid!, expiresAt);
    return { ticket, expiresAt };
  }),
  route('POST', '/villages', true, async (deps, req, _p, pid) => {
    const body = parseBody(CreateVillageBody, req.body);
    return createVillage(deps, pid!, body);
  }, 201),
  route('POST', '/villages/join', true, async (deps, req, _p, pid) => {
    const body = parseBody(JoinVillageBody, req.body);
    const village = await joinVillageByCode(deps, pid!, body.code, body.switchVillage ?? false);
    return { village };
  }),
  route('POST', '/villages/leave', true, async (deps, _req, _p, pid) => {
    await leaveVillage(deps, pid!);
    return { ok: true };
  }),
  route('GET', '/villages', false, async (deps) => {
    const lb = await getLeaderboard(deps);
    return { villages: lb.entries };
  }),
  route('GET', '/villages/{villageId}', true, async (deps, _req, p, pid) => ({
    village: await getVillageForPlayer(deps, pid!, p.villageId!),
  })),
  route('GET', '/leaderboard', false, async (deps) => getLeaderboard(deps)),
  route('POST', '/matches', true, async (deps, req, _p, pid) => {
    const body = parseBody(CreateMatchBody, req.body);
    return { match: await createMatch(deps, pid!, body.mode) };
  }, 201),
  route('GET', '/matches', true, async (deps) => ({ matches: await listOpenMatches(deps) })),
  route('GET', '/matches/{matchId}', true, async (deps, _req, p) => ({ match: await getMatchForPlayer(deps, p.matchId!) })),
  route('POST', '/matches/{matchId}/join', true, async (deps, _req, p, pid) => ({ match: await joinMatch(deps, pid!, p.matchId!) })),
  route('POST', '/matches/{matchId}/ready', true, async (deps, req, p, pid) => {
    const body = parseBody(ReadyBody, req.body);
    return { match: await setReady(deps, pid!, p.matchId!, body.ready) };
  }),
  route('POST', '/matches/{matchId}/start', true, async (deps, _req, p, pid) => ({ match: await startMatch(deps, pid!, p.matchId!) })),
  route('POST', '/matches/{matchId}/leave', true, async (deps, _req, p, pid) => ({ match: await leaveMatch(deps, pid!, p.matchId!) })),
  route('POST', '/gifts', true, async (deps, req, _p, pid) => {
    const body = parseBody(SendGiftBody, req.body);
    return sendKioskGift(deps, pid!, body);
  }, 201),
];

export const HTTP_ROUTE_KEYS: string[] = [
  'GET /health',
  'POST /sessions',
  'GET /me',
  'PATCH /me',
  'POST /ws-ticket',
  'POST /villages',
  'POST /villages/join',
  'POST /villages/leave',
  'GET /villages',
  'GET /villages/{villageId}',
  'GET /leaderboard',
  'POST /matches',
  'GET /matches',
  'GET /matches/{matchId}',
  'POST /matches/{matchId}/join',
  'POST /matches/{matchId}/ready',
  'POST /matches/{matchId}/start',
  'POST /matches/{matchId}/leave',
  'POST /gifts',
];

export async function handleHttp(deps: ApiDeps, req: HttpRequest): Promise<HttpResponse> {
  const headers = lowerHeaders(req.headers);
  const method = req.method.toUpperCase();
  const path = req.path.replace(/^\/api(?=\/)/, '') || '/';
  try {
    const candidates = routes.filter((r) => r.pattern.test(path));
    if (candidates.length === 0) throw new GameError('NOT_FOUND', 'Route not found');
    const r = candidates.find((x) => x.method === method);
    if (!r) return { status: 405, body: { error: { code: 'METHOD_NOT_ALLOWED', message: 'Method not allowed' } } };
    const m = r.pattern.exec(path)!;
    const params: Record<string, string> = {};
    r.keys.forEach((k, i) => (params[k] = m[i + 1]!));
    const playerId = r.auth ? bearerPlayerId(deps.secret, headers['authorization'], deps.clock.now()) : null;
    const body = await r.handler(deps, { ...req, headers, path }, params, playerId);
    return { status: r.status ?? 200, body };
  } catch (err) {
    if (isGameError(err)) {
      if (err.status >= 500) deps.log.error('http error', { route: `${method} ${path}`, code: err.code });
      return { status: err.status, body: { error: { code: err.code, message: err.message } } };
    }
    deps.log.error('http failure', { route: `${method} ${path}`, err: String(err) });
    return { status: 500, body: { error: { code: 'INTERNAL', message: 'Something went wrong' } } };
  }
}
