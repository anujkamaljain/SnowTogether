/** API Gateway Management API adapter for the game's Gateway port (WebSocket push). */
import {
  ApiGatewayManagementApiClient,
  DeleteConnectionCommand,
  PostToConnectionCommand,
} from '@aws-sdk/client-apigatewaymanagementapi';
import type { Gateway } from '@snowtogether/game';
import type { ServerEvent } from '@snowtogether/shared';
import { ENV } from './schema';

/** 410 Gone: the client disconnected (or the connection id never existed on this stage). */
export function isGone(err: unknown): boolean {
  const e = err as { name?: string; $metadata?: { httpStatusCode?: number } } | null;
  return e?.name === 'GoneException' || e?.$metadata?.httpStatusCode === 410;
}

export class ApiGatewayGateway implements Gateway {
  constructor(private readonly client: ApiGatewayManagementApiClient) {}

  async send(connectionId: string, event: ServerEvent): Promise<boolean> {
    try {
      await this.client.send(new PostToConnectionCommand({ ConnectionId: connectionId, Data: JSON.stringify(event) }));
      return true;
    } catch (err) {
      if (isGone(err)) return false;
      throw err;
    }
  }

  async close(connectionId: string): Promise<void> {
    try {
      await this.client.send(new DeleteConnectionCommand({ ConnectionId: connectionId }));
    } catch (err) {
      if (!isGone(err)) throw err;
    }
  }
}

/** Endpoint: https://{apiId}.execute-api.{region}.amazonaws.com/{stage} (env WS_MANAGEMENT_ENDPOINT). */
export function createGateway(endpoint = process.env[ENV.WS_MANAGEMENT_ENDPOINT]): ApiGatewayGateway {
  if (!endpoint) throw new Error(`${ENV.WS_MANAGEMENT_ENDPOINT} is not set`);
  return new ApiGatewayGateway(new ApiGatewayManagementApiClient({ endpoint }));
}
