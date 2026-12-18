/**
 * Lambda glue: env → deps → transport-agnostic handlers, with every AWS client mocked.
 * Handlers are imported dynamically because they read the environment at module load.
 */
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { mockClient } from 'aws-sdk-client-mock';
import { ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb';
import { DeleteCommand, DynamoDBDocumentClient, GetCommand, PutCommand, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { ApiGatewayManagementApiClient, PostToConnectionCommand } from '@aws-sdk/client-apigatewaymanagementapi';
import { GetParameterCommand, SSMClient } from '@aws-sdk/client-ssm';
import { GetSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import type { APIGatewayProxyEventV2, Context } from 'aws-lambda';
import { resetConfigCaches } from '../src/aws/config';
import { keys } from '../src/aws/dynamoRepo';

Object.assign(process.env, {
  AWS_REGION: 'us-east-1',
  STAGE: 'test',
  WORLD_TABLE: 'World',
  PRESENCE_TABLE: 'Presence',
  MATCHES_TABLE: 'Matches',
  WS_MANAGEMENT_ENDPOINT: 'https://abc123.execute-api.us-east-1.amazonaws.com/prod',
  SESSION_SECRET_ARN: 'arn:aws:secretsmanager:us-east-1:111111111111:secret:session',
  GAME_CONFIG_PARAM: '/snowtogether/test/game-config',
  ALLOWED_ORIGINS: 'https://d111.cloudfront.net,http://localhost:5173',
  POWERTOOLS_LOG_LEVEL: 'SILENT',
  POWERTOOLS_METRICS_DISABLED: 'true',
});

const ddb = mockClient(DynamoDBDocumentClient);
const apigw = mockClient(ApiGatewayManagementApiClient);
const ssm = mockClient(SSMClient);
const secrets = mockClient(SecretsManagerClient);

const context = { functionName: 'fn', awsRequestId: 'req-1' } as unknown as Context;
let http: typeof import('../src/lambda/http');
let ws: typeof import('../src/lambda/ws');
let timer: typeof import('../src/lambda/timer');

beforeAll(async () => {
  http = await import('../src/lambda/http');
  ws = await import('../src/lambda/ws');
  timer = await import('../src/lambda/timer');
});

beforeEach(() => {
  ddb.reset();
  apigw.reset();
  ssm.reset();
  secrets.reset();
  resetConfigCaches();
  ssm.on(GetParameterCommand).resolves({ Parameter: { Value: '{}' } });
  secrets.on(GetSecretValueCommand).resolves({ SecretString: 's'.repeat(64) });
  apigw.on(PostToConnectionCommand).resolves({});
});

function httpEvent(method: string, path: string, body?: unknown): APIGatewayProxyEventV2 {
  return {
    version: '2.0',
    routeKey: `${method} ${path}`,
    rawPath: path,
    rawQueryString: '',
    headers: { 'content-type': 'application/json' },
    isBase64Encoded: false,
    body: body === undefined ? undefined : JSON.stringify(body),
    requestContext: {
      accountId: '111111111111',
      apiId: 'api',
      domainName: 'api.example',
      domainPrefix: 'api',
      http: { method, path, protocol: 'HTTP/1.1', sourceIp: '1.1.1.1', userAgent: 'vitest' },
      requestId: 'r',
      routeKey: `${method} ${path}`,
      stage: '$default',
      time: '',
      timeEpoch: 0,
    },
  } as APIGatewayProxyEventV2;
}

function wsEvent(routeKey: string, extra: Record<string, unknown> = {}) {
  return {
    requestContext: { routeKey, connectionId: 'conn-1', eventType: 'MESSAGE' },
    isBase64Encoded: false,
    ...extra,
  } as unknown as Parameters<typeof ws.handler>[0];
}

describe('http handler', () => {
  it('GET /health → 200 JSON with the stage', async () => {
    const res = await http.handler(httpEvent('GET', '/health'), context);
    expect(res.statusCode).toBe(200);
    expect(res.headers?.['content-type']).toMatch(/application\/json/);
    expect(JSON.parse(res.body!)).toMatchObject({ ok: true, stage: 'test' });
  });

  it('unauthenticated route without a token → 401 from the core router', async () => {
    const res = await http.handler(httpEvent('GET', '/me'), context);
    expect(res.statusCode).toBe(401);
  });

  it('dependency failures (e.g. Secrets Manager) → 503 JSON, not a crash', async () => {
    secrets.reset();
    secrets.on(GetSecretValueCommand).rejects(new Error('AccessDenied'));
    const res = await http.handler(httpEvent('GET', '/health'), context);
    expect(res.statusCode).toBe(503);
    expect(JSON.parse(res.body!).error.code).toBe('UNAVAILABLE');
  });
});

describe('ws handler', () => {
  it('$connect from a foreign origin → 403 without touching DynamoDB', async () => {
    const res = await ws.handler(
      wsEvent('$connect', { headers: { Origin: 'https://evil.example' }, queryStringParameters: { ticket: 't' } }),
      context,
    );
    expect(res.statusCode).toBe(403);
    expect(ddb.calls()).toHaveLength(0);
  });

  it('$connect with an allowed origin and a valid ticket → 200 and a presence record', async () => {
    const now = Date.now();
    ddb.on(DeleteCommand).resolves({ Attributes: { playerId: 'p_player0001', expiresAt: now + 60_000 } });
    ddb.on(GetCommand, { Key: keys.player('p_player0001') }).resolves({
      Item: {
        ...keys.player('p_player0001'),
        playerId: 'p_player0001',
        name: 'Ana',
        avatar: 'cocoa',
        refreshHash: 'h',
        refreshExpiresAt: now + 1e9,
        createdAt: now,
        updatedAt: now,
      },
    });
    ddb.on(QueryCommand).resolves({ Items: [] });
    ddb.on(PutCommand).resolves({});
    const res = await ws.handler(
      wsEvent('$connect', { headers: { Origin: 'https://d111.cloudfront.net' }, queryStringParameters: { ticket: 'abc' } }),
      context,
    );
    expect(res.statusCode).toBe(200);
    const put = ddb.commandCalls(PutCommand)[0]!.args[0].input;
    expect(put.TableName).toBe('Presence');
    expect(put.Item).toMatchObject({ connectionId: 'conn-1', playerId: 'p_player0001' });
    expect(put.Item!.roomId).toBeUndefined();
  });

  it('$connect with an unknown ticket → 401', async () => {
    ddb.on(DeleteCommand).resolves({});
    const res = await ws.handler(
      wsEvent('$connect', { headers: { origin: 'http://localhost:5173' }, queryStringParameters: { ticket: 'nope' } }),
      context,
    );
    expect(res.statusCode).toBe(401);
  });

  it('ping → heartbeat + PONG via the management API, always 200', async () => {
    ddb.on(UpdateCommand).resolves({});
    const res = await ws.handler(wsEvent('ping', { body: JSON.stringify({ action: 'ping', t: 123 }) }), context);
    expect(res.statusCode).toBe(200);
    expect(ddb.commandCalls(UpdateCommand)[0]!.args[0].input.Key).toEqual({ connectionId: 'conn-1' });
    const post = apigw.commandCalls(PostToConnectionCommand)[0]!.args[0].input;
    expect(post.ConnectionId).toBe('conn-1');
    expect(JSON.parse(String(post.Data))).toMatchObject({ type: 'PONG', payload: { t: 123 } });
  });

  it('a failing message still returns 200', async () => {
    ddb.on(UpdateCommand).rejects(new Error('ddb down'));
    apigw.on(PostToConnectionCommand).rejects(new Error('apigw down'));
    const res = await ws.handler(wsEvent('ping', { body: JSON.stringify({ action: 'ping', t: 1 }) }), context);
    expect(res.statusCode).toBe(200);
  });
});

describe('timer handler', () => {
  it('ignores malformed input instead of making the orchestrator retry it', async () => {
    await expect(timer.handler({ kind: 'explode', matchId: 'x' }, context)).resolves.toMatchObject({ outcome: 'invalid' });
    expect(ddb.calls()).toHaveLength(0);
  });

  it("finalize on an already finished match → 'already'", async () => {
    ddb.on(UpdateCommand).rejects(new ConditionalCheckFailedException({ message: 'x', $metadata: {} }));
    ddb.on(GetCommand).resolves({ Item: { matchId: 'm_match00001', state: 'FINISHED' } });
    await expect(timer.handler({ kind: 'finalize', matchId: 'm_match00001' }, context)).resolves.toEqual({
      kind: 'finalize',
      matchId: 'm_match00001',
      outcome: 'already',
    });
  });

  it('rethrows TOO_EARLY so Step Functions retries', async () => {
    ddb.on(UpdateCommand).rejects(new ConditionalCheckFailedException({ message: 'x', $metadata: {} }));
    ddb.on(GetCommand).resolves({ Item: { matchId: 'm_match00001', state: 'ACTIVE', endsAt: Date.now() + 60_000 } });
    await expect(timer.handler({ kind: 'finalize', matchId: 'm_match00001' }, context)).rejects.toMatchObject({ code: 'TOO_EARLY' });
  });
});
