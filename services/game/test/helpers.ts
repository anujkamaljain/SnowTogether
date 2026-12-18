import { DEFAULT_GAME_CONFIG } from '@snowtogether/shared';
import type { ServerEvent, ServerEventType, ServerEventOf } from '@snowtogether/shared';
import { MemoryRepo, newId, onConnect } from '../src';
import type { GameDeps, Gateway, MatchTimers } from '../src';

export class FakeClock {
  constructor(public t = 1_800_000_000_000) {}
  now = () => this.t;
  advance(ms: number) {
    this.t += ms;
  }
}

export class FakeGateway implements Gateway {
  sent = new Map<string, ServerEvent[]>();
  gone = new Set<string>();
  closed: string[] = [];
  async send(id: string, ev: ServerEvent) {
    if (this.gone.has(id)) return false;
    const list = this.sent.get(id) ?? [];
    list.push(structuredClone(ev));
    this.sent.set(id, list);
    return true;
  }
  async close(id: string) {
    this.closed.push(id);
  }
  of<K extends ServerEventType>(id: string, type: K): ServerEventOf<K>[] {
    return (this.sent.get(id) ?? []).filter((e) => e.type === type) as ServerEventOf<K>[];
  }
  last<K extends ServerEventType>(id: string, type: K): ServerEventOf<K> | undefined {
    const l = this.of(id, type);
    return l[l.length - 1];
  }
  clear() {
    this.sent.clear();
  }
}

export class RecordingTimers implements MatchTimers {
  scheduled: { matchId: string; startsAt: number; endsAt: number }[] = [];
  async schedule(m: { matchId: string; startsAt: number; endsAt: number }) {
    this.scheduled.push(m);
  }
}

export function makeDeps() {
  const clock = new FakeClock();
  const gateway = new FakeGateway();
  const timers = new RecordingTimers();
  const repo = new MemoryRepo();
  const deps: GameDeps = {
    repo,
    gateway,
    clock,
    timers,
    log: { debug() {}, info() {}, warn() {}, error() {} },
    metrics: { count() {} },
    config: { ...DEFAULT_GAME_CONFIG, seasonPoints: { ...DEFAULT_GAME_CONFIG.seasonPoints } },
  };
  return { deps, clock, gateway, timers, repo };
}

export async function makePlayer(deps: GameDeps, name: string) {
  const playerId = newId('p');
  const now = deps.clock.now();
  await deps.repo.createPlayer({
    playerId,
    name,
    avatar: 'cocoa',
    villageId: null,
    refreshHash: 'x',
    refreshExpiresAt: now + 1e9,
    createdAt: now,
    updatedAt: now,
  });
  return playerId;
}

/** Register a WebSocket connection for a player and return its id. */
export async function connect(deps: GameDeps, playerId: string) {
  const connectionId = newId('c', 16);
  await onConnect(deps, connectionId, playerId);
  return connectionId;
}

export function act(o: Record<string, unknown>) {
  return JSON.stringify(o);
}
