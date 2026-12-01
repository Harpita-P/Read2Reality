// Per-frame hook for the experience wiring (loading dots, one-time head anchoring).
// Same pattern as StageMotionSystem: a module-level callback ticked by an ECS system, so the
// wiring code stays free of IWSDK system classes and is easy to replace in tests.
import { createSystem } from '@iwsdk/core';

let activeTick: ((deltaSeconds: number) => void) | undefined;

/** Sets (or clears with undefined) the callback ticked every frame. Delta is in SECONDS. */
export function setExperienceTick(tick: ((deltaSeconds: number) => void) | undefined): void {
  activeTick = tick;
}

/** Register with `world.registerSystem(ExperienceTickSystem)`. */
export class ExperienceTickSystem extends createSystem({}) {
  update(delta: number): void {
    activeTick?.(delta);
  }
}
