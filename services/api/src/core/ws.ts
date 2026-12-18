/** Transport-agnostic WebSocket lifecycle ($connect / $disconnect / actions). */
import { handleAction, onConnect, onDisconnect, isGameError } from '@snowtogether/game';
import { ticketHash } from './auth';
import type { ApiDeps } from './deps';
import { originAllowed } from './deps';

export interface WsConnectInput {
  connectionId: string;
  query: Record<string, string | undefined>;
  headers: Record<string, string | undefined>;
}

/** Returns the HTTP status for the upgrade: 200 accepts, anything else rejects. */
export async function handleWsConnect(deps: ApiDeps, input: WsConnectInput): Promise<{ status: number; reason?: string }> {
  const origin = input.headers['origin'] ?? input.headers['Origin'];
  if (!originAllowed(deps, origin)) {
    deps.log.warn('ws origin rejected', { route: '$connect' });
    return { status: 403, reason: 'origin' };
  }
  const ticket = input.query['ticket'];
  if (!ticket || ticket.length > 128) return { status: 401, reason: 'ticket' };
  const playerId = await deps.repo.consumeTicket(ticketHash(ticket), deps.clock.now());
  if (!playerId) return { status: 401, reason: 'ticket' };
  try {
    await onConnect(deps, input.connectionId, playerId);
  } catch (err) {
    if (isGameError(err)) return { status: err.status, reason: err.code };
    deps.log.error('connect failed', { route: '$connect', err: String(err) });
    return { status: 500, reason: 'internal' };
  }
  deps.log.info('connected', { route: '$connect' });
  return { status: 200 };
}

export async function handleWsDisconnect(deps: ApiDeps, connectionId: string): Promise<void> {
  await onDisconnect(deps, connectionId);
}

export async function handleWsMessage(deps: ApiDeps, connectionId: string, body: string | null | undefined): Promise<void> {
  await handleAction(deps, connectionId, body);
}
