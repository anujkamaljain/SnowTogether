/**
 * WebSocket client: single-use ticket auth, heartbeat, reconnect with
 * exponential backoff + jitter (API Gateway closes idle sockets after 10 min
 * and all sockets after 2 h), and server clock estimation for synchronized
 * countdowns and fireworks.
 */
import { HEARTBEAT_MS } from '@snowtogether/shared';
import type { ClientAction, ServerEvent, ServerEventOf, ServerEventType } from '@snowtogether/shared';

export type SocketStatus = 'idle' | 'connecting' | 'online' | 'reconnecting' | 'kicked';

export class ServerClock {
  private samples: { rtt: number; offset: number }[] = [];
  offset = 0;
  rtt = 0;

  sample(sentAt: number, serverTime: number): void {
    const now = Date.now();
    const rtt = Math.max(0, now - sentAt);
    this.samples.push({ rtt, offset: serverTime + rtt / 2 - now });
    if (this.samples.length > 16) this.samples.shift();
    const best = this.samples.slice().sort((a, b) => a.rtt - b.rtt).slice(0, 4);
    best.sort((a, b) => a.offset - b.offset);
    this.offset = best[Math.floor(best.length / 2)]!.offset;
    this.rtt = best[0]!.rtt;
  }

  /** Rough offset from any server timestamp until real ping samples arrive. */
  hint(serverTime: number): void {
    if (this.samples.length === 0) this.offset = serverTime - Date.now();
  }

  get calibrated(): boolean {
    return this.samples.length > 0;
  }

  /** Best estimate of the server's current epoch ms. */
  now(): number {
    return Date.now() + this.offset;
  }

  /** Convert a server epoch time into a performance.now() timestamp. */
  toPerf(serverTime: number): number {
    return performance.now() + (serverTime - this.now());
  }
}

type AnyHandler = (ev: ServerEvent) => void;

export class GameSocket {
  readonly clock = new ServerClock();
  status: SocketStatus = 'idle';
  private ws: WebSocket | null = null;
  private handlers = new Map<string, Set<AnyHandler>>();
  private queue: string[] = [];
  private attempt = 0;
  private wanted = false;
  private pingTimer: number | null = null;
  private burstTimers: number[] = [];
  private reconnectTimer: number | null = null;

  constructor(
    private readonly wsUrl: string,
    private readonly getTicket: () => Promise<string>,
    private readonly onStatus: (s: SocketStatus) => void,
  ) {}

  on<K extends ServerEventType>(type: K, fn: (ev: ServerEventOf<K>) => void): () => void {
    const set = this.handlers.get(type) ?? new Set();
    set.add(fn as AnyHandler);
    this.handlers.set(type, set);
    return () => set.delete(fn as AnyHandler);
  }

  /** Called on every (re)open. */
  onOpen: (() => void) | null = null;

  private setStatus(s: SocketStatus) {
    this.status = s;
    this.onStatus(s);
  }

  async connect(): Promise<void> {
    this.wanted = true;
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) return;
    this.setStatus(this.attempt === 0 ? 'connecting' : 'reconnecting');
    let ticket: string;
    try {
      ticket = await this.getTicket();
    } catch {
      this.scheduleReconnect();
      return;
    }
    if (!this.wanted) return;
    const url = `${this.wsUrl}${this.wsUrl.includes('?') ? '&' : '?'}ticket=${encodeURIComponent(ticket)}`;
    const ws = new WebSocket(url);
    this.ws = ws;
    ws.onopen = () => {
      if (this.ws !== ws) return;
      this.attempt = 0;
      this.setStatus('online');
      for (const msg of this.queue.splice(0)) ws.send(msg);
      this.startHeartbeat();
      this.onOpen?.();
    };
    ws.onmessage = (e) => {
      if (typeof e.data !== 'string') return;
      let ev: ServerEvent;
      try {
        ev = JSON.parse(e.data) as ServerEvent;
      } catch {
        return;
      }
      if (ev.type === 'PONG') this.clock.sample(ev.payload.t, ev.serverTime);
      else this.clock.hint(ev.serverTime);
      if (ev.type === 'KICKED') {
        this.wanted = false;
        this.setStatus('kicked');
      }
      const set = this.handlers.get(ev.type);
      if (set) for (const fn of set) fn(ev);
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.stopHeartbeat();
      this.ws = null;
      if (this.wanted) this.scheduleReconnect();
      else if (this.status !== 'kicked') this.setStatus('idle');
    };
    ws.onerror = () => {
      /* onclose follows */
    };
  }

  private scheduleReconnect() {
    if (!this.wanted || this.reconnectTimer !== null) return;
    this.setStatus('reconnecting');
    const base = Math.min(15_000, 500 * 2 ** this.attempt);
    const delay = base * (0.5 + Math.random());
    this.attempt++;
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      void this.connect();
    }, delay);
  }

  private startHeartbeat() {
    this.stopHeartbeat();
    // A quick burst gives a solid clock offset right away.
    for (let i = 0; i < 5; i++) this.burstTimers.push(window.setTimeout(() => this.ping(), 150 + i * 350));
    this.pingTimer = window.setInterval(() => this.ping(), Math.min(HEARTBEAT_MS, 20_000));
  }

  private stopHeartbeat() {
    if (this.pingTimer !== null) clearInterval(this.pingTimer);
    this.pingTimer = null;
    for (const t of this.burstTimers) clearTimeout(t);
    this.burstTimers = [];
  }

  ping() {
    this.send({ action: 'ping', t: Date.now() });
  }

  get isOpen(): boolean {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  send(a: ClientAction): void {
    const msg = JSON.stringify(a);
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(msg);
    else if (a.action !== 'move' && a.action !== 'ping' && a.action !== 'emote') {
      this.queue.push(msg);
      if (this.queue.length > 20) this.queue.shift();
    }
  }

  /** Re-enable after a KICKED (user chose "play here"). */
  async reclaim(): Promise<void> {
    this.attempt = 0;
    await this.connect();
  }

  close(): void {
    this.wanted = false;
    this.stopHeartbeat();
    if (this.reconnectTimer !== null) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    this.ws?.close();
    this.ws = null;
    this.setStatus('idle');
  }
}
