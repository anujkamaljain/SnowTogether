/**
 * Runtime configuration for the Lambdas:
 *   - session signing key: Secrets Manager (SESSION_SECRET_ARN), fetched once per container
 *   - game rules: SSM Parameter Store JSON (GAME_CONFIG_PARAM) → mergeGameConfig, cached 60 s,
 *     last good value (or the defaults) when SSM is unavailable
 *   - allowed browser origins: ALLOWED_ORIGINS (comma-separated, exact origins)
 */
import { GetSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { GetParameterCommand, SSMClient } from '@aws-sdk/client-ssm';
import { mergeGameConfig } from '@snowtogether/shared';
import type { GameConfig } from '@snowtogether/shared';
import type { Logger } from '@snowtogether/game';
import { ENV } from './schema';

export const GAME_CONFIG_TTL_MS = 60_000;
const MIN_SECRET_LENGTH = 32;

// ── session secret ──────────────────────────────────────────────────────────

let secretPromise: Promise<string> | null = null;

/** Cached per container. A failed fetch is not cached, so the next invocation retries. */
export function loadSessionSecret(client: SecretsManagerClient, secretArn = process.env[ENV.SESSION_SECRET_ARN]): Promise<string> {
  secretPromise ??= fetchSecret(client, secretArn).catch((err: unknown) => {
    secretPromise = null;
    throw err;
  });
  return secretPromise;
}

async function fetchSecret(client: SecretsManagerClient, secretArn: string | undefined): Promise<string> {
  if (!secretArn) throw new Error(`${ENV.SESSION_SECRET_ARN} is not set`);
  const res = await client.send(new GetSecretValueCommand({ SecretId: secretArn }));
  const secret = res.SecretString?.trim();
  if (!secret || secret.length < MIN_SECRET_LENGTH) throw new Error('Session secret is missing or too short');
  return secret;
}

// ── game config ─────────────────────────────────────────────────────────────

let configCache: { value: GameConfig; expiresAt: number } | null = null;
let configInflight: Promise<GameConfig> | null = null;

export function parseGameConfig(raw: string | undefined | null): GameConfig {
  if (!raw) return mergeGameConfig(null);
  const parsed: unknown = JSON.parse(raw);
  return mergeGameConfig(parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Partial<GameConfig>) : null);
}

export async function loadGameConfig(
  client: SSMClient,
  opts: { name?: string; log?: Logger; now?: number } = {},
): Promise<GameConfig> {
  const name = opts.name ?? process.env[ENV.GAME_CONFIG_PARAM];
  const now = opts.now ?? Date.now();
  if (configCache && configCache.expiresAt > now) return configCache.value;
  if (!name) {
    configCache = { value: mergeGameConfig(null), expiresAt: now + GAME_CONFIG_TTL_MS };
    return configCache.value;
  }
  configInflight ??= (async () => {
    try {
      const res = await client.send(new GetParameterCommand({ Name: name }));
      return parseGameConfig(res.Parameter?.Value);
    } catch (err) {
      opts.log?.warn('game config unavailable, using last good/defaults', { param: name, err: String(err) });
      return configCache?.value ?? mergeGameConfig(null);
    } finally {
      configInflight = null;
    }
  })();
  const value = await configInflight;
  configCache = { value, expiresAt: now + GAME_CONFIG_TTL_MS };
  return value;
}

// ── stage / origins ─────────────────────────────────────────────────────────

export function stageFromEnv(env: NodeJS.ProcessEnv = process.env): string {
  return env[ENV.STAGE] || 'prod';
}

/** '*' disables the WebSocket origin check (never set by the stack). Unset → no browser origin is allowed. */
export function parseAllowedOrigins(raw = process.env[ENV.ALLOWED_ORIGINS]): string[] | '*' {
  if (!raw) return [];
  if (raw.trim() === '*') return '*';
  return raw
    .split(',')
    .map((s) => s.trim().replace(/\/+$/, ''))
    .filter(Boolean);
}

/** Test hook. */
export function resetConfigCaches(): void {
  secretPromise = null;
  configCache = null;
  configInflight = null;
}
