/** API Gateway HTTP API (payload v2) → transport-agnostic handleHttp. */
import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2, Context } from 'aws-lambda';
import { handleHttp } from '../core/http';
import type { ApiDeps } from '../core/deps';
import { buildApiDeps } from '../aws/deps';
import { createObservability, instrument } from '../aws/observability';

const obs = createObservability('http');

const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };

/** rawPath carries a `/{stage}` prefix on named stages; the $default stage has none. */
function routePath(event: APIGatewayProxyEventV2): string {
  const stage = event.requestContext.stage;
  const raw = event.rawPath || '/';
  if (stage && stage !== '$default' && (raw === `/${stage}` || raw.startsWith(`/${stage}/`))) return raw.slice(stage.length + 1) || '/';
  return raw;
}

export const handler = async (event: APIGatewayProxyEventV2, context: Context): Promise<APIGatewayProxyStructuredResultV2> =>
  instrument(obs, context, { route: event.routeKey }, async () => {
    let deps: ApiDeps;
    try {
      deps = await buildApiDeps(obs);
    } catch (err) {
      obs.log.error('dependency init failed', { err: String(err) });
      return {
        statusCode: 503,
        headers: JSON_HEADERS,
        body: JSON.stringify({ error: { code: 'UNAVAILABLE', message: 'Service is starting up — please retry' } }),
      };
    }
    const body =
      event.body === undefined || event.body === null
        ? null
        : event.isBase64Encoded
          ? Buffer.from(event.body, 'base64').toString('utf8')
          : event.body;
    const res = await handleHttp(deps, {
      method: event.requestContext.http.method,
      path: routePath(event),
      headers: event.headers ?? {},
      query: event.queryStringParameters ?? {},
      body,
    });
    return {
      statusCode: res.status,
      headers: { ...JSON_HEADERS, ...res.headers },
      body: JSON.stringify(res.body),
    };
  });
