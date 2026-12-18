/**
 * Game controller: owns the engine/world, talks to the HTTP + WebSocket APIs,
 * applies server events to the 3D scene and mirrors UI state into Zustand.
 */
import * as THREE from 'three';
import {
  ARENA_MAP,
  DECORATE_RADIUS,
  GIFT_CLAIM_RADIUS,
  KIOSK_GIFTS,
  ORNAMENT_BY_ID,
  ORNAMENT_IDS,
  TEAM_COLORS,
  TREE_SLOT_COUNT,
  VILLAGE_MAP,
  distance,
  mapForRoom,
  mulberry32,
  overlapsAny,
} from '@snowtogether/shared';
import type {
  AvatarId,
  EmoteId,
  FestivalRoundEvent,
  JoinRoomAction,
  MatchMode,
  MatchResult,
  MatchSnapshot,
  OrnamentId,
  PresencePlayer,
  RoomSnapshot,
  KioskGiftId,
  VillageState,
} from '@snowtogether/shared';
import { loadRuntimeConfig, startRum } from '../config';
import type { RuntimeConfig } from '../config';
import { Api, ApiError } from '../net/api';
import { GameSocket } from '../net/socket';
import { savePrefs, useGame } from '../state/store';
import type { GameState, OnlinePlayer } from '../state/store';
import { renderOrnamentIcons } from './art/actors';
import type { QualityTier } from './art/common';
import { audio } from './audio/Audio';
import { Avatars } from './Avatars';
import type { AvatarEntity } from './Avatars';
import { Engine } from './Engine';
import { FollowCamera } from './FollowCamera';
import { Input } from './Input';
import { LocalPlayer } from './LocalPlayer';
import { NameTags } from './NameTags';
import { detectTier } from './quality';
import { World } from './World';

const S = () => useGame.getState();
const set = (patch: Partial<GameState>) => useGame.getState().set(patch);

function errorText(e: unknown): string {
  if (e instanceof ApiError) return e.message;
  if (e instanceof Error) return e.message;
  return 'Something went wrong';
}

export class Controller {
  engine!: Engine;
  world!: World;
  api!: Api;
  socket: GameSocket | null = null;
  private cfg!: RuntimeConfig;
  private input!: Input;
  private cam!: FollowCamera;
  private tags!: NameTags;
  private avatars!: Avatars;
  private host!: HTMLElement;
  private readonly local = new LocalPlayer();
  private readonly follow = new THREE.Vector3(0, 0, 8);
  private readonly tmpV = new THREE.Vector3();
  private readonly raycaster = new THREE.Raycaster();
  private selfId: string | null = null;
  private desired: { roomId: string; entry?: 'spawn' | 'portal' } | null = null;
  private currentRoom: string | null = null;
  private joinRequestId: string | null = null;
  private village: VillageState | null = null;
  private match: MatchSnapshot | null = null;
  private giftsShownFor: string | null = null;
  private readonly pendingClaims = new Map<string, number>();
  private readonly revealShown = new Set<string>();
  private nextFinalizeAt = 0;
  private lastCountdown = -1;
  private lastTimerSec = -1;
  private lastUi = 0;
  private lastFps = 0;
  private lastEmoteAt = 0;
  private reqN = 0;
  private portalInside = false;
  private booted = false;
  private celebrateTimer: number | null = null;
  private resultsTimer: number | null = null;
  private revealTimer: number | null = null;

  // ── Boot ─────────────────────────────────────────────────────────────────
  async boot(host: HTMLElement, canvas: HTMLCanvasElement): Promise<void> {
    if (this.booted) return;
    this.booted = true;
    this.host = host;
    try {
      set({ loadingText: 'Packing the sleds…' });
      this.cfg = await loadRuntimeConfig();
      void startRum(this.cfg);
      this.api = new Api(this.cfg.httpUrl);

      const pref = S().quality;
      const tier = pref === 'auto' ? detectTier() : pref;
      this.engine = new Engine(canvas, tier);
      this.engine.onOverBudget = this.onOverBudget;
      set({ resolvedTier: tier, loadingText: 'Building the village…' });
      await nextFrame();
      this.world = new World(this.engine);
      this.tags = new NameTags(host);
      this.avatars = new Avatars(this.world.actors, this.tags, this.engine.quality, this.onFootstep);
      this.cam = new FollowCamera(this.engine.camera);
      this.cam.collide = (x, z) => this.currentRoom !== null && overlapsAny(this.local.map, x, z, 0.6);
      this.input = new Input(host);
      this.wireInput();
      this.world.onBoom = (d) => audio.boom(d);
      this.world.onLaunch = () => audio.whistle();
      this.world.setMode('village');
      this.showcase();
      this.engine.addFrame(this.frame);
      set({ loadingText: 'Lighting the lanterns…' });
      await nextFrame();
      await this.engine.precompile(this.world.scene);
      this.engine.start();

      renderOrnamentIcons(this.engine.renderer, 128)
        .then((icons) => set({ ornamentIcons: icons }))
        .catch(() => undefined);

      set({ loadingText: 'Finding your village…' });
      const s = await this.api.resume();
      if (s) {
        this.selfId = s.playerId;
        set({ profile: s.profile });
        this.connect();
      }
      set({ phase: 'landing' });
    } catch (e) {
      console.error(e);
      const msg = /webgl/i.test(String(e))
        ? 'Your browser could not start WebGL. Try enabling hardware acceleration or another browser.'
        : `Could not start the game: ${errorText(e)}`;
      set({ phase: 'fatal', loadingText: msg });
    }
  }

  private wireInput(): void {
    const unlock = () => {
      audio.unlock();
      audio.setMuted(S().muted);
      audio.setMusic(S().musicOn);
    };
    window.addEventListener('pointerdown', unlock, { passive: true });
    window.addEventListener('keydown', unlock);
    this.input.onInteract = () => this.interact();
    this.input.onEmote = (e) => this.emote(e);
    this.input.onEscape = () => {
      if (S().panel) this.closePanel();
      else if (S().phase === 'world') this.openPanel('settings');
    };
    this.input.onTap = (x, y) => this.tap(x, y);
  }

  /** Landing backdrop: decorated tree, warm cabins, slow orbit. */
  private showcase(): void {
    const tree = this.world.tree;
    if (tree) {
      const rnd = mulberry32(20261218);
      for (let i = 0; i < TREE_SLOT_COUNT; i++) {
        const id = rnd() < 0.85 ? ORNAMENT_IDS[Math.floor(rnd() * ORNAMENT_IDS.length)]! : null;
        tree.setSlot(i, id, false);
      }
      tree.setFestiveLevel(0.9);
    }
    const env = this.world.village;
    if (env) {
      env.cabins.forEach((c) => {
        c.setOwnerName(null);
        c.setLit(true);
      });
      env.kiosk.setGiftCount(5);
    }
    this.cam.setFocus(new THREE.Vector3(0, 4.2, 0), { distance: 21, pitch: 0.2, yaw: 0.5, spin: 0.045 });
  }

  // ── Session & profile ────────────────────────────────────────────────────
  async saveProfile(name: string, avatar: AvatarId): Promise<void> {
    const cur = S().profile;
    if (cur && this.api.hasSession) {
      if (cur.name !== name || cur.avatar !== avatar) {
        const p = await this.api.updateMe({ name, avatar });
        set({ profile: p });
        if (this.selfId) this.avatars.setIdentity(this.selfId, p.name, p.avatar);
      }
    } else {
      const s = await this.api.createSession(name, avatar);
      this.selfId = s.playerId;
      set({ profile: s.profile });
    }
    this.connect();
  }

  async refreshProfile(): Promise<void> {
    try {
      const p = await this.api.me();
      set({ profile: p });
    } catch {
      /* offline */
    }
  }

  private connect(): void {
    if (this.socket) {
      if (this.socket.status === 'idle') void this.socket.connect();
      return;
    }
    const sock = new GameSocket(this.cfg.wsUrl, () => this.api.wsTicket(), (st) => set({ socket: st }));
    this.socket = sock;
    sock.onOpen = () => this.sendJoin(true);
    this.wireSocket(sock);
    void sock.connect();
  }

  async reclaim(): Promise<void> {
    await this.socket?.reclaim();
  }

  // ── Villages ─────────────────────────────────────────────────────────────
  async createVillage(name: string, isPublic: boolean): Promise<void> {
    const res = await this.api.createVillage(name, isPublic);
    await this.refreshProfile();
    this.enterRoom(`village:${res.village.villageId}`);
  }

  async joinVillage(code: string, switchVillage = false): Promise<void> {
    const res = await this.api.joinVillage(code, switchVillage);
    await this.refreshProfile();
    this.enterRoom(`village:${res.village.villageId}`);
  }

  async leaveVillage(): Promise<void> {
    await this.api.leaveVillage();
    await this.refreshProfile();
    this.leaveRoom();
    S().toast('You left the village. Start or join another one!', 'info', '🏡');
  }

  goHome(): void {
    const vid = S().profile?.villageId;
    if (vid) this.enterRoom(`village:${vid}`, 'portal');
    else this.leaveRoom();
  }

  visitVillage(villageId: string): void {
    this.enterRoom(`village:${villageId}`);
  }

  // ── Rooms ────────────────────────────────────────────────────────────────
  enterRoom(roomId: string, entry?: 'spawn' | 'portal'): void {
    this.connect();
    this.desired = { roomId, entry };
    set({ traveling: true, panel: null });
    audio.whoosh();
    this.sendJoin(false);
  }

  leaveRoom(): void {
    if (this.socket?.isOpen && this.currentRoom) this.socket.send({ action: 'leaveRoom' });
    this.desired = null;
    this.currentRoom = null;
    this.local.roomId = null;
    this.avatars.clear();
    this.match = null;
    this.village = null;
    set({ phase: 'landing', room: null, match: null, village: null, panel: null, prompt: null, online: {}, traveling: false, reveal: null, showResults: false });
    this.world.setMode('village');
    this.showcase();
  }

  private reqId(prefix: string): string {
    this.reqN += 1;
    return `${prefix}-${Date.now().toString(36)}-${this.reqN}`;
  }

  private sendJoin(reconnect: boolean): void {
    const sock = this.socket;
    if (!sock?.isOpen || !this.desired) return;
    const a: JoinRoomAction = { action: 'joinRoom', roomId: this.desired.roomId, requestId: this.reqId('join') };
    if (this.desired.entry) a.entry = this.desired.entry;
    if (reconnect && this.currentRoom === this.desired.roomId && this.desired.roomId.startsWith('village:')) {
      a.x = Math.round(this.local.x * 100) / 100;
      a.z = Math.round(this.local.z * 100) / 100;
    }
    this.joinRequestId = a.requestId!;
    sock.send(a);
  }

  private onSnapshot(snap: RoomSnapshot, serverTime: number): void {
    if (!this.desired || snap.roomId !== this.desired.roomId) return;
    const newRoom = this.currentRoom !== snap.roomId;
    this.currentRoom = snap.roomId;
    this.selfId = snap.you.playerId;
    const map = mapForRoom(snap.roomId);
    this.world.setMode(snap.kind);
    this.avatars.clear();
    this.pendingClaims.clear();

    const online: Record<string, OnlinePlayer> = {};
    const prof = S().profile;
    const me = snap.players.find((p) => p.playerId === snap.you.playerId);
    this.local.place(snap.roomId, map, snap.you.x, snap.you.z, snap.you.dir);
    this.local.frozen = snap.you.role === 'spectator' || (!newRoom && S().panel === 'decorate');
    this.avatars.add(
      {
        playerId: snap.you.playerId,
        name: me?.name ?? prof?.name ?? 'You',
        avatar: me?.avatar ?? prof?.avatar ?? 'cocoa',
        x: snap.you.x,
        z: snap.you.z,
        dir: snap.you.dir,
        anim: 'idle',
      },
      true,
      serverTime,
    );
    for (const p of snap.players) {
      online[p.playerId] = { playerId: p.playerId, name: p.name, avatar: p.avatar, villageId: p.villageId, role: p.role };
      if (p.playerId !== snap.you.playerId) this.avatars.add(p, false, serverTime);
    }
    this.follow.set(snap.you.x, 0, snap.you.z);
    if (newRoom || this.cam.hasFocus) {
      this.cam.setFocus(null);
      this.cam.snapBehind(snap.you.x, snap.you.z, snap.you.dir);
    }
    set({
      phase: 'world',
      traveling: false,
      room: { roomId: snap.roomId, kind: snap.kind, role: snap.you.role },
      online,
      prompt: null,
      ...(newRoom ? { panel: null, reveal: null, showResults: false, arenaBanner: null, matchOver: false } : {}),
    });

    if (snap.kind === 'village') {
      this.match = null;
      this.giftsShownFor = null;
      set({ match: null, inRoster: false, countdown: null, timeLeftMs: null });
      if (snap.village) this.applyVillage(snap.village);
    } else {
      this.village = null;
      set({ village: null });
      if (newRoom) this.giftsShownFor = null;
      this.applyMatch(snap.match, true);
    }
  }

  // ── Village state → scene ────────────────────────────────────────────────
  private applyVillage(v: VillageState): void {
    this.village = v;
    set({ village: v });
    const tree = this.world.tree;
    if (tree) {
      for (const s of v.slots) tree.setSlot(s.slotId, s.itemId, false);
      tree.setFestiveLevel(v.ornamentCount / TREE_SLOT_COUNT);
      tree.highlightSlot(null);
    }
    this.world.village?.kiosk.setGiftCount(Math.min(12, v.giftsIn.length));
    this.refreshCabins();
  }

  private refreshCabins(): void {
    const env = this.world.village;
    const v = S().village;
    if (!env || !v) return;
    const members = v.members.slice().sort((a, b) => a.joinedAt - b.joinedAt);
    const online = S().online;
    env.cabins.forEach((c, i) => {
      const m = members[i];
      c.setOwnerName(m ? m.name : null);
      c.setLit(!!m && !!online[m.playerId]);
    });
  }

  // ── Match state → scene ──────────────────────────────────────────────────
  private sideIndex(m: MatchSnapshot, playerId: string): number {
    if (m.sides[0].players.some((p) => p.playerId === playerId)) return 0;
    if (m.sides[1]?.players.some((p) => p.playerId === playerId)) return 1;
    return -1;
  }

  private applyMatch(m: MatchSnapshot | null, fresh: boolean): void {
    this.match = m;
    if (!m) {
      set({ match: null });
      return;
    }
    const inRoster = !!this.selfId && !!m.roster && Object.values(m.roster).some((ids) => ids.includes(this.selfId!));
    set({ match: m, inRoster });
    for (const e of this.avatars.all()) {
      const i = this.sideIndex(m, e.id);
      this.avatars.setTeam(e.id, i < 0 ? null : TEAM_COLORS[i]!, i === 0 ? '🔴' : i === 1 ? '🔵' : undefined);
    }
    this.world.arena?.setTeamColors(TEAM_COLORS[0], m.sides[1] ? TEAM_COLORS[1] : null);
    const gifts = this.world.gifts;
    if (gifts) {
      const started = m.startsAt !== null && this.serverNow() >= m.startsAt;
      if (!m.gifts || m.state === 'WAITING' || m.state === 'CANCELLED') {
        if (this.giftsShownFor !== null) gifts.clear();
        this.giftsShownFor = null;
      } else if (started && (fresh || this.giftsShownFor !== m.matchId)) {
        gifts.setGifts(
          m.gifts.map((g) => ({ giftId: g.giftId, x: g.x, z: g.z, claimed: !!g.claimedBy })),
          !fresh,
        );
        this.giftsShownFor = m.matchId;
      }
    }
    if (m.result && fresh) this.onReveal(m.matchId, m.result);
    this.updateScoreboard(true);
  }

  private serverNow(): number {
    return this.socket ? this.socket.clock.now() : Date.now();
  }

  private updateScoreboard(force = false): void {
    const m = this.match;
    const arena = this.world.arena;
    if (!m || !arena) return;
    const now = this.serverNow();
    let timeLeftMs: number | null = null;
    let label = 'LOBBY';
    if (m.result) {
      const w = m.result.winnerIds;
      label = w.length > 1 ? 'TIE — SHARED WIN!' : `WINNER: ${(m.result.villageNames[w[0]!] ?? '').toUpperCase()}`;
    } else if (m.state === 'COUNTDOWN' || m.state === 'ACTIVE' || m.state === 'FINALIZING') {
      if (m.startsAt && now < m.startsAt) label = 'GET READY';
      else if (m.endsAt && now < m.endsAt && !S().matchOver) {
        label = m.mode === 'ranked' ? 'RANKED GIFT HUNT' : 'PRACTICE HUNT';
        timeLeftMs = Math.max(0, m.endsAt - now);
      } else label = "TIME'S UP!";
    } else if (m.state === 'CANCELLED') label = 'CANCELLED';
    const sec = timeLeftMs === null ? -2 : Math.ceil(timeLeftMs / 1000);
    if (!force && sec === this.lastTimerSec) return;
    this.lastTimerSec = sec;
    const a = m.sides[0];
    const b = m.sides[1];
    arena.setScoreboard({
      left: { name: a.villageName, score: m.scores[a.villageId] ?? 0, color: TEAM_COLORS[0] },
      right: b ? { name: b.villageName, score: m.scores[b.villageId] ?? 0, color: TEAM_COLORS[1] } : null,
      timeLeftMs,
      label,
    });
  }

  // ── Arena lobby (HTTP) ───────────────────────────────────────────────────
  async createMatch(mode: MatchMode): Promise<void> {
    const { match } = await this.api.createMatch(mode);
    this.enterRoom(`arena:${match.matchId}`);
  }

  async joinMatch(matchId: string): Promise<void> {
    const { match } = await this.api.joinMatch(matchId);
    this.enterRoom(`arena:${match.matchId}`);
  }

  async setReady(ready: boolean): Promise<void> {
    if (!this.match) return;
    const { match } = await this.api.setReady(this.match.matchId, ready);
    if (this.match?.matchId === match.matchId && match.version >= this.match.version) this.applyMatch(match, false);
  }

  async startMatch(): Promise<void> {
    if (!this.match) return;
    await this.api.startMatch(this.match.matchId);
  }

  async leaveMatch(): Promise<void> {
    const m = this.match;
    if (m && m.state === 'WAITING') {
      try {
        await this.api.leaveMatch(m.matchId);
      } catch {
        /* leaving anyway */
      }
    }
    this.goHome();
  }

  // ── Decorating ───────────────────────────────────────────────────────────
  decorate(slotId: number, itemId: OrnamentId | null): void {
    const v = this.village;
    if (!v || !this.socket) return;
    const slot = v.slots[slotId];
    if (!slot) return;
    const d = distance(this.local.x, this.local.z, VILLAGE_MAP.tree.x, VILLAGE_MAP.tree.z);
    if (d > DECORATE_RADIUS) {
      S().toast('Walk closer to the tree to decorate it', 'warn', '🎄');
      return;
    }
    set({ pendingSlot: slotId });
    this.socket.send({ action: 'decorate', slotId, itemId, version: slot.version, requestId: this.reqId('dec') });
    audio.click();
  }

  resetSlot(slotId?: number): void {
    this.socket?.send({ action: 'resetSlot', ...(slotId === undefined ? {} : { slotId }), requestId: this.reqId('rst') });
  }

  selectSlot(slotId: number | null): void {
    set({ selectedSlot: slotId });
    this.world.tree?.highlightSlot(slotId);
    if (slotId !== null && S().panel === 'decorate') {
      const anchor = this.world.tree?.slotAnchors[slotId];
      if (anchor) {
        anchor.getWorldPosition(this.tmpV);
        this.cam.setFocus(new THREE.Vector3(0, this.tmpV.y * 0.85 + 0.6, 0), {
          distance: 13.5,
          pitch: 0.12,
          yaw: Math.atan2(this.tmpV.x, this.tmpV.z),
        });
      }
    }
  }

  // ── Kiosk ────────────────────────────────────────────────────────────────
  async sendGift(toVillageId: string, itemId: KioskGiftId): Promise<number | null> {
    const r = await this.api.sendGift(toVillageId, itemId);
    audio.chime(3);
    S().toast(`${KIOSK_GIFTS[itemId].emoji} ${KIOSK_GIFTS[itemId].name} sent!`, 'good');
    return r.remainingToday;
  }

  // ── Emotes ───────────────────────────────────────────────────────────────
  emote(e: EmoteId): void {
    if (!this.selfId || !this.currentRoom) return;
    const now = performance.now();
    if (now - this.lastEmoteAt < 1100) return;
    this.lastEmoteAt = now;
    this.avatars.emote(this.selfId, e);
    this.socket?.send({ action: 'emote', emote: e });
  }

  // ── Panels / interaction ─────────────────────────────────────────────────
  openPanel(panel: GameState['panel']): void {
    set({ panel });
    audio.click();
    if (panel === 'decorate') {
      this.local.frozen = true;
      const yaw = Math.atan2(this.local.x - VILLAGE_MAP.tree.x, this.local.z - VILLAGE_MAP.tree.z);
      this.cam.setFocus(new THREE.Vector3(0, 4.6, 0), { distance: 15.5, pitch: 0.14, yaw });
      const sel = S().selectedSlot;
      if (sel !== null) this.world.tree?.highlightSlot(sel);
    }
  }

  closePanel(): void {
    const was = S().panel;
    set({ panel: null });
    if (was === 'decorate') {
      this.local.frozen = S().room?.role === 'spectator';
      this.cam.setFocus(null);
      this.world.tree?.highlightSlot(null);
      set({ selectedSlot: null });
    }
  }

  interact(): void {
    const p = S().prompt;
    if (S().panel) return;
    if (p === 'tree') this.openPanel('decorate');
    else if (p === 'portal') this.openPanel('arena');
    else if (p === 'kiosk') this.openPanel('kiosk');
  }

  private tap(clientX: number, clientY: number): void {
    if (S().phase !== 'world' || this.world.mode !== 'village' || !this.world.tree) return;
    const rect = this.host.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.engine.camera);
    const slot = this.world.tree.pickSlot(this.raycaster);
    if (slot === null) return;
    const d = distance(this.local.x, this.local.z, VILLAGE_MAP.tree.x, VILLAGE_MAP.tree.z);
    if (S().panel !== 'decorate') {
      if (d > DECORATE_RADIUS) {
        S().toast('Walk up to the tree to decorate', 'info', '🎄');
        return;
      }
      this.openPanel('decorate');
    }
    this.selectSlot(slot);
  }

  // ── Settings ─────────────────────────────────────────────────────────────
  setQuality(pref: 'auto' | QualityTier): void {
    savePrefs({ quality: pref });
    const tier = pref === 'auto' ? detectTier() : pref;
    set({ quality: pref, resolvedTier: tier });
    this.applyTier(tier);
  }

  /** Auto quality: step down a tier when the device can't keep up. */
  private onOverBudget = (): void => {
    if (S().quality !== 'auto' || this.engine.tier === 'low') return;
    const next: QualityTier = this.engine.tier === 'high' ? 'medium' : 'low';
    set({ resolvedTier: next });
    this.applyTier(next);
    S().toast(`Switched to ${next} graphics to keep things smooth`, 'info', '⚙️');
  };

  private applyTier(tier: QualityTier): void {
    if (tier === this.engine.tier) return;
    this.engine.applyQuality(tier);
    this.world.setQuality(tier);
    this.avatars.setQuality(this.world.q);
    if (this.village) this.applyVillage(this.village);
    else if (S().phase !== 'world') this.showcase();
    if (this.match) {
      this.giftsShownFor = null;
      this.applyMatch(this.match, true);
    }
    void this.engine.precompile(this.world.scene);
  }

  setMuted(m: boolean): void {
    savePrefs({ muted: m });
    set({ muted: m });
    audio.setMuted(m);
  }

  setMusic(on: boolean): void {
    savePrefs({ musicOn: on });
    set({ musicOn: on });
    audio.setMusic(on);
  }

  // ── Socket events ────────────────────────────────────────────────────────
  private wireSocket(sock: GameSocket): void {
    sock.on('ROOM_SNAPSHOT', (ev) => this.onSnapshot(ev.payload, ev.serverTime));

    sock.on('PLAYER_JOINED', (ev) => {
      if (ev.roomId !== this.currentRoom) return;
      const p: PresencePlayer = ev.payload.player;
      if (p.playerId === this.selfId) return;
      const fresh = !this.avatars.get(p.playerId);
      this.avatars.add(p, false, ev.serverTime);
      const online = { ...S().online, [p.playerId]: { playerId: p.playerId, name: p.name, avatar: p.avatar, villageId: p.villageId, role: p.role } };
      set({ online });
      if (this.match) this.applyMatch(this.match, false);
      this.refreshCabins();
      if (fresh) {
        this.world.effects.snowPuff(this.tmpV.set(p.x, 0.2, p.z));
        audio.pop();
        S().toast(`${p.name} ${p.role === 'visitor' ? 'is visiting' : 'arrived'}`, 'info', '⛄');
      }
    });

    sock.on('PLAYER_LEFT', (ev) => {
      if (ev.roomId !== this.currentRoom) return;
      const id = ev.payload.playerId;
      if (id === this.selfId) return;
      const e = this.avatars.get(id);
      if (e) this.world.effects.snowPuff(this.tmpV.set(e.pose.x, 0.2, e.pose.z));
      this.avatars.remove(id);
      const online = { ...S().online };
      delete online[id];
      set({ online });
      this.refreshCabins();
    });

    sock.on('PLAYER_MOVED', (ev) => {
      if (ev.roomId !== this.currentRoom) return;
      const p = ev.payload;
      // Interpolate on the sender's sample time; older servers only send their own time.
      const t = Number.isFinite(p.t) ? p.t : ev.serverTime;
      this.avatars.push(p.playerId, t, { x: p.x, z: p.z, dir: p.dir, anim: p.anim }, sock.clock.now());
    });

    sock.on('MOVE_REJECTED', (ev) => {
      if (ev.roomId !== this.currentRoom) return;
      this.local.snap(ev.payload.x, ev.payload.z, ev.payload.dir);
    });

    sock.on('DECORATION_UPDATED', (ev) => {
      if (!this.village || ev.roomId !== this.currentRoom) return;
      const { slot, ornamentCount, byPlayerId } = ev.payload;
      S().setSlot(slot, ornamentCount);
      this.village = S().village;
      const tree = this.world.tree;
      if (tree) {
        tree.setSlot(slot.slotId, slot.itemId, true);
        tree.setFestiveLevel(ornamentCount / TREE_SLOT_COUNT);
        if (slot.itemId) {
          tree.slotAnchors[slot.slotId]?.getWorldPosition(this.tmpV);
          this.world.effects.sparkle(this.tmpV, ORNAMENT_BY_ID[slot.itemId].color, 36);
          audio.chime(slot.slotId);
        } else audio.pop();
        if (ornamentCount === TREE_SLOT_COUNT && slot.itemId) {
          tree.celebrate();
          audio.sparkle();
          S().toast('The tree is fully decorated! ✨', 'party', '🎄');
        }
      }
      if (S().pendingSlot === slot.slotId && byPlayerId === this.selfId) set({ pendingSlot: null });
      if (byPlayerId !== this.selfId && slot.itemId) {
        const who = S().online[byPlayerId]?.name ?? slot.ownerName ?? 'Someone';
        S().toast(`${who} hung a ${ORNAMENT_BY_ID[slot.itemId].name}`, 'info', ORNAMENT_BY_ID[slot.itemId].emoji);
      }
    });

    sock.on('CONFLICT', (ev) => {
      const { slot, reason } = ev.payload;
      S().setSlot(slot, this.village?.ornamentCount ?? 0);
      this.village = S().village;
      this.world.tree?.setSlot(slot.slotId, slot.itemId, false);
      set({ pendingSlot: null });
      audio.error();
      const msg =
        reason === 'OWNED_BY_OTHER'
          ? `${slot.ownerName ?? 'Someone'} owns that slot — pick another one`
          : 'Someone decorated that slot a moment ago — it has been updated';
      S().toast(msg, 'warn', '⚠️');
    });

    sock.on('GIFT_CLAIMED', (ev) => {
      const m = this.match;
      if (!m || ev.payload.matchId !== m.matchId) return;
      const { giftId, playerId } = ev.payload;
      this.pendingClaims.delete(giftId);
      if (m.gifts) {
        const g = m.gifts.find((x) => x.giftId === giftId);
        if (g) {
          g.claimedBy = playerId;
          g.claimedVillageId = ev.payload.villageId;
        }
      }
      const side = this.sideIndex(m, playerId);
      const color = side >= 0 ? TEAM_COLORS[side]! : '#ffffff';
      const collector = this.avatars.get(playerId);
      const toward = collector ? new THREE.Vector3(collector.pose.x, 1.1, collector.pose.z) : undefined;
      const gp = this.world.gifts?.getPosition(giftId);
      this.world.gifts?.claim(giftId, toward, color);
      if (playerId === this.selfId) {
        audio.pickup(Math.floor(Math.random() * 3));
        if (gp) this.tags.float(`+${m.config.giftPoints}`, gp.clone().setY(1.6), this.engine.camera, this.host.clientWidth, this.host.clientHeight, color);
        if (navigator.vibrate) navigator.vibrate(18);
      } else {
        audio.pickup(-5);
      }
    });

    sock.on('SCORE_UPDATED', (ev) => {
      const m = this.match;
      if (!m || ev.payload.matchId !== m.matchId) return;
      this.match = { ...m, scores: ev.payload.scores };
      set({ match: this.match });
      this.updateScoreboard(true);
    });

    sock.on('CLAIM_REJECTED', (ev) => {
      const { giftId, reason } = ev.payload;
      if (reason === 'TOO_FAR' || reason === 'STALE_POSITION' || reason === 'CONTENTION') {
        // Allow a quick retry while we are still standing on the gift.
        this.pendingClaims.set(giftId, performance.now() - 900);
      } else if (reason === 'NOT_ACTIVE' || reason === 'NOT_IN_ROSTER') {
        this.pendingClaims.set(giftId, performance.now() + 60_000);
      }
    });

    sock.on('MATCH_UPDATED', (ev) => {
      const m = ev.payload.match;
      if (!this.match || m.matchId !== this.match.matchId || m.version < this.match.version) return;
      // Lobby snapshots carry no gifts/scores — keep what we have.
      this.applyMatch({ ...m, gifts: m.gifts ?? this.match.gifts, scores: Object.keys(m.scores).length ? m.scores : this.match.scores }, false);
      if (m.state === 'CANCELLED') {
        S().toast('The match was cancelled', 'warn');
        this.goHome();
      }
    });

    sock.on('MATCH_STARTED', (ev) => {
      const m = ev.payload.match;
      if (!this.match || m.matchId !== this.match.matchId) return;
      this.lastCountdown = -1;
      set({ matchOver: false, reveal: null, showResults: false, arenaBanner: null });
      this.applyMatch(m, false);
      // Face the field for the countdown.
      if (this.selfId) {
        const side = this.sideIndex(m, this.selfId);
        if (side >= 0) this.cam.snapBehind(this.local.x, this.local.z, side === 0 ? Math.PI / 2 : -Math.PI / 2);
      }
    });

    sock.on('MATCH_ENDED', (ev) => {
      const m = this.match;
      if (!m || ev.payload.matchId !== m.matchId) return;
      this.match = { ...m, scores: ev.payload.scores, state: 'FINALIZING' };
      set({ match: this.match, matchOver: true, arenaBanner: 'Counting the gifts…', countdown: null, timeLeftMs: 0 });
      this.world.gifts?.clear();
      audio.countdown(true);
      this.updateScoreboard(true);
    });

    sock.on('FESTIVAL_REVEAL', (ev) => this.onReveal(ev.payload.matchId, ev.payload.result));

    sock.on('FESTIVAL_ROUND', (ev) => this.onFestivalRound(ev.payload));

    sock.on('VILLAGE_UPDATED', (ev) => {
      const { village, members } = ev.payload;
      const prof = S().profile;
      if (prof && prof.villageId === village.villageId) {
        set({ profile: { ...prof, village: { ...village } } });
      }
      const cur = S().village;
      if (cur && cur.villageId === village.villageId) {
        if (village.score > cur.score) S().toast(`${village.name} earned season points! (${village.score} total)`, 'party', '🏆');
        S().setMembers(members, { score: village.score, memberCount: village.memberCount, name: village.name, isPublic: village.isPublic });
        this.village = S().village;
        this.refreshCabins();
        for (const mem of members) this.avatars.setIdentity(mem.playerId, mem.name, mem.avatar);
      }
    });

    sock.on('GIFT_RECEIVED', (ev) => {
      const g = ev.payload.gift;
      S().addGiftIn(g);
      this.village = S().village;
      this.world.village?.kiosk.setGiftCount(Math.min(12, this.village?.giftsIn.length ?? 0));
      audio.chime(5);
      S().toast(`${g.fromName}${g.fromVillageName ? ` of ${g.fromVillageName}` : ''} sent ${KIOSK_GIFTS[g.itemId].emoji} ${KIOSK_GIFTS[g.itemId].name}!`, 'party', '🎁');
    });

    sock.on('EMOTE', (ev) => {
      if (ev.payload.playerId !== this.selfId) this.avatars.emote(ev.payload.playerId, ev.payload.emote);
    });

    sock.on('KICKED', () => {
      this.avatars.clear();
      this.currentRoom = null;
    });

    sock.on('ERROR', (ev) => {
      const { code, message } = ev.payload;
      if (ev.requestId && ev.requestId === this.joinRequestId) {
        this.joinRequestId = null;
        set({ traveling: false });
        audio.error();
        S().toast(message, 'error');
        if (this.currentRoom) this.desired = { roomId: this.currentRoom };
        else this.leaveRoom();
        return;
      }
      if (ev.requestId?.startsWith('dec')) set({ pendingSlot: null });
      if (code === 'UNAUTHORIZED') {
        void this.api.resume();
        return;
      }
      audio.error();
      S().toast(message, code === 'TOO_FAR' ? 'warn' : 'error');
    });
  }

  // ── Festival finale ──────────────────────────────────────────────────────
  private onReveal(matchId: string, result: MatchResult): void {
    const m = this.match;
    if (m && m.matchId === matchId) {
      this.match = { ...m, result, scores: result.scores, state: 'FINISHED' };
      set({ match: this.match, matchOver: true });
    }
    set({ reveal: { ...result, matchId } });
    if (this.revealShown.has(matchId)) return;
    this.revealShown.add(matchId);
    const clock = this.socket?.clock;
    const startPerf = clock ? clock.toPerf(result.revealAt) : performance.now();
    const delay = Math.max(0, startPerf - performance.now());
    const lateMs = performance.now() - startPerf;
    // Everyone sees the same seeded show, aligned to the server reveal time.
    if (lateMs < 9000) {
      this.world.fireworks.show(result.fireworksSeed, {
        center: new THREE.Vector3(ARENA_MAP.stage.x, 0, ARENA_MAP.stage.z - 6),
        radius: 22,
        durationMs: 10_000,
        startAtMs: startPerf,
        intensity: 1,
      });
    }
    if (this.revealTimer !== null) clearTimeout(this.revealTimer);
    this.revealTimer = window.setTimeout(() => {
      this.revealTimer = null;
      const mm = this.match;
      if (!mm || mm.matchId !== matchId || this.world.mode !== 'arena') return;
      const won = !!(mm && this.selfId && mm.roster && result.winnerIds.some((v) => mm.roster![v]?.includes(this.selfId!)));
      const names = result.winnerIds.map((v) => result.villageNames[v] ?? 'Village');
      set({ arenaBanner: result.winnerIds.length > 1 ? `It's a tie! ${names.join(' & ')} share the win` : `${names[0]} wins the Gift Hunt!` });
      audio.fanfare(won);
      this.updateScoreboard(true);
      if (mm && this.world.mode === 'arena') {
        const winners = new Set<string>();
        for (const v of result.winnerIds) for (const id of mm.roster?.[v] ?? []) winners.add(id);
        this.avatars.celebrate(winners);
        this.world.effects.confetti(new THREE.Vector3(this.local.x, 0, this.local.z), 9, 4500);
        this.cam.setFocus(new THREE.Vector3(0, 13, -14), { distance: 30, pitch: -0.18, yaw: 0 });
        if (this.celebrateTimer !== null) clearTimeout(this.celebrateTimer);
        this.celebrateTimer = window.setTimeout(() => {
          this.celebrateTimer = null;
          this.avatars.celebrate(null);
          if (S().room?.kind === 'arena') this.cam.setFocus(null);
        }, 7500);
      }
      if (this.resultsTimer !== null) clearTimeout(this.resultsTimer);
      this.resultsTimer = window.setTimeout(() => {
        this.resultsTimer = null;
        if (S().room?.kind === 'arena') set({ showResults: true, arenaBanner: null });
      }, 3200);
    }, delay);
  }

  private onFestivalRound(ev: FestivalRoundEvent): void {
    set({ festival: ev });
    if (!ev.winnerIds.length) return;
    const clock = this.socket?.clock;
    const startPerf = clock ? clock.toPerf(ev.revealAt) : performance.now();
    const mine = S().profile?.villageId;
    const won = !!mine && ev.winnerIds.includes(mine);
    window.setTimeout(
      () => {
        S().toast(`Festival round ${ev.roundId} champions: ${ev.winnerNames.join(' & ')}`, 'party', '🎆');
        if (won) audio.fanfare(true);
      },
      Math.max(0, startPerf - performance.now()),
    );
    if (this.world.mode === 'village' && S().phase === 'world') {
      this.world.fireworks.show(ev.seed, {
        center: new THREE.Vector3(0, 0, -12),
        radius: 16,
        durationMs: won ? 12_000 : 7000,
        startAtMs: startPerf,
        intensity: won ? 1 : 0.6,
      });
    }
  }

  // ── Per-frame ────────────────────────────────────────────────────────────
  private onFootstep = (e: AvatarEntity, side: 'L' | 'R', pos: THREE.Vector3): void => {
    this.world.effects.footprint(pos.x, pos.z, e.pose.dir, side);
    if (e.self) audio.footstep(0.8);
    else {
      const d = distance(pos.x, pos.z, this.local.x, this.local.z);
      if (d < 16) audio.footstep(0.45 * (1 - d / 16));
    }
  };

  private frame = (dt: number, elapsed: number): void => {
    const now = performance.now();
    const input = this.input;
    input.poll();
    const orbit = input.consumeOrbit();
    if (orbit.dx || orbit.dy) this.cam.orbit(orbit.dx, orbit.dy);
    if (orbit.zoom) this.cam.zoom(orbit.zoom);

    const inWorld = this.currentRoom !== null && this.selfId !== null && S().phase === 'world';
    if (inWorld) {
      this.local.update(dt, input.move.x, input.move.y, input.walkHeld, this.cam.basis());
      this.avatars.setLocal(this.selfId!, this.local.x, this.local.z, this.local.dir, this.local.speed);
      const sock = this.socket;
      // Each move carries when it was sampled, so others replay it on our timeline.
      if (sock?.isOpen) this.local.maybeSend(now, (a) => sock.send({ ...a, t: Math.round(sock.clock.now()) }));
      this.follow.set(this.local.x, 0, this.local.z);
    }

    this.avatars.update(dt, elapsed, this.socket ? this.socket.clock.now() : Date.now());
    this.cam.update(dt, this.follow);
    this.world.update(dt, elapsed, this.cam.hasFocus ? this.cam.target : this.follow, this.engine.camera);

    if (inWorld) {
      if (this.world.mode === 'village') this.villageFrame(now);
      else this.arenaFrame(now);
    }
    this.world.actors.updateMatrixWorld();
    this.tags.render(this.engine.camera, this.host.clientWidth, this.host.clientHeight);

    if (now - this.lastFps > 1500) {
      this.lastFps = now;
      set({ fps: this.engine.fps });
    }
  };

  private villageFrame(now: number): void {
    if (now - this.lastUi < 120) return;
    this.lastUi = now;
    const x = this.local.x;
    const z = this.local.z;
    const role = S().room?.role;
    const env = this.world.village;
    let prompt: GameState['prompt'] = null;
    const dTree = distance(x, z, VILLAGE_MAP.tree.x, VILLAGE_MAP.tree.z);
    const dPortal = distance(x, z, VILLAGE_MAP.portal.x, VILLAGE_MAP.portal.z);
    const dKiosk = distance(x, z, VILLAGE_MAP.kiosk.x, VILLAGE_MAP.kiosk.z);
    if (dPortal < VILLAGE_MAP.portal.triggerR + 2.4) prompt = 'portal';
    else if (dKiosk < VILLAGE_MAP.kiosk.interactR) prompt = 'kiosk';
    else if (dTree < DECORATE_RADIUS - 1) prompt = 'tree';
    if (prompt !== S().prompt) set({ prompt });
    env?.portal.setHighlight(prompt === 'portal');
    env?.kiosk.setHighlight(prompt === 'kiosk');

    // Walking through the portal opens the arena lobby.
    const inside = dPortal < VILLAGE_MAP.portal.triggerR;
    if (inside && !this.portalInside && !S().panel && role === 'member') this.openPanel('arena');
    this.portalInside = inside;

    const dFire = distance(x, z, VILLAGE_MAP.bonfire.x, VILLAGE_MAP.bonfire.z);
    audio.setAmbience(Math.max(0, 1 - dFire / 15), 0.55);
  }

  private arenaFrame(now: number): void {
    const m = this.match;
    if (!m || !this.selfId) return;
    const st = S();
    const serverNow = this.serverNow();
    const running = (m.state === 'COUNTDOWN' || m.state === 'ACTIVE') && m.startsAt !== null && m.endsAt !== null && !st.matchOver;
    if (running) {
      const startsAt = m.startsAt!;
      const endsAt = m.endsAt!;
      if (serverNow < startsAt) {
        const c = Math.ceil((startsAt - serverNow) / 1000);
        this.local.frozen = st.inRoster || st.room?.role === 'spectator';
        if (c !== this.lastCountdown) {
          this.lastCountdown = c;
          set({ countdown: c, timeLeftMs: m.config.durationMs });
          audio.countdown(false);
        }
      } else {
        if (this.lastCountdown !== 0) {
          this.lastCountdown = 0;
          set({ countdown: 0 });
          audio.countdown(true);
          window.setTimeout(() => {
            if (useGame.getState().countdown === 0) set({ countdown: null });
          }, 900);
          this.local.frozen = st.room?.role === 'spectator';
        }
        if (this.giftsShownFor !== m.matchId && m.gifts && this.world.gifts) {
          this.world.gifts.setGifts(
            m.gifts.map((g) => ({ giftId: g.giftId, x: g.x, z: g.z, claimed: !!g.claimedBy })),
            true,
          );
          this.giftsShownFor = m.matchId;
        }
        if (serverNow < endsAt) {
          if (st.inRoster) this.autoClaim(now, m);
          if (now - this.lastUi > 200) {
            this.lastUi = now;
            const left = Math.max(0, endsAt - serverNow);
            if (Math.ceil(left / 1000) !== Math.ceil((st.timeLeftMs ?? 0) / 1000)) set({ timeLeftMs: left });
          }
        } else if (!m.result && now > this.nextFinalizeAt && serverNow > endsAt + 1500) {
          // Fallback: any client may nudge finalization after the deadline.
          this.nextFinalizeAt = now + 3000;
          this.socket?.send({ action: 'finalize', matchId: m.matchId });
        }
      }
    }
    this.updateScoreboard();
    audio.setAmbience(0, 0.35);
  }

  private autoClaim(now: number, m: MatchSnapshot): void {
    if (!m.gifts || !this.socket?.isOpen) return;
    for (const g of m.gifts) {
      if (g.claimedBy) continue;
      const pend = this.pendingClaims.get(g.giftId);
      if (pend !== undefined && now - pend < 1200) continue;
      if (distance(this.local.x, this.local.z, g.x, g.z) > GIFT_CLAIM_RADIUS) continue;
      const pos = this.local.stampPosition();
      this.pendingClaims.set(g.giftId, now);
      this.socket.send({ action: 'claimGift', matchId: m.matchId, giftId: g.giftId, requestId: this.reqId('clm'), ...pos });
      this.world.gifts?.pulse(g.giftId);
      break; // one claim per frame keeps positions/seqs ordered
    }
  }

  /** Debug/QA hook (window.__snow) */
  debugState() {
    return {
      room: this.currentRoom,
      self: this.selfId,
      pos: { x: this.local.x, z: this.local.z, dir: this.local.dir },
      players: this.avatars.size,
      tier: this.engine.tier,
      fps: this.engine.fps,
      cpuMs: Math.round(this.engine.cpuMs * 10) / 10,
      pixelRatio: this.engine.renderer.getPixelRatio(),
      calls: this.engine.renderer.info.render.calls,
      triangles: this.engine.renderer.info.render.triangles,
      clockOffset: this.socket?.clock.offset,
      rtt: this.socket?.clock.rtt,
    };
  }
}

/** Yield so the loading screen can paint, without stalling in background tabs (no rAF there). */
function nextFrame(): Promise<void> {
  return new Promise((r) => {
    const t = setTimeout(r, 100);
    requestAnimationFrame(() => {
      clearTimeout(t);
      r();
    });
  });
}

export const controller = new Controller();
if (typeof window !== 'undefined') (window as unknown as { __snow: Controller }).__snow = controller;

// The controller is a stateful singleton (renderer, socket, booted world). A hot
// update to it or anything it imports would leave the UI holding a fresh,
// un-booted instance, so in dev we reload the page instead of hot-swapping.
if (import.meta.hot) {
  import.meta.hot.accept(() => window.location.reload());
}
