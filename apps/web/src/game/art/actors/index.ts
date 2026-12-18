/**
 * Procedural characters & festival FX for SnowTogether.
 * Every factory returns an ArtHandle ({ object, update?(dt, elapsed), dispose?() }).
 */
export { createAvatar, disposeAvatarCache } from './avatar';
export type { AvatarHandle } from './avatar';
export { createOrnament, renderOrnamentIcons, disposeOrnamentCache } from './ornaments';
export { createChristmasTree } from './christmasTree';
export type { ChristmasTreeHandle } from './christmasTree';
export { createGiftField, createWrappedGift } from './gifts';
export type { GiftFieldHandle } from './gifts';
export { createFireworks } from './fireworks';
export type { FireworksHandle, FireworksShowOptions } from './fireworks';
export { createEffects } from './effects';
export type { EffectsHandle } from './effects';
export { disposeKitTextures } from './kit';
