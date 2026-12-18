/** UI-facing state (Zustand). The 3D engine owns per-frame state; this holds what React renders. */
import { create } from 'zustand';
import type {
  AvatarId,
  FestivalRoundEvent,
  MatchResult,
  MatchSnapshot,
  OrnamentId,
  PresenceRole,
  ProfileState,
  RoomKind,
  SlotState,
  VillageState,
  MemberState,
  GiftInState,
} from '@snowtogether/shared';
import type { QualityTier } from '../game/art/common';
import type { SocketStatus } from '../net/socket';

export type Phase = 'boot' | 'landing' | 'world' | 'fatal';
export type Panel = null | 'decorate' | 'arena' | 'kiosk' | 'leaderboard' | 'explore' | 'settings' | 'invite' | 'help';
export type PromptKind = 'tree' | 'portal' | 'kiosk' | null;

export interface Toast {
  id: number;
  text: string;
  tone: 'info' | 'good' | 'warn' | 'error' | 'party';
  icon?: string;
}

export interface RoomInfo {
  roomId: string;
  kind: RoomKind;
  role: PresenceRole;
}

export interface OnlinePlayer {
  playerId: string;
  name: string;
  avatar: AvatarId;
  villageId: string | null;
  role: PresenceRole;
}

export interface Popup {
  id: number;
  text: string;
  x: number;
  y: number;
  color: string;
}

export interface GameState {
  phase: Phase;
  loadingText: string;
  profile: ProfileState | null;
  socket: SocketStatus;
  room: RoomInfo | null;
  village: VillageState | null;
  match: MatchSnapshot | null;
  online: Record<string, OnlinePlayer>;
  prompt: PromptKind;
  panel: Panel;
  selectedSlot: number | null;
  pendingSlot: number | null;
  toasts: Toast[];
  reveal: (MatchResult & { matchId: string }) | null;
  showResults: boolean;
  festival: FestivalRoundEvent | null;
  ornamentIcons: Partial<Record<OrnamentId, string>>;
  quality: 'auto' | QualityTier;
  resolvedTier: QualityTier;
  muted: boolean;
  musicOn: boolean;
  fps: number;
  isTouch: boolean;
  countdown: number | null;
  timeLeftMs: number | null;
  arenaBanner: string | null;
  /** fading between rooms */
  traveling: boolean;
  /** player is in the current match roster */
  inRoster: boolean;
  /** match gift hunt finished on this client (time up / all found) */
  matchOver: boolean;

  set: (patch: Partial<GameState>) => void;
  toast: (text: string, tone?: Toast['tone'], icon?: string) => void;
  dismissToast: (id: number) => void;
  setSlot: (slot: SlotState, ornamentCount: number) => void;
  setMembers: (members: MemberState[], patch?: Partial<VillageState>) => void;
  addGiftIn: (g: GiftInState) => void;
}

let toastId = 1;

const prefs = (() => {
  try {
    return JSON.parse(localStorage.getItem('snowtogether:prefs') ?? '{}') as { quality?: GameState['quality']; muted?: boolean; musicOn?: boolean };
  } catch {
    return {};
  }
})();

export function savePrefs(p: { quality?: GameState['quality']; muted?: boolean; musicOn?: boolean }) {
  try {
    const cur = JSON.parse(localStorage.getItem('snowtogether:prefs') ?? '{}');
    localStorage.setItem('snowtogether:prefs', JSON.stringify({ ...cur, ...p }));
  } catch {
    /* ignore */
  }
}

export const useGame = create<GameState>((set, get) => ({
  phase: 'boot',
  loadingText: 'Warming up the cocoa…',
  profile: null,
  socket: 'idle',
  room: null,
  village: null,
  match: null,
  online: {},
  prompt: null,
  panel: null,
  selectedSlot: null,
  pendingSlot: null,
  toasts: [],
  reveal: null,
  showResults: false,
  festival: null,
  ornamentIcons: {},
  quality: prefs.quality ?? 'auto',
  resolvedTier: 'medium',
  muted: prefs.muted ?? false,
  musicOn: prefs.musicOn ?? true,
  fps: 0,
  isTouch: typeof window !== 'undefined' && (matchMedia('(pointer: coarse)').matches || 'ontouchstart' in window),
  countdown: null,
  timeLeftMs: null,
  arenaBanner: null,
  traveling: false,
  inRoster: false,
  matchOver: false,

  set: (patch) => set(patch),
  toast: (text, tone = 'info', icon) => {
    const id = toastId++;
    set({ toasts: [...get().toasts.slice(-3), { id, text, tone, icon }] });
    setTimeout(() => get().dismissToast(id), tone === 'error' ? 5200 : 3800);
  },
  dismissToast: (id) => set({ toasts: get().toasts.filter((t) => t.id !== id) }),
  setSlot: (slot, ornamentCount) => {
    const v = get().village;
    if (!v) return;
    const cur = v.slots[slot.slotId];
    if (cur && cur.version > slot.version) return;
    const slots = v.slots.slice();
    slots[slot.slotId] = slot;
    set({ village: { ...v, slots, ornamentCount } });
  },
  setMembers: (members, patch) => {
    const v = get().village;
    if (!v) return;
    set({ village: { ...v, ...patch, members } });
  },
  addGiftIn: (g) => {
    const v = get().village;
    if (!v) return;
    set({ village: { ...v, giftsIn: [g, ...v.giftsIn].slice(0, 16) } });
  },
}));
