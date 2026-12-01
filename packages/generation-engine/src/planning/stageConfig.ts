// Default virtual stage. Pure constant; local-floor space, user at the origin facing -z.
import type { StageConfig } from '@wonderpages/shared';

const ANCHOR_SPACING_METERS = 0.25;

/**
 * The reach box mirrors the existing test scene's comfort box (apps/xr-runtime testScene):
 * entities 0.3-0.8 m in front of the user (z in [-0.8, -0.3]) and no higher than 1.4 m.
 * Anchors sit inside that box: a back row at z = -0.65 and a front row at z = -0.45.
 */
export const DEFAULT_STAGE_CONFIG: StageConfig = {
  surfaceHeightMeters: 0.9,
  originFacing: 'z-negative',
  anchorSpacingMeters: ANCHOR_SPACING_METERS,
  anchors: {
    left: { x: -2 * ANCHOR_SPACING_METERS, z: -0.65 },
    center: { x: 0, z: -0.65 },
    right: { x: 2 * ANCHOR_SPACING_METERS, z: -0.65 },
    'front-left': { x: -1 * ANCHOR_SPACING_METERS, z: -0.45 },
    'front-center': { x: 0, z: -0.45 },
    'front-right': { x: 1 * ANCHOR_SPACING_METERS, z: -0.45 },
  },
  reachBox: { minX: -0.7, maxX: 0.7, minZ: -0.8, maxZ: -0.3, maxHeightMeters: 1.4 },
  footprintAspectRatio: 0.6,
};
