import type {
  CreateVillageResponse,
  KioskGiftId,
  LeaderboardEntry,
  LeaderboardResponse,
  MatchMode,
  MatchSnapshot,
  ProfileState,
  SessionResponse,
  TicketResponse,
  VillageState,
  AvatarId,
} from '@snowtogether/shared';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/** Multiple local players in one browser: add ?player=name to the URL. */
const namespace = new URLSearchParams(location.search).get('player') ?? 'default';
const STORAGE_KEY = `snowtogether:${namespace}:session`;

interface StoredSession {
  playerId: string;
  refreshToken: string;
}

export const sessionStore = {
  load(): StoredSession | null {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      return raw ? (JSON.parse(raw) as StoredSession) : null;
    } catch {
      return null;
    }
  },
  save(s: StoredSession) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(s));
    } catch {
      /* private mode */
    }
  },
  clear() {
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch {
      /* ignore */
    }
  },
};

export class Api {
  private accessToken: string | null = null;
  private accessExpiresAt = 0;
  private refreshing: Promise<SessionResponse | null> | null = null;

  constructor(private readonly baseUrl: string) {}

  get hasSession(): boolean {
    return !!this.accessToken;
  }

  private adopt(s: SessionResponse): SessionResponse {
    this.accessToken = s.accessToken;
    this.accessExpiresAt = s.accessExpiresAt;
    sessionStore.save({ playerId: s.playerId, refreshToken: s.refreshToken });
    return s;
  }

  /** Resume the stored guest identity (rotates the refresh token). */
  async resume(): Promise<SessionResponse | null> {
    const stored = sessionStore.load();
    if (!stored) return null;
    if (!this.refreshing) {
      this.refreshing = this.raw<SessionResponse>('POST', '/sessions', stored, false)
        .then((s) => this.adopt(s))
        .catch((e) => {
          if (e instanceof ApiError && (e.status === 401 || e.status === 400)) sessionStore.clear();
          return null;
        })
        .finally(() => {
          this.refreshing = null;
        });
    }
    return this.refreshing;
  }

  async createSession(name: string, avatar: AvatarId): Promise<SessionResponse> {
    const stored = sessionStore.load();
    const s = await this.raw<SessionResponse>('POST', '/sessions', { name, avatar, ...(stored ?? {}) }, false);
    return this.adopt(s);
  }

  private async ensureFresh(): Promise<void> {
    if (this.accessToken && Date.now() < this.accessExpiresAt - 60_000) return;
    await this.resume();
  }

  private async raw<T>(method: string, path: string, body: unknown, auth: boolean): Promise<T> {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (auth && this.accessToken) headers.authorization = `Bearer ${this.accessToken}`;
    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch {
      throw new ApiError(0, 'NETWORK', 'Network error — check your connection');
    }
    const text = await res.text();
    let json: unknown = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    if (!res.ok) {
      const err = (json as { error?: { code?: string; message?: string } } | null)?.error;
      throw new ApiError(res.status, err?.code ?? `HTTP_${res.status}`, err?.message ?? res.statusText ?? 'Request failed');
    }
    return json as T;
  }

  private async call<T>(method: string, path: string, body?: unknown): Promise<T> {
    await this.ensureFresh();
    try {
      return await this.raw<T>(method, path, body, true);
    } catch (e) {
      if (e instanceof ApiError && e.status === 401 && (await this.resume())) {
        return this.raw<T>(method, path, body, true);
      }
      throw e;
    }
  }

  me() {
    return this.call<ProfileState>('GET', '/me');
  }
  updateMe(patch: { name?: string; avatar?: AvatarId }) {
    return this.call<ProfileState>('PATCH', '/me', patch);
  }
  async wsTicket(): Promise<string> {
    return (await this.call<TicketResponse>('POST', '/ws-ticket')).ticket;
  }
  createVillage(name: string, isPublic: boolean) {
    return this.call<CreateVillageResponse>('POST', '/villages', { name, isPublic });
  }
  joinVillage(code: string, switchVillage = false) {
    return this.call<{ village: VillageState }>('POST', '/villages/join', { code, switchVillage });
  }
  leaveVillage() {
    return this.call<{ ok: true }>('POST', '/villages/leave', {});
  }
  getVillage(villageId: string) {
    return this.call<{ village: VillageState }>('GET', `/villages/${villageId}`);
  }
  directory() {
    return this.raw<{ villages: LeaderboardEntry[] }>('GET', '/villages', undefined, false);
  }
  leaderboard() {
    return this.raw<LeaderboardResponse>('GET', '/leaderboard', undefined, false);
  }
  createMatch(mode: MatchMode) {
    return this.call<{ match: MatchSnapshot }>('POST', '/matches', { mode });
  }
  openMatches() {
    return this.call<{ matches: MatchSnapshot[] }>('GET', '/matches');
  }
  getMatch(matchId: string) {
    return this.call<{ match: MatchSnapshot }>('GET', `/matches/${matchId}`);
  }
  joinMatch(matchId: string) {
    return this.call<{ match: MatchSnapshot }>('POST', `/matches/${matchId}/join`, {});
  }
  setReady(matchId: string, ready: boolean) {
    return this.call<{ match: MatchSnapshot }>('POST', `/matches/${matchId}/ready`, { ready });
  }
  startMatch(matchId: string) {
    return this.call<{ match: MatchSnapshot }>('POST', `/matches/${matchId}/start`, {});
  }
  leaveMatch(matchId: string) {
    return this.call<{ match: MatchSnapshot }>('POST', `/matches/${matchId}/leave`, {});
  }
  sendGift(toVillageId: string, itemId: KioskGiftId) {
    return this.call<{ remainingToday: number | null }>('POST', '/gifts', { toVillageId, itemId });
  }
}
