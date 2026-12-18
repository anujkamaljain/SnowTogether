/**
 * Local development server — the same HTTP + WebSocket handlers that run on
 * AWS Lambda, wired to in-memory adapters:
 *   API Gateway HTTP API      → node:http
 *   API Gateway WebSocket API → ws (upgrade runs the $connect handler first)
 *   DynamoDB                  → MemoryRepo (persisted to .local-data/db.json)
 *   Step Functions/Scheduler  → setTimeout
 *   EventBridge recurring     → setInterval
 * Usage: npm run dev:api   (or `npm start` to also serve apps/web/dist)
 */
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { extname, join, normalize, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { parseEnv } from 'node:util';
import { WebSocketServer, WebSocket } from 'ws';
import { mergeGameConfig } from '@snowtogether/shared';
import type { GameConfig, ServerEvent } from '@snowtogether/shared';
import {
  MemoryRepo,
  closeFestivalRound,
  newId,
  noopMetrics,
  onMatchTimer,
  systemClock,
} from '@snowtogether/game';
import type { Gateway, Logger, MatchTimers, Metrics, MetricName } from '@snowtogether/game';
import { handleHttp } from '../core/http';
import { handleWsConnect, handleWsDisconnect, handleWsMessage } from '../core/ws';
import type { ApiDeps } from '../core/deps';

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(here, '../../../..');

// Optional repo-root .env (see .env.example). Real environment variables win.
const ENV_FILE = resolve(ROOT, '.env');
if (existsSync(ENV_FILE)) {
  for (const [k, v] of Object.entries(parseEnv(readFileSync(ENV_FILE, 'utf8')))) {
    if (process.env[k] === undefined && v !== undefined) process.env[k] = v;
  }
}

const DATA_DIR = resolve(process.env.SNOW_DATA_DIR ?? resolve(ROOT, '.local-data'));
const SERVE_WEB = process.argv.includes('--serve-web');
// In dev the API sits behind the Vite proxy, so a generic PORT (which many
// launchers and IDEs set for the *web* server) must not move it. Only the
// single-server mode (npm start) honours PORT, the way a typical host would.
const PORT = Number(process.env.SNOW_API_PORT ?? (SERVE_WEB ? process.env.PORT : undefined) ?? 8787);
const WEB_DIST = resolve(ROOT, 'apps/web/dist');
const LATENCY_MS = Number(process.env.SNOW_LATENCY_MS ?? 0);
const VERBOSE = process.env.SNOW_VERBOSE === '1';

mkdirSync(DATA_DIR, { recursive: true });

function loadSecret(): string {
  if (process.env.SESSION_SECRET) return process.env.SESSION_SECRET;
  const f = join(DATA_DIR, 'secret.txt');
  if (existsSync(f)) return readFileSync(f, 'utf8').trim();
  const s = randomBytes(48).toString('base64url');
  writeFileSync(f, s);
  return s;
}

function loadConfig(): GameConfig {
  try {
    return mergeGameConfig(process.env.SNOW_GAME_CONFIG ? JSON.parse(process.env.SNOW_GAME_CONFIG) : null);
  } catch {
    return mergeGameConfig(null);
  }
}

const log: Logger = {
  debug: (m, d) => VERBOSE && console.log(`· ${m}`, d ?? ''),
  info: (m, d) => {
    if (!VERBOSE && (m === 'room joined' || m === 'connected')) return;
    console.log(`• ${m}`, d ? JSON.stringify(d) : '');
  },
  warn: (m, d) => console.warn(`! ${m}`, d ? JSON.stringify(d) : ''),
  error: (m, d) => console.error(`✖ ${m}`, d ? JSON.stringify(d) : ''),
};

const counters = new Map<MetricName, number>();
const metrics: Metrics = VERBOSE
  ? { count: (n, v = 1) => counters.set(n, (counters.get(n) ?? 0) + v) }
  : { count: (n, v = 1) => counters.set(n, (counters.get(n) ?? 0) + v) };
void noopMetrics;

const sockets = new Map<string, WebSocket>();
const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

const gateway: Gateway = {
  async send(connectionId: string, event: ServerEvent) {
    const ws = sockets.get(connectionId);
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    if (LATENCY_MS) await delay(LATENCY_MS / 2 + Math.random() * (LATENCY_MS / 2));
    ws.send(JSON.stringify(event));
    return true;
  },
  async close(connectionId: string) {
    const ws = sockets.get(connectionId);
    sockets.delete(connectionId);
    ws?.close(4001, 'kicked');
  },
};

const repo = new MemoryRepo(join(DATA_DIR, 'db.json'));

// deps is referenced by the timers below, so declare first.
// eslint-disable-next-line prefer-const
let deps: ApiDeps;

const timers: MatchTimers = {
  async schedule({ matchId, startsAt, endsAt }) {
    const now = Date.now();
    setTimeout(() => void onMatchTimer(deps, { kind: 'start', matchId }).catch((e) => log.error('start tick', { err: String(e) })), Math.max(0, startsAt - now));
    const fire = (attempt: number) =>
      onMatchTimer(deps, { kind: 'finalize', matchId }).catch((e) => {
        if (attempt < 5) setTimeout(() => void fire(attempt + 1), 250 * (attempt + 1));
        else log.error('finalize tick failed', { matchId, err: String(e) });
      });
    setTimeout(() => void fire(0), Math.max(0, endsAt - now) + 30);
    // Recovery path (EventBridge Scheduler in AWS).
    setTimeout(() => void onMatchTimer(deps, { kind: 'finalize', matchId }).catch(() => undefined), Math.max(0, endsAt - now) + 15_000);
  },
};

deps = {
  repo,
  gateway,
  clock: systemClock,
  timers,
  log,
  metrics,
  config: loadConfig(),
  secret: loadSecret(),
  stage: 'local',
  allowedOrigins: '*',
};

// Festival round closer (EventBridge Scheduler rate(5 minutes) in AWS).
setInterval(() => void closeFestivalRound(deps).catch((e) => log.error('festival tick', { err: String(e) })), 60_000);

// ── HTTP ────────────────────────────────────────────────────────────────────

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.webmanifest': 'application/manifest+json',
  '.ico': 'image/x-icon',
};

function readBody(req: IncomingMessage, limit = 16 * 1024): Promise<string> {
  return new Promise((resolveBody, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > limit) {
        reject(new Error('too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolveBody(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function cors(res: ServerResponse, origin: string | undefined) {
  res.setHeader('Access-Control-Allow-Origin', origin ?? '*');
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Headers', 'content-type, authorization');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, OPTIONS');
  res.setHeader('Access-Control-Max-Age', '600');
}

function serveStatic(pathname: string, res: ServerResponse): boolean {
  if (!SERVE_WEB || !existsSync(WEB_DIST)) return false;
  let file = normalize(join(WEB_DIST, decodeURIComponent(pathname)));
  if (!file.startsWith(WEB_DIST)) return false;
  if (!existsSync(file) || statSync(file).isDirectory()) file = join(WEB_DIST, 'index.html');
  const ext = extname(file);
  res.writeHead(200, {
    'Content-Type': MIME[ext] ?? 'application/octet-stream',
    'Cache-Control': file.includes(`${'assets'}`) ? 'public, max-age=31536000, immutable' : 'no-cache',
  });
  res.end(readFileSync(file));
  return true;
}

const API_PREFIXES = ['/health', '/sessions', '/me', '/ws-ticket', '/villages', '/leaderboard', '/matches', '/gifts'];

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const origin = req.headers.origin;
  cors(res, origin);
  if (req.method === 'OPTIONS') {
    res.writeHead(204).end();
    return;
  }
  const path = url.pathname.replace(/^\/api(?=\/)/, '');
  const isApi = url.pathname.startsWith('/api/') || API_PREFIXES.some((p) => path === p || path.startsWith(`${p}/`));
  if (!isApi) {
    if (req.method === 'GET' && serveStatic(url.pathname, res)) return;
    res.writeHead(404, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: { code: 'NOT_FOUND', message: 'Not found' } }));
    return;
  }
  let body: string | null = null;
  try {
    body = req.method === 'GET' ? null : await readBody(req);
  } catch {
    res.writeHead(413).end();
    return;
  }
  const out = await handleHttp(deps, {
    method: req.method ?? 'GET',
    path,
    headers: req.headers as Record<string, string | undefined>,
    query: Object.fromEntries(url.searchParams),
    body,
  });
  if (LATENCY_MS) await delay(LATENCY_MS);
  res.writeHead(out.status, { 'Content-Type': 'application/json', ...out.headers });
  res.end(JSON.stringify(out.body));
});

// ── WebSocket ───────────────────────────────────────────────────────────────

const wss = new WebSocketServer({ noServer: true, maxPayload: 4096 });

server.on('upgrade', async (req, socket, head) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const connectionId = newId('c', 16);
  const result = await handleWsConnect(deps, {
    connectionId,
    query: Object.fromEntries(url.searchParams),
    headers: req.headers as Record<string, string | undefined>,
  }).catch(() => ({ status: 500 }));
  if (result.status !== 200) {
    socket.write(`HTTP/1.1 ${result.status} Rejected\r\nConnection: close\r\n\r\n`);
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => {
    sockets.set(connectionId, ws);
    ws.on('message', (data, isBinary) => {
      if (isBinary) return;
      const text = data.toString();
      const run = () =>
        handleWsMessage(deps, connectionId, text).catch((e) => log.error('ws message', { err: String(e) }));
      if (LATENCY_MS) setTimeout(run, LATENCY_MS / 2);
      else void run();
    });
    ws.on('close', () => {
      if (sockets.get(connectionId) === ws) sockets.delete(connectionId);
      void handleWsDisconnect(deps, connectionId).catch(() => undefined);
    });
    ws.on('error', () => undefined);
  });
});

server.listen(PORT, () => {
  console.log(`\n❄  SnowTogether local API on http://localhost:${PORT}  (ws://localhost:${PORT})`);
  console.log(`   data: ${join(DATA_DIR, 'db.json')}${SERVE_WEB ? `  ·  serving ${WEB_DIST}` : ''}`);
  if (LATENCY_MS) console.log(`   simulated latency: ~${LATENCY_MS} ms`);
  console.log('');
});

const shutdown = () => {
  repo.flush();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
