/** WebSocket action dispatcher (transport agnostic). */
import { ClientActionSchema, MAX_ACTION_BYTES, makeEvent } from '@snowtogether/shared';
import { sendTo } from './broadcast';
import { GameError, isGameError } from './errors';
import { claimGift, requestFinalize } from './match';
import { handleMove } from './movement';
import type { GameDeps } from './ports';
import { emote, joinRoom, leaveRoom, ping } from './rooms';
import { decorate, resetSlots } from './village';

export async function handleAction(deps: GameDeps, connectionId: string, rawBody: string | null | undefined): Promise<void> {
  const now = deps.clock.now();
  if (!rawBody || rawBody.length > MAX_ACTION_BYTES) {
    await sendTo(deps, connectionId, makeEvent('ERROR', { code: 'BAD_REQUEST', message: 'Payload missing or too large' }, now));
    return;
  }
  let json: unknown;
  try {
    json = JSON.parse(rawBody);
  } catch {
    await sendTo(deps, connectionId, makeEvent('ERROR', { code: 'BAD_REQUEST', message: 'Invalid JSON' }, now));
    return;
  }
  const parsed = ClientActionSchema.safeParse(json);
  if (!parsed.success) {
    const requestId = typeof (json as { requestId?: unknown })?.requestId === 'string' ? (json as { requestId: string }).requestId : undefined;
    await sendTo(
      deps,
      connectionId,
      makeEvent('ERROR', { code: 'BAD_REQUEST', message: parsed.error.issues[0]?.message ?? 'Invalid action' }, now, { requestId }),
    );
    return;
  }
  const a = parsed.data;
  try {
    switch (a.action) {
      case 'joinRoom':
        return await joinRoom(deps, connectionId, a);
      case 'leaveRoom':
        return await leaveRoom(deps, connectionId);
      case 'ping':
        return await ping(deps, connectionId, a.t);
      case 'move':
        return await handleMove(deps, connectionId, a);
      case 'decorate':
        return await decorate(deps, connectionId, a);
      case 'resetSlot':
        return await resetSlots(deps, connectionId, a);
      case 'claimGift':
        return await claimGift(deps, connectionId, a);
      case 'emote':
        return await emote(deps, connectionId, a.emote);
      case 'finalize':
        return await requestFinalize(deps, connectionId, a.matchId);
    }
  } catch (err) {
    const requestId = 'requestId' in a ? a.requestId : undefined;
    if (isGameError(err)) {
      await sendTo(deps, connectionId, makeEvent('ERROR', { code: err.code, message: err.message }, deps.clock.now(), { requestId }));
      return;
    }
    deps.log.error('action failed', { route: a.action, err: String(err) });
    await sendTo(
      deps,
      connectionId,
      makeEvent('ERROR', { code: 'INTERNAL', message: 'Something went wrong' }, deps.clock.now(), { requestId }),
    );
  }
}

export { GameError };
