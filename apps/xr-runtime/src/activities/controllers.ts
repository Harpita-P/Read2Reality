// The category -> controller map. Categories without an entry (unknown or legacy) fall back to the
// "Coming soon" controller so the runner still works end to end.
import type { ActivityCategory } from '@wonderpages/shared';
import { createColorController } from './ColorController';
import { createListenController } from './ListenController';
import { createSpatialController } from './SpatialController';
import { createWordController } from './WordController';
import type { ControllerFactory } from './types';

export const defaultControllerFactories: Partial<Record<ActivityCategory, ControllerFactory>> = {
  'spatial-placement': createSpatialController,
  'sound-association': createListenController,
  'word-building': createWordController,
  'color-and-paint': createColorController,
};
