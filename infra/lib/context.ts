/**
 * Deploy-time settings, read from CDK context. The first source that has a key wins:
 * `-c key=value` on the command line, then infra/cdk.json, then infra/cdk.context.json (gitignored,
 * the place for personal settings such as alertEmail).
 *
 *   stage                 Stack suffix and resource-name prefix (default "prod") -> stack SnowTogether-<stage>
 *   alertEmail            Email for alarm notifications and the AWS Budgets alerts (budget is only created with it)
 *   budgetUsd             Monthly cost budget in USD (default 20)
 *   enableRum             CloudWatch RUM + Cognito guest identity pool (default true; -c enableRum=false disables)
 *   cdn                   CloudFront + S3 website (default true). -c cdn=false leaves it out: brand-new AWS
 *                         accounts can't create CloudFront distributions until AWS Support verifies them.
 *                         Host the site on Amplify instead and list its origin in extraOrigins.
 *   extraOrigins          Extra browser origins allowed by CORS / the WebSocket origin check, comma separated
 *                         (e.g. an Amplify Hosting domain: https://main.d1234abcd.amplifyapp.com).
 *                         Their host names are also added to the RUM app monitor's domains.
 *   retainData            Keep the DynamoDB tables when the stack is destroyed (default false)
 *   skipWeb               Do not upload apps/web/dist (backend-only deploys, CI synth without a web build)
 *   webDist               Alternative path of the built web app (default <repo>/apps/web/dist)
 *   reservedConcurrency   Optional per-function reserved concurrency for the ws and http functions.
 *                         Unset by default: new accounts often have a 10-concurrent-executions quota.
 */
import { existsSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { App } from 'aws-cdk-lib';

export interface AppSettings {
  stage: string;
  alertEmail?: string;
  budgetUsd: number;
  enableRum: boolean;
  cdn: boolean;
  extraOrigins: string[];
  retainData: boolean;
  skipWeb: boolean;
  reservedConcurrency?: number;
}

export interface RepoPaths {
  /** Monorepo root: package-lock.json lives here and esbuild runs from here. */
  root: string;
  /** Directory of the Lambda entry points (services/api/src/lambda). */
  lambdaDir: string;
  /** Vite build output of apps/web. */
  webDist: string;
}

/** The local Vite dev / preview servers are always allowed to talk to a deployed backend. */
export const LOCAL_ORIGINS = ['http://localhost:5173', 'http://localhost:4173'];

function value(app: App, key: string): unknown {
  const v: unknown = app.node.tryGetContext(key);
  if (v === undefined || v === null) return undefined;
  if (typeof v === 'string' && v.trim() === '') return undefined;
  return v;
}

function flag(app: App, key: string, fallback: boolean): boolean {
  const v = value(app, key);
  if (v === undefined) return fallback;
  if (typeof v === 'boolean') return v;
  const s = String(v).trim().toLowerCase();
  if (['true', '1', 'yes', 'on'].includes(s)) return true;
  if (['false', '0', 'no', 'off'].includes(s)) return false;
  throw new Error(`Context "${key}" must be true or false (got "${String(v)}").`);
}

function list(app: App, key: string): string[] {
  const v = value(app, key);
  if (v === undefined) return [];
  const items = Array.isArray(v) ? v.map(String) : String(v).split(',');
  return items.map((s) => s.trim()).filter(Boolean);
}

/** Normalises one browser origin ("https://host[:port]", no path) or throws a readable error. */
export function parseOrigin(raw: string): string {
  const trimmed = raw.replace(/\/+$/, '');
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error(`extraOrigins: "${raw}" is not a URL. Use full origins such as https://example.com`);
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error(`extraOrigins: "${raw}" must start with https:// or http://`);
  }
  if (url.origin !== trimmed) {
    throw new Error(`extraOrigins: "${raw}" must be a bare origin (scheme://host[:port]) without a path, query or credentials.`);
  }
  return url.origin;
}

export function readSettings(app: App): AppSettings {
  const stage = String(value(app, 'stage') ?? 'prod').trim();
  if (!/^[a-z][a-z0-9-]{0,19}$/.test(stage)) {
    throw new Error(`Context "stage" must be 1-20 lowercase letters, digits or hyphens, starting with a letter (got "${stage}").`);
  }

  const emailRaw = value(app, 'alertEmail');
  const alertEmail = emailRaw === undefined ? undefined : String(emailRaw).trim();
  if (alertEmail !== undefined && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(alertEmail)) {
    throw new Error(`Context "alertEmail" is not a valid email address (got "${alertEmail}").`);
  }

  const budgetRaw = value(app, 'budgetUsd');
  const budgetUsd = budgetRaw === undefined ? 20 : Number(budgetRaw);
  if (!Number.isFinite(budgetUsd) || budgetUsd <= 0 || budgetUsd > 100_000) {
    throw new Error(`Context "budgetUsd" must be a positive number of US dollars (got "${String(budgetRaw)}").`);
  }

  const rcRaw = value(app, 'reservedConcurrency');
  const reservedConcurrency = rcRaw === undefined ? undefined : Number(rcRaw);
  if (reservedConcurrency !== undefined && (!Number.isInteger(reservedConcurrency) || reservedConcurrency < 1)) {
    throw new Error(`Context "reservedConcurrency" must be a positive integer (got "${String(rcRaw)}").`);
  }

  return {
    stage,
    alertEmail,
    budgetUsd,
    enableRum: flag(app, 'enableRum', true),
    cdn: flag(app, 'cdn', true),
    extraOrigins: [...new Set(list(app, 'extraOrigins').map(parseOrigin))],
    retainData: flag(app, 'retainData', false),
    skipWeb: flag(app, 'skipWeb', false),
    reservedConcurrency,
  };
}

export function repoPaths(app: App): RepoPaths {
  const infraDir = fileURLToPath(new URL('..', import.meta.url));
  const root = resolve(infraDir, '..');
  const custom = value(app, 'webDist');
  const webDist = custom === undefined ? join(root, 'apps', 'web', 'dist') : String(custom);
  return {
    root,
    lambdaDir: join(root, 'services', 'api', 'src', 'lambda'),
    webDist: isAbsolute(webDist) ? webDist : resolve(process.cwd(), webDist),
  };
}

/** Fails synth early (with instructions) when the website has not been built. */
export function assertWebBuild(settings: AppSettings, paths: RepoPaths): void {
  if (settings.skipWeb || !settings.cdn) return;
  if (existsSync(join(paths.webDist, 'index.html'))) return;
  throw new Error(
    [
      `The web app has not been built: ${join(paths.webDist, 'index.html')} does not exist.`,
      'Build it first with `npm run build` at the repository root (`npm run deploy` does this for you),',
      'or pass `-c skipWeb=true` to synthesize/deploy the backend without uploading the website.',
    ].join('\n'),
  );
}
