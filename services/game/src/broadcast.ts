import { makeEvent } from '@snowtogether/shared';
import type { ServerEvent } from '@snowtogether/shared';
import type { GameDeps } from './ports';

/**
 * Send one event. A gone connection (HTTP 410 from API Gateway) is removed from
 * presence and its room is told the player left.
 */
export async function sendTo(deps: GameDeps, connectionId: string, event: ServerEvent): Promise<boolean> {
  let ok = true;
  try {
    ok = await deps.gateway.send(connectionId, event);
  } catch (err) {
    deps.log.warn('send failed', { connectionId, type: event.type, err: String(err) });
    return false;
  }
  if (!ok) {
    deps.metrics.count('StaleConnection');
    const rec = await deps.repo.deleteConnection(connectionId).catch(() => null);
    if (rec?.roomId) {
      const left = makeEvent('PLAYER_LEFT', { playerId: rec.playerId }, deps.clock.now(), { roomId: rec.roomId });
      // fire-and-forget; bounded by the number of stale sockets
      void broadcastToRoom(deps, rec.roomId, left).catch(() => undefined);
    }
  }
  return ok;
}

/** Room-scoped fan-out: only connections currently in `roomId` receive the event. */
export async function broadcastToRoom(
  deps: GameDeps,
  roomId: string,
  event: ServerEvent,
  opts?: { except?: string },
): Promise<number> {
  const ids = await deps.repo.listRoomConnectionIds(roomId);
  const targets = opts?.except ? ids.filter((id) => id !== opts.except) : ids;
  await Promise.all(targets.map((id) => sendTo(deps, id, event)));
  return targets.length;
}
