/**
 * Builds GameDeps / ApiDeps for the Lambdas — the AWS twin of services/api/src/local/server.ts:
 *   repo     → DynamoRepo (World / Presence / Matches tables)
 *   gateway  → API Gateway Management API (PostToConnection / DeleteConnection)
 *   timers   → Step Functions + EventBridge Scheduler (loaded lazily: only startMatch uses them)
 *   config   → SSM Parameter Store (60 s cache), secret → Secrets Manager (per container)
 * SDK clients and adapters live at module scope so warm invocations reuse them
 * (and their keep-alive connections).
 */
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { SSMClient } from '@aws-sdk/client-ssm';
import { systemClock } from '@snowtogether/game';
import type { GameDeps, Gateway, Logger, MatchTimers } from '@snowtogether/game';
import type { ApiDeps } from '../core/deps';
import { loadGameConfig, loadSessionSecret, parseAllowedOrigins, stageFromEnv } from './config';
import { DynamoRepo } from './dynamoRepo';
import type { DynamoTables } from './dynamoRepo';
import { createGateway } from './gateway';
import type { Observability } from './observability';
import { ENV } from './schema';

function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Missing environment variable ${name}`);
  return v;
}

export function tablesFromEnv(): DynamoTables {
  return {
    world: required(ENV.WORLD_TABLE),
    presence: required(ENV.PRESENCE_TABLE),
    matches: required(ENV.MATCHES_TABLE),
  };
}

let doc: DynamoDBDocumentClient | undefined;
let ssm: SSMClient | undefined;
let secrets: SecretsManagerClient | undefined;
let repo: DynamoRepo | undefined;
let gateway: Gateway | undefined;
let timersImpl: Promise<MatchTimers> | undefined;

export function documentClient(): DynamoDBDocumentClient {
  doc ??= DynamoDBDocumentClient.from(new DynamoDBClient({}), {
    marshallOptions: { removeUndefinedValues: true, convertClassInstanceToMap: false },
  });
  return doc;
}

/** Defers loading the Step Functions / Scheduler SDK clients until a match actually starts. */
function lazyTimers(log: Logger): MatchTimers {
  return {
    async schedule(m) {
      timersImpl ??= import('./timers').then(({ createMatchTimers }) => createMatchTimers(log));
      return (await timersImpl).schedule(m);
    },
  };
}

/** Ports shared by every function (no session secret: timer/festival never sign tokens). */
export async function buildGameDeps(obs: Observability): Promise<GameDeps> {
  ssm ??= new SSMClient({});
  repo ??= new DynamoRepo(documentClient(), tablesFromEnv());
  gateway ??= createGateway();
  const config = await loadGameConfig(ssm, { log: obs.log });
  return {
    repo,
    gateway,
    clock: systemClock,
    timers: lazyTimers(obs.log),
    log: obs.log,
    metrics: obs.metrics,
    config,
  };
}

/** HTTP + WebSocket handlers: game ports + session secret, stage and allowed origins. */
export async function buildApiDeps(obs: Observability): Promise<ApiDeps> {
  secrets ??= new SecretsManagerClient({});
  const [base, secret] = await Promise.all([buildGameDeps(obs), loadSessionSecret(secrets)]);
  return { ...base, secret, stage: stageFromEnv(), allowedOrigins: parseAllowedOrigins() };
}
