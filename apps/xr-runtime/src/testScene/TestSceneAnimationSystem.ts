// TEMPORARY MILESTONE FIXTURE (not book content): per-frame tick for the test
// scene's visual effects. Runs every render frame (also outside an XR session).
import { createSystem } from '@iwsdk/core';

let tick: ((delta: number) => void) | undefined;

/** Set (or clear with undefined) the per-frame callback. */
export function setTestSceneTick(fn: ((delta: number) => void) | undefined): void {
  tick = fn;
}

export class TestSceneAnimationSystem extends createSystem({}) {
  update(delta: number): void {
    tick?.(delta);
  }
}
