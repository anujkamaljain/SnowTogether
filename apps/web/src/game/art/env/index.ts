/** Procedural environment art (sky, ground, forest, buildings, props, village + arena composers). */
export { type SkyHandle, createSky, createEnvironmentTexture } from './sky';
export { type SnowfallHandle, createSnowfall } from './snowfall';
export {
  type ArenaGroundHandle,
  arenaGroundHeight,
  createArenaGround,
  createVillageGround,
  villageGroundHeight,
} from './ground';
export { type ForestOptions, createForest } from './forest';
export { type CabinHandle, createCabin } from './cabin';
export { type BonfireHandle, createBonfire, createLogBench, logBenchGeometry } from './bonfire';
export { type KioskHandle, createKiosk } from './kiosk';
export { type PortalHandle, createPortal } from './portal';
export {
  type PoolSpec,
  type PropKit,
  type StringLightOptions,
  type StringLightParts,
  FESTIVE_BULBS,
  GIFT_PAPERS,
  GIFT_RIBBONS,
  candyCaneGeometry,
  createBanner,
  createCandyCanePillar,
  createFence,
  createGiftPile,
  createIceBlock,
  createLampPost,
  createRock,
  createSled,
  createSnowFort,
  createSnowman,
  createStringLights,
  fenceGeometry,
  giftPileGeometry,
  lampPostKit,
  rockGeometry,
  sledGeometry,
  snowFortGeometry,
  snowmanGeometry,
  stringLightParts,
} from './props';
export { type VillageEnvHandle, buildVillageEnvironment } from './village';
export { type ArenaEnvHandle, type ScoreboardData, type ScoreboardTeam, buildArenaEnvironment } from './arena';
export { updatePointScale } from './util';
