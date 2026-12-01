// StageMotion: gentle scale-only entrance (400 ms) and exit (200 ms), no idle
// animation. Ticked by StageMotionSystem every frame (delta in SECONDS, same
// unit as the other systems).
//
// Extension point: a tween is any `MotionTween`; `play()` runs it on an
// "instance root" Object3D. Future animation can add tweens (or a different
// scheduler) without touching SentenceStage. Nothing but scale is implemented.
import { createSystem } from '@iwsdk/core';
import type { Object3D } from 'three';

export const SCALE_IN_MS = 400;
export const SCALE_OUT_MS = 200;
/** Scale never reaches exactly 0, which would make the object's matrix singular. */
const MIN_SCALE = 1e-4;

export interface MotionTween {
  /** Advances by `deltaMs`. Returns true when finished. */
  step(deltaMs: number): boolean;
  /** Jumps to the end state (used on cancel and reduced motion). */
  finish(): void;
}

export interface StageMotionOptions {
  /** Skip all tweens: objects jump straight to their end state. */
  reducedMotion?: boolean;
}

export const easeOutCubic = (t: number): number => 1 - Math.pow(1 - t, 3);
export const easeInCubic = (t: number): number => t * t * t;

interface Running {
  object: Object3D;
  tween: MotionTween;
  resolve: () => void;
}

export class StageMotion {
  reducedMotion: boolean;
  private running: Running[] = [];

  constructor(options: StageMotionOptions = {}) {
    this.reducedMotion = options.reducedMotion ?? false;
  }

  get activeCount(): number {
    return this.running.length;
  }

  /** Runs a custom tween on an instance root. Resolves when it finishes or is cancelled. */
  play(object: Object3D, tween: MotionTween): Promise<void> {
    this.cancel(object);
    if (this.reducedMotion) {
      tween.finish();
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      this.running.push({ object, tween, resolve });
    });
  }

  /** Scales from ~0 to the object's current scale. */
  scaleIn(object: Object3D, durationMs: number = SCALE_IN_MS): Promise<void> {
    return this.play(object, scaleTween(object, MIN_SCALE, 1, durationMs, easeOutCubic));
  }

  /** Scales from the current scale to ~0, ; the caller removes the object afterwards. */
  scaleOut(object: Object3D, durationMs: number = SCALE_OUT_MS): Promise<void> {
    return this.play(object, scaleTween(object, 1, MIN_SCALE, durationMs, easeInCubic));
  }

  /** Stops tweens on `object`, jumping them to the end state, and resolves their promises. */
  cancel(object: Object3D): void {
    const keep: Running[] = [];
    for (const r of this.running) {
      if (r.object === object) {
        r.tween.finish();
        r.resolve();
      } else keep.push(r);
    }
    this.running = keep;
  }

  /** Advances all tweens. `deltaSeconds` is the frame delta. */
  update(deltaSeconds: number): void {
    if (this.running.length === 0) return;
    const deltaMs = Math.max(0, deltaSeconds) * 1000;
    const keep: Running[] = [];
    for (const r of this.running) {
      if (r.tween.step(deltaMs)) r.resolve();
      else keep.push(r);
    }
    this.running = keep;
  }

  /** Finishes everything immediately (teardown). */
  dispose(): void {
    for (const r of this.running) {
      r.tween.finish();
      r.resolve();
    }
    this.running = [];
  }
}

/**
 * Scales `object` by a factor from `from` to `to` relative to the scale it has
 * when the tween is created.
 */
function scaleTween(
  object: Object3D,
  from: number,
  to: number,
  durationMs: number,
  ease: (t: number) => number,
): MotionTween {
  const base = object.scale.clone();
  let elapsed = 0;
  const apply = (factor: number) => object.scale.set(base.x * factor, base.y * factor, base.z * factor);
  apply(from);
  return {
    step(deltaMs) {
      elapsed += deltaMs;
      const t = durationMs <= 0 ? 1 : Math.min(1, elapsed / durationMs);
      apply(from + (to - from) * ease(t));
      return t >= 1;
    },
    finish() {
      apply(to);
    },
  };
}

let activeMotion: StageMotion | undefined;

/** Sets (or clears with undefined) the motion scheduler that StageMotionSystem ticks. */
export function setActiveStageMotion(motion: StageMotion | undefined): void {
  activeMotion = motion;
}

/** Ticks the active StageMotion every frame. Register with `world.registerSystem`. */
export class StageMotionSystem extends createSystem({}) {
  update(delta: number): void {
    activeMotion?.update(delta);
  }
}
