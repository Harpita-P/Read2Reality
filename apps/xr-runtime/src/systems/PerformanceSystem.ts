// PerformanceSystem — frame-rate monitoring (Requirement 2.5).
//
// Verified delta unit: SECONDS. Evidence (installed packages):
//   - elics/lib/system.d.ts: `update(delta: number, time: number): void`
//   - @iwsdk/core/dist/init/world-initializer.js: `const delta = timer.getDelta();
//     ... world.update(delta, elapsedTime)` — THREE.Timer.getDelta() returns seconds.
// Hence fps = 1 / delta.
import { createSystem } from '@iwsdk/core';

export const TARGET_FPS = 72;
export const WARN_FPS_THRESHOLD = 36;
export const SUSTAINED_MS = 200;
export const WARN_MESSAGE = '[WonderPages] Frame rate below 36 fps for >200 ms';

export interface FrameRateMonitorState {
  /** Accumulated time (ms) of the current continuous slow-frame episode. */
  slowMs: number;
  /** True once a warning has been emitted for the current episode. */
  warned: boolean;
}

export interface FrameRateMonitor {
  tick(deltaSeconds: number): void;
  readonly state: Readonly<FrameRateMonitorState>;
}

/**
 * Pure frame-rate monitor. Sustained time is measured by accumulating frame
 * deltas rather than wall-clock performance.now(), so behavior is
 * deterministic and unit-testable (and unaffected by tab throttling/pauses).
 */
export function createFrameRateMonitor(options?: {
  warn?: (msg: string) => void;
}): FrameRateMonitor {
  const state: FrameRateMonitorState = { slowMs: 0, warned: false };
  const warn = (msg: string) =>
    (options?.warn ?? ((m: string) => console.warn(m)))(msg);

  return {
    state,
    tick(deltaSeconds: number): void {
      if (!Number.isFinite(deltaSeconds) || deltaSeconds <= 0) return;
      const fps = 1 / deltaSeconds;
      if (fps >= WARN_FPS_THRESHOLD) {
        state.slowMs = 0;
        state.warned = false;
        return;
      }
      state.slowMs += deltaSeconds * 1000;
      if (!state.warned && state.slowMs > SUSTAINED_MS) {
        state.warned = true;
        warn(WARN_MESSAGE);
      }
    },
  };
}

export class PerformanceSystem extends createSystem({}) {
  private monitor = createFrameRateMonitor();

  update(delta: number, _time: number): void {
    this.monitor.tick(delta);
  }
}
