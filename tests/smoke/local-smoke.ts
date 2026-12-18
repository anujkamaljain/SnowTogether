/**
 * End-to-end smoke test against a real server process (HTTP + WebSocket).
 *
 *   npm run smoke                      # spawns a throwaway local server
 *   SMOKE_URL=https://... npm run smoke  # or point at a deployed stage
 *
 * Plays a complete session with three guests: create villages, invite-code
 * join, decorate + conflict, visit + kiosk gift, ranked Gift Hunt with path
 * finding and 5 Hz movement, synchronized reveal, leaderboard awards.
 */
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import WebSocket from 'ws';
import {
  ARENA_MAP,
  PLAYER_RADIUS,
  distance,
  isWalkable,
  segmentWalkable,
} from '@snowtogether/shared';
import type {
  ClientAction,
  CreateVillageResponse,
  LeaderboardResponse,
  MatchSnapshot,
  ServerEvent,
  ServerEventOf,
  ServerEventType,
  SessionResponse,
} from '@snowtogether/shared';

const PORT = 8799;
const base = process.env.SMOKE_URL?.replace(/\/$/, '') ?? `http://localhost:${PORT}`;
const wsBase = process.env.SMOKE_WS_URL ?? base.replace(/^http/, 'ws');
let server: ChildProcess | null = null;
let dataDir: string | null = null;
let passed = 0;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Server clock minus this machine's clock. Match times are server times, and a local clock can be seconds off. */
let clockOffset = 0;
const serverNow = () => Date.now() + clockOffset;

/** Estimate clockOffset from the fastest of a few /health round trips. */
async function syncClock(): Promise<void> {
  let bestRtt = Infinity;
  for (let i = 0; i < 3; i++) {
    const t0 = Date.now();
    const { serverTime } = await http<{ serverTime: number }>('GET', '/health');
    const t1 = Date.now();
    if (t1 - t0 < bestRtt) {
      bestRtt = t1 - t0;
      clockOffset = serverTime - (t0 + t1) / 2;
    }
  }
}

function check(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(`✖ ${msg}`);
  passed++;
  console.log(`  ✓ ${msg}`);
}

async function http<T>(method: string, path: string, body?: unknown, token?: string): Promise<T> {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = (await res.json().catch(() => null)) as T & { error?: { code: string; message: string } };
  if (!res.ok) throw Object.assign(new Error(`${method} ${path} → ${res.status} ${json?.error?.code}`), { status: res.status, code: json?.error?.code });
  return json;
}

class Client {
  ws!: WebSocket;
  events: ServerEvent[] = [];
  private waiters: { type: string; pred: (e: ServerEvent) => boolean; resolve: (e: ServerEvent) => void }[] = [];
  seq = 0;
  x = 0;
  z = 0;
  dir = 0;
  roomId = '';

  constructor(
    readonly name: string,
    readonly session: SessionResponse,
  ) {}

  get token() {
    return this.session.accessToken;
  }

  async connect(): Promise<void> {
    const { ticket } = await http<{ ticket: string }>('POST', '/ws-ticket', undefined, this.token);
    this.ws = new WebSocket(`${wsBase}?ticket=${encodeURIComponent(ticket)}`, { headers: { origin: 'http://localhost:5173' } });
    this.ws.on('message', (data) => {
      const ev = JSON.parse(data.toString()) as ServerEvent;
      const w = this.waiters.find((x) => x.type === ev.type && x.pred(ev));
      if (w) {
        this.waiters.splice(this.waiters.indexOf(w), 1);
        w.resolve(ev);
      } else {
        this.events.push(ev);
      }
    });
    await new Promise<void>((resolve, reject) => {
      this.ws.once('open', () => resolve());
      this.ws.once('error', reject);
    });
  }

  send(a: ClientAction): void {
    this.ws.send(JSON.stringify(a));
  }

  wait<K extends ServerEventType>(type: K, pred: (e: ServerEventOf<K>) => boolean = () => true, ms = 8000): Promise<ServerEventOf<K>> {
    const found = this.events.find((e) => e.type === type && pred(e as ServerEventOf<K>));
    if (found) {
      this.events.splice(this.events.indexOf(found), 1);
      return Promise.resolve(found as ServerEventOf<K>);
    }
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`${this.name}: timed out waiting for ${type}`)), ms);
      this.waiters.push({
        type,
        pred: pred as (e: ServerEvent) => boolean,
        resolve: (e) => {
          clearTimeout(t);
          resolve(e as ServerEventOf<K>);
        },
      });
    });
  }

  async join(roomId: string): Promise<ServerEventOf<'ROOM_SNAPSHOT'>> {
    this.events = this.events.filter((e) => e.type !== 'ROOM_SNAPSHOT');
    this.send({ action: 'joinRoom', roomId, requestId: `join-${Date.now()}` });
    const snap = await this.wait('ROOM_SNAPSHOT', (e) => e.payload.roomId === roomId);
    this.roomId = roomId;
    this.x = snap.payload.you.x;
    this.z = snap.payload.you.z;
    this.dir = snap.payload.you.dir;
    return snap;
  }

  move(x: number, z: number): void {
    this.dir = Math.atan2(x - this.x, z - this.z);
    this.x = Math.round(x * 100) / 100;
    this.z = Math.round(z * 100) / 100;
    this.send({ action: 'move', roomId: this.roomId, x: this.x, z: this.z, dir: Math.round(this.dir * 1000) / 1000, seq: ++this.seq, anim: 'run' });
  }

  close(): void {
    this.ws?.close();
  }
}

// ── Tiny grid path-finder over the arena collision map ───────────────────
function findPath(sx: number, sz: number, tx: number, tz: number): { x: number; z: number }[] | null {
  const r = PLAYER_RADIUS + 0.05;
  if (segmentWalkable(ARENA_MAP, sx, sz, tx, tz, r)) return [{ x: tx, z: tz }];
  const step = 1;
  const key = (x: number, z: number) => `${x},${z}`;
  const snap = (v: number) => Math.round(v / step) * step;
  const start = { x: snap(sx), z: snap(sz) };
  const queue = [start];
  const prev = new Map<string, { x: number; z: number } | null>([[key(start.x, start.z), null]]);
  let goal: { x: number; z: number } | null = null;
  while (queue.length) {
    const c = queue.shift()!;
    if (segmentWalkable(ARENA_MAP, c.x, c.z, tx, tz, r)) {
      goal = c;
      break;
    }
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]] as const) {
      const n = { x: c.x + dx * step, z: c.z + dz * step };
      const k = key(n.x, n.z);
      if (prev.has(k) || !isWalkable(ARENA_MAP, n.x, n.z, r) || !segmentWalkable(ARENA_MAP, c.x, c.z, n.x, n.z, r)) continue;
      prev.set(k, c);
      queue.push(n);
    }
  }
  if (!goal) return null;
  const path: { x: number; z: number }[] = [{ x: tx, z: tz }];
  for (let c: { x: number; z: number } | null = goal; c; c = prev.get(key(c.x, c.z)) ?? null) path.unshift(c);
  return path;
}

async function walk(c: Client, path: { x: number; z: number }[], until: () => boolean): Promise<void> {
  const SPEED = 5.4; // m/s, under the server's 6.2 × 1.3 budget
  for (const p of path) {
    while (distance(c.x, c.z, p.x, p.z) > 0.05) {
      if (until()) return;
      const d = distance(c.x, c.z, p.x, p.z);
      const stepLen = Math.min(d, SPEED * 0.2);
      c.move(c.x + ((p.x - c.x) / d) * stepLen, c.z + ((p.z - c.z) / d) * stepLen);
      await sleep(200);
      const rej = c.events.findIndex((e) => e.type === 'MOVE_REJECTED');
      if (rej >= 0) {
        const ev = c.events.splice(rej, 1)[0] as ServerEventOf<'MOVE_REJECTED'>;
        throw new Error(`${c.name}: move rejected (${ev.payload.reason}) at ${c.x},${c.z}`);
      }
    }
  }
}

async function startServer(): Promise<void> {
  if (process.env.SMOKE_URL) return;
  dataDir = mkdtempSync(join(tmpdir(), 'snow-smoke-'));
  server = spawn(process.execPath, ['--import', 'tsx', 'services/api/src/local/server.ts'], {
    env: {
      ...process.env,
      SNOW_API_PORT: String(PORT),
      SNOW_DATA_DIR: dataDir,
      SNOW_GAME_CONFIG: JSON.stringify({ matchDurationMs: 15_000, countdownMs: 1_000, giftCount: 4, revealDelayMs: 1_000 }),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stderr?.on('data', (d) => process.env.SMOKE_VERBOSE && process.stderr.write(d));
  server.stdout?.on('data', (d) => process.env.SMOKE_VERBOSE && process.stdout.write(d));
  for (let i = 0; i < 80; i++) {
    try {
      await http('GET', '/health');
      return;
    } catch {
      await sleep(250);
    }
  }
  throw new Error('local server did not start');
}

async function main() {
  console.log(`\n❄  SnowTogether smoke test → ${base}\n`);
  await startServer();
  const health = await http<{ ok: boolean; stage: string }>('GET', '/health');
  check(health.ok, `health ok (stage ${health.stage})`);
  await syncClock();
  if (Math.abs(clockOffset) >= 1000) {
    console.log(`    (this machine's clock is ${(Math.abs(clockOffset) / 1000).toFixed(1)} s ${clockOffset < 0 ? 'ahead of' : 'behind'} the server; timing uses server time)`);
  }

  // Sessions
  const mk = async (name: string, avatar: string) => http<SessionResponse>('POST', '/sessions', { name, avatar });
  const [sa, sb, sc] = await Promise.all([mk('Alice', 'cocoa'), mk('Bruno', 'pine'), mk('Chen', 'frost')]);
  check(sa.accessToken && sa.refreshToken, 'guest sessions created');
  const resumed = await http<SessionResponse>('POST', '/sessions', { playerId: sa.playerId, refreshToken: sa.refreshToken });
  check(resumed.playerId === sa.playerId && resumed.refreshToken !== sa.refreshToken, 'session resume rotates the refresh token');
  let reuseFailed = false;
  try {
    await http('POST', '/sessions', { playerId: sa.playerId, refreshToken: sa.refreshToken });
  } catch {
    reuseFailed = true;
  }
  check(reuseFailed, 'old refresh token can no longer be used');
  sa.accessToken = resumed.accessToken;

  // Villages
  const va = await http<CreateVillageResponse>('POST', '/villages', { name: 'Smoke Hollow', isPublic: true }, sa.accessToken);
  const vb = await http<CreateVillageResponse>('POST', '/villages', { name: 'Frost Ridge', isPublic: true }, sb.accessToken);
  check(va.inviteCode.length === 6, `village created with invite code ${va.inviteCode}`);
  await http('POST', '/villages/join', { code: va.inviteCode.toLowerCase() }, sc.accessToken);
  const vstate = await http<{ village: { members: unknown[] } }>('GET', `/villages/${va.village.villageId}`, undefined, sa.accessToken);
  check(vstate.village.members.length === 2, 'friend joined by invite code (case-insensitive)');

  // WebSockets
  const A = new Client('Alice', sa);
  const B = new Client('Bruno', sb);
  const C = new Client('Chen', sc);
  await Promise.all([A.connect(), B.connect(), C.connect()]);
  check(true, 'three WebSocket connections authorized with one-time tickets');

  const snapA = await A.join(`village:${va.village.villageId}`);
  check(snapA.payload.village?.slots.length === 12, 'village snapshot has 12 tree slots');
  await C.join(`village:${va.village.villageId}`);
  await A.wait('PLAYER_JOINED', (e) => e.payload.player.playerId === sc.playerId);
  check(true, 'presence: Alice sees Chen arrive');

  // Movement: legal move is broadcast, teleport rejected.
  C.move(C.x + 0.8, C.z);
  await A.wait('PLAYER_MOVED', (e) => e.payload.playerId === sc.playerId);
  check(true, 'movement broadcast to the room');
  C.move(C.x + 25, C.z);
  const rej = await C.wait('MOVE_REJECTED');
  check(rej.payload.reason === 'SPEED' || rej.payload.reason === 'BOUNDS', `teleport rejected (${rej.payload.reason})`);
  C.x = rej.payload.x;
  C.z = rej.payload.z;

  // Decorating: walk up to the tree (server enforces a 9 m radius), then
  // success + stale-version conflict.
  await walk(A, [{ x: A.x * 0.5, z: 5.6 }], () => false);
  await walk(C, [{ x: C.x * 0.5, z: 6.2 }], () => false);
  const slot = snapA.payload.village!.slots[0]!;
  A.send({ action: 'decorate', slotId: 0, itemId: 'star', version: slot.version, requestId: 'dec-a1' });
  const dec = await C.wait('DECORATION_UPDATED', (e) => e.payload.slot.slotId === 0);
  check(dec.payload.slot.itemId === 'star', 'decoration synced to friend in real time');
  C.send({ action: 'decorate', slotId: 0, itemId: 'bell', version: slot.version, requestId: 'dec-c1' });
  const conflict = await C.wait('CONFLICT');
  check(conflict.payload.slot.itemId === 'star', `concurrent edit resolved safely (${conflict.payload.reason})`);

  // Persistence: rejoin shows the ornament.
  const again = await C.join(`village:${va.village.villageId}`);
  check(again.payload.village!.slots[0]!.itemId === 'star', 'tree decoration persisted');

  // Visiting + kiosk gift.
  const visit = await B.join(`village:${va.village.villageId}`);
  check(visit.payload.you.role === 'visitor', 'rival can visit a public village read-only');
  B.send({ action: 'decorate', slotId: 1, itemId: 'bell', version: 0, requestId: 'dec-b1' });
  const forb = await B.wait('ERROR', (e) => e.requestId === 'dec-b1');
  check(forb.payload.code === 'NOT_MEMBER' || forb.payload.code === 'FORBIDDEN', `visitor cannot decorate (${forb.payload.code})`);
  await http('POST', '/gifts', { toVillageId: va.village.villageId, itemId: 'cocoa' }, sb.accessToken);
  const gift = await A.wait('GIFT_RECEIVED');
  check(gift.payload.gift.fromName === 'Bruno', 'kiosk gift delivered live');

  // Ranked match: Alice (A) vs Bruno (B).
  const created = await http<{ match: MatchSnapshot }>('POST', '/matches', { mode: 'ranked' }, sa.accessToken);
  const matchId = created.match.matchId;
  const open = await http<{ matches: MatchSnapshot[] }>('GET', '/matches', undefined, sb.accessToken);
  check(open.matches.some((m) => m.matchId === matchId), 'open lobby listed');
  await http('POST', `/matches/${matchId}/join`, {}, sb.accessToken);
  await A.join(`arena:${matchId}`);
  await B.join(`arena:${matchId}`);
  await http('POST', `/matches/${matchId}/ready`, { ready: true }, sa.accessToken);
  await http('POST', `/matches/${matchId}/ready`, { ready: true }, sb.accessToken);
  let notHost = false;
  try {
    await http('POST', `/matches/${matchId}/start`, {}, sb.accessToken);
  } catch (e) {
    notHost = (e as { code?: string }).code === 'NOT_HOST';
  }
  check(notHost, 'only the host can start');
  await http('POST', `/matches/${matchId}/start`, {}, sa.accessToken);
  const [startA, startB] = await Promise.all([A.wait('MATCH_STARTED'), B.wait('MATCH_STARTED')]);
  const gifts = startA.payload.match.gifts!;
  check(JSON.stringify(gifts) === JSON.stringify(startB.payload.match.gifts), `both clients got the same ${gifts.length} server-seeded gifts`);
  const startsAt = startA.payload.match.startsAt!;
  const endsAt = startA.payload.match.endsAt!;

  // Early claim must fail.
  const g0 = gifts[0]!;
  A.send({ action: 'claimGift', matchId, giftId: g0.giftId, requestId: 'clm-early', x: A.x, z: A.z, dir: A.dir, seq: ++A.seq });
  const early = await A.wait('CLAIM_REJECTED', (e) => e.requestId === 'clm-early');
  check(early.payload.reason === 'NOT_ACTIVE' || early.payload.reason === 'TOO_FAR', `claim before start rejected (${early.payload.reason})`);

  await sleep(Math.max(0, startsAt - serverNow()) + 150);
  const claimed = new Set<string>();
  A.events.length = 0;
  const ended = () => serverNow() > endsAt - 400;
  let myClaims = 0;
  while (!ended()) {
    const targets = gifts.filter((g) => !claimed.has(g.giftId)).sort((p, q) => distance(A.x, A.z, p.x, p.z) - distance(A.x, A.z, q.x, q.z));
    const target = targets[0];
    if (!target) break;
    const path = findPath(A.x, A.z, target.x, target.z);
    if (!path) {
      claimed.add(target.giftId);
      continue;
    }
    // Stop ~1 m short of the gift centre (claims allow 1.8 m).
    const last = path[path.length - 1]!;
    const prevPt = path.length > 1 ? path[path.length - 2]! : { x: A.x, z: A.z };
    const d = distance(prevPt.x, prevPt.z, last.x, last.z);
    if (d > 1) path[path.length - 1] = { x: last.x - ((last.x - prevPt.x) / d) * 1, z: last.z - ((last.z - prevPt.z) / d) * 1 };
    await walk(A, path, ended);
    if (ended()) break;
    A.send({ action: 'claimGift', matchId, giftId: target.giftId, requestId: `clm-${target.giftId}`, x: A.x, z: A.z, dir: A.dir, seq: ++A.seq });
    const res = await Promise.race([
      A.wait('GIFT_CLAIMED', (e) => e.payload.giftId === target.giftId).then(() => 'ok'),
      A.wait('CLAIM_REJECTED', (e) => e.payload.giftId === target.giftId).then((e) => e.payload.reason),
    ]);
    claimed.add(target.giftId);
    if (res === 'ok') myClaims++;
    else console.log(`    (claim ${target.giftId} rejected: ${res})`);
  }
  check(myClaims > 0, `Alice collected ${myClaims} gift(s) via validated 5 Hz movement`);
  const scoreB = await B.wait('SCORE_UPDATED', () => true, 20_000);
  check(scoreB.payload.scores[va.village.villageId]! > 0, 'rival sees live score updates');

  // The finale follows the match end, which can be far off when every gift is gone early.
  const revealWithin = Math.max(0, endsAt - serverNow()) + 30_000;
  const [revA, revB] = await Promise.all([A.wait('FESTIVAL_REVEAL', () => true, revealWithin), B.wait('FESTIVAL_REVEAL', () => true, revealWithin)]);
  check(JSON.stringify(revA.payload.result) === JSON.stringify(revB.payload.result), 'both clients got the identical finale (winner, revealAt, fireworks seed)');
  check(revA.payload.result.winnerIds.includes(va.village.villageId), `winner: ${revA.payload.result.villageNames[revA.payload.result.winnerIds[0]!]}`);
  check(revA.payload.result.awards[va.village.villageId] === 100 && revA.payload.result.awards[vb.village.villageId] === 25, 'season points awarded (win 100 / loss 25)');

  // Exactly-once finalize: a late client nudge does not double-award.
  A.send({ action: 'finalize', matchId });
  await A.wait('FESTIVAL_REVEAL', () => true, 5000);
  const lb = await http<LeaderboardResponse>('GET', '/leaderboard');
  const lbA = lb.entries.find((e) => e.villageId === va.village.villageId);
  check(lbA?.score === 100, 'leaderboard shows 100 pts after a duplicate finalize (exactly-once)');

  // One ranked match per village per festival round.
  const again2 = await http<{ match: MatchSnapshot }>('POST', '/matches', { mode: 'ranked' }, sa.accessToken);
  await http('POST', `/matches/${again2.match.matchId}/join`, {}, sb.accessToken);
  await http('POST', `/matches/${again2.match.matchId}/ready`, { ready: true }, sa.accessToken);
  await http('POST', `/matches/${again2.match.matchId}/ready`, { ready: true }, sb.accessToken);
  let blocked = false;
  try {
    await http('POST', `/matches/${again2.match.matchId}/start`, {}, sa.accessToken);
  } catch (e) {
    blocked = (e as { code?: string }).code === 'ALREADY_RANKED';
  }
  check(blocked, 'second ranked match in the same festival round is blocked');

  A.close();
  B.close();
  C.close();
  console.log(`\n✅ ${passed} checks passed\n`);
}

main()
  .catch((e) => {
    console.error(`\n${e instanceof Error ? e.message : e}\n`);
    process.exitCode = 1;
  })
  .finally(() => {
    server?.kill();
    if (dataDir) {
      try {
        rmSync(dataDir, { recursive: true, force: true });
      } catch {
        /* windows file locks */
      }
    }
    setTimeout(() => process.exit(process.exitCode ?? 0), 300);
  });

