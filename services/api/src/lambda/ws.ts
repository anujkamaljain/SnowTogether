/**
 * API Gateway WebSocket API → transport-agnostic handlers.
 *   $connect     → handleWsConnect (ticket + origin check); its status accepts/rejects the upgrade
 *   $disconnect  → handleWsDisconnect
 *   anything else ($default + one route per client action) → handleWsMessage, always 200
 */
import type { APIGatewayProxyStructuredResultV2, APIGatewayProxyWebsocketEventV2, Context } from 'aws-lambda';
import { handleWsConnect, handleWsDisconnect, handleWsMessage } from '../core/ws';
import { buildApiDeps } from '../aws/deps';
import { createObservability, instrument } from '../aws/observability';

const obs = createObservability('ws');

/** $connect events also carry the upgrade request's headers and query string. */
export type WsEvent = APIGatewayProxyWebsocketEventV2 & {
  headers?: Record<string, string | undefined>;
  queryStringParameters?: Record<string, string | undefined> | null;
};

const ok: APIGatewayProxyStructuredResultV2 = { statusCode: 200 };

/** Original casing plus lower-cased keys (browsers send `Origin`, some proxies `origin`). */
function headerMap(h: Record<string, string | undefined> | undefined): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = { ...(h ?? {}) };
  for (const [k, v] of Object.entries(h ?? {})) out[k.toLowerCase()] ??= v;
  return out;
}

export const handler = async (event: WsEvent, context: Context): Promise<APIGatewayProxyStructuredResultV2> => {
  const { routeKey, connectionId } = event.requestContext;
  return instrument(obs, context, { routeKey, connectionId }, async () => {
    if (routeKey === '$connect') {
      try {
        const deps = await buildApiDeps(obs);
        const res = await handleWsConnect(deps, {
          connectionId,
          query: event.queryStringParameters ?? {},
          headers: headerMap(event.headers),
        });
        return { statusCode: res.status };
      } catch (err) {
        obs.log.error('connect failed', { err: String(err) });
        return { statusCode: 500 };
      }
    }

    try {
      const deps = await buildApiDeps(obs);
      if (routeKey === '$disconnect') {
        await handleWsDisconnect(deps, connectionId);
      } else {
        const body =
          event.body === undefined || event.body === null
            ? null
            : event.isBase64Encoded
              ? Buffer.from(event.body, 'base64').toString('utf8')
              : event.body;
        await handleWsMessage(deps, connectionId, body);
      }
    } catch (err) {
      // Errors were already reported to the client where possible; never fail the frame.
      obs.log.error('ws handler failed', { err: String(err) });
    }
    return ok;
  });
};
