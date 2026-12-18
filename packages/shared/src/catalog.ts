/** Fixed catalogues: ornaments, avatars, emotes and kiosk gifts. IDs are part of the protocol. */

export const ORNAMENT_IDS = [
  'bauble-red',
  'bauble-gold',
  'bauble-ice',
  'star',
  'candy-cane',
  'snowflake',
  'bell',
  'gingerbread',
  'heart',
  'pinecone',
  'icicle',
  'lantern',
  'diya',
  'marigold',
] as const;
export type OrnamentId = (typeof ORNAMENT_IDS)[number];

export type OrnamentKind =
  | 'bauble'
  | 'star'
  | 'cane'
  | 'snowflake'
  | 'bell'
  | 'gingerbread'
  | 'heart'
  | 'pinecone'
  | 'icicle'
  | 'lantern'
  | 'diya'
  | 'marigold';

export interface OrnamentDef {
  id: OrnamentId;
  name: string;
  kind: OrnamentKind;
  /** Primary colour (sRGB hex). */
  color: string;
  /** Secondary/accent colour (sRGB hex). */
  accent: string;
  /** Whether it emits light (glows with bloom). */
  glow: boolean;
  emoji: string;
}

export const ORNAMENTS: readonly OrnamentDef[] = [
  { id: 'bauble-red', name: 'Ruby Bauble', kind: 'bauble', color: '#d7263d', accent: '#f6c453', glow: false, emoji: '🔴' },
  { id: 'bauble-gold', name: 'Gold Bauble', kind: 'bauble', color: '#f2b632', accent: '#fff1c1', glow: false, emoji: '🟡' },
  { id: 'bauble-ice', name: 'Frost Bauble', kind: 'bauble', color: '#7fd3ff', accent: '#ffffff', glow: false, emoji: '🔵' },
  { id: 'star', name: 'Little Star', kind: 'star', color: '#ffd65a', accent: '#fff6d0', glow: true, emoji: '⭐' },
  { id: 'candy-cane', name: 'Candy Cane', kind: 'cane', color: '#ff3b5c', accent: '#ffffff', glow: false, emoji: '🍬' },
  { id: 'snowflake', name: 'Snowflake', kind: 'snowflake', color: '#e8f6ff', accent: '#9fdcff', glow: true, emoji: '❄️' },
  { id: 'bell', name: 'Silver Bell', kind: 'bell', color: '#c9d2dc', accent: '#d7263d', glow: false, emoji: '🔔' },
  { id: 'gingerbread', name: 'Gingerbread', kind: 'gingerbread', color: '#b5651d', accent: '#ffffff', glow: false, emoji: '🍪' },
  { id: 'heart', name: 'Felt Heart', kind: 'heart', color: '#ff5c8a', accent: '#ffffff', glow: false, emoji: '❤️' },
  { id: 'pinecone', name: 'Pinecone', kind: 'pinecone', color: '#7a4b2a', accent: '#f4f8ff', glow: false, emoji: '🌰' },
  { id: 'icicle', name: 'Glass Icicle', kind: 'icicle', color: '#bfeaff', accent: '#ffffff', glow: true, emoji: '🧊' },
  { id: 'lantern', name: 'Mini Lantern', kind: 'lantern', color: '#ffb347', accent: '#7a3b12', glow: true, emoji: '🏮' },
  // A small Indian touch: a hanging clay lamp (colour = flame, accent = clay) and a marigold (genda phool) string.
  { id: 'diya', name: 'Clay Diya', kind: 'diya', color: '#ffa63d', accent: '#b5532a', glow: true, emoji: '🪔' },
  { id: 'marigold', name: 'Marigold String', kind: 'marigold', color: '#ff8c00', accent: '#ffc21a', glow: false, emoji: '🌼' },
];

export const ORNAMENT_BY_ID: Readonly<Record<OrnamentId, OrnamentDef>> = Object.fromEntries(
  ORNAMENTS.map((o) => [o.id, o]),
) as Record<OrnamentId, OrnamentDef>;

export const AVATAR_IDS = ['cocoa', 'pine', 'frost', 'ember', 'plum', 'aurora', 'cranberry', 'midnight'] as const;
export type AvatarId = (typeof AVATAR_IDS)[number];

export type HatKind = 'beanie' | 'earflap' | 'earmuffs' | 'santa' | 'antlers' | 'tophat';

export interface AvatarPreset {
  id: AvatarId;
  name: string;
  /** Parka body colour. */
  parka: string;
  /** Parka trim/fur colour. */
  trim: string;
  hat: HatKind;
  hatColor: string;
  scarf: string;
  mittens: string;
  boots: string;
  pants: string;
  skin: string;
  hair: string;
}

export const AVATARS: readonly AvatarPreset[] = [
  { id: 'cocoa', name: 'Cocoa', parka: '#c0392b', trim: '#f5efe6', hat: 'beanie', hatColor: '#2e86de', scarf: '#f6c453', mittens: '#2e86de', boots: '#3b2a20', pants: '#2c3e50', skin: '#f1c27d', hair: '#4a2c17' },
  { id: 'pine', name: 'Pine', parka: '#1e8449', trim: '#f5efe6', hat: 'earflap', hatColor: '#c0392b', scarf: '#f5efe6', mittens: '#c0392b', boots: '#2b2b2b', pants: '#34495e', skin: '#c68642', hair: '#1b1b1b' },
  { id: 'frost', name: 'Frost', parka: '#5dade2', trim: '#ffffff', hat: 'earmuffs', hatColor: '#ff7eb6', scarf: '#ff7eb6', mittens: '#ffffff', boots: '#5d4037', pants: '#1f3a5f', skin: '#ffdbac', hair: '#e8c07d' },
  { id: 'ember', name: 'Ember', parka: '#e67e22', trim: '#3b2a20', hat: 'beanie', hatColor: '#f5efe6', scarf: '#8e44ad', mittens: '#8e44ad', boots: '#3b2a20', pants: '#3d3d3d', skin: '#8d5524', hair: '#140d08' },
  { id: 'plum', name: 'Plum', parka: '#8e44ad', trim: '#f5efe6', hat: 'santa', hatColor: '#d7263d', scarf: '#2ecc71', mittens: '#2ecc71', boots: '#2b2b2b', pants: '#2c2c54', skin: '#e0ac69', hair: '#5a3825' },
  { id: 'aurora', name: 'Aurora', parka: '#16a085', trim: '#f5efe6', hat: 'antlers', hatColor: '#8b5a2b', scarf: '#f1c40f', mittens: '#f1c40f', boots: '#4e342e', pants: '#263238', skin: '#f3d1b5', hair: '#b5651d' },
  { id: 'cranberry', name: 'Cranberry', parka: '#9b1b30', trim: '#ffffff', hat: 'tophat', hatColor: '#1c1c1c', scarf: '#ffffff', mittens: '#1c1c1c', boots: '#1c1c1c', pants: '#3b3b3b', skin: '#c68642', hair: '#2b1a10' },
  { id: 'midnight', name: 'Midnight', parka: '#2c3e78', trim: '#cfd8ff', hat: 'beanie', hatColor: '#f6c453', scarf: '#e74c3c', mittens: '#f6c453', boots: '#212121', pants: '#1a1a2e', skin: '#ffe0bd', hair: '#d9d9d9' },
];

export const AVATAR_BY_ID: Readonly<Record<AvatarId, AvatarPreset>> = Object.fromEntries(
  AVATARS.map((a) => [a.id, a]),
) as Record<AvatarId, AvatarPreset>;

export const EMOTE_IDS = ['wave', 'cheer', 'dance', 'love', 'laugh', 'snow'] as const;
export type EmoteId = (typeof EMOTE_IDS)[number];
export const EMOTES: Readonly<Record<EmoteId, { label: string; emoji: string; key: string }>> = {
  wave: { label: 'Wave', emoji: '👋', key: '1' },
  cheer: { label: 'Cheer', emoji: '🎉', key: '2' },
  dance: { label: 'Dance', emoji: '💃', key: '3' },
  love: { label: 'Love', emoji: '❤️', key: '4' },
  laugh: { label: 'Laugh', emoji: '😂', key: '5' },
  snow: { label: 'Brrr!', emoji: '🥶', key: '6' },
};

export const KIOSK_GIFT_IDS = ['cocoa', 'cookies', 'mittens', 'snowglobe', 'lantern', 'scarf'] as const;
export type KioskGiftId = (typeof KIOSK_GIFT_IDS)[number];
export const KIOSK_GIFTS: Readonly<Record<KioskGiftId, { name: string; emoji: string; color: string }>> = {
  cocoa: { name: 'Hot Cocoa', emoji: '☕', color: '#8b4a2b' },
  cookies: { name: 'Gingerbread Cookies', emoji: '🍪', color: '#c98a3c' },
  mittens: { name: 'Cozy Mittens', emoji: '🧤', color: '#d7263d' },
  snowglobe: { name: 'Snow Globe', emoji: '🔮', color: '#7fd3ff' },
  lantern: { name: 'Paper Lantern', emoji: '🏮', color: '#ff8c42' },
  scarf: { name: 'Knitted Scarf', emoji: '🧣', color: '#2ecc71' },
};

/** Team colours in the arena: side A (index 0) and side B (index 1). */
export const TEAM_COLORS = ['#ff4d6d', '#38b6ff'] as const;
