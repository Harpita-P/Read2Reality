// Pure swipe classification from timed hand-position samples (stage-local metres, milliseconds).
// A swipe is a quick, mostly lateral movement: far enough, fast enough, and not a diagonal or a
// reach forward. Whether the hand is in the swipe zone, grabbing, pinching or near something
// pokeable is decided by the caller, which simply does not feed samples then.

export interface SwipeSample {
  /** Milliseconds on any monotonic clock. */
  t: number;
  x: number;
  y: number;
  z: number;
}

export interface SwipeThresholds {
  /** Lateral travel (m) needed inside the window. */
  minDistance: number;
  /** Time window (ms) the travel must happen in. */
  windowMs: number;
  /** Average horizontal speed (m/s) over the travel. */
  minSpeed: number;
  /** |dx| must exceed this multiple of the vertical and depth travel. */
  lateralDominance: number;
}

export const SWIPE_THRESHOLDS: SwipeThresholds = {
  minDistance: 0.18,
  windowMs: 350,
  minSpeed: 0.6,
  lateralDominance: 1.8,
};

/** Cool-down after a swipe fires. */
export const SWIPE_COOLDOWN_MS = 600;

/**
 * `samples` are ordered oldest first. Looks at the newest sample against every older sample inside the
 * window and takes the one with the largest lateral travel. Returns the swipe direction in stage-local
 * x ('right' = towards +x), or undefined.
 */
export function classifySwipe(
  samples: readonly SwipeSample[],
  thresholds: SwipeThresholds = SWIPE_THRESHOLDS,
): 'left' | 'right' | undefined {
  const last = samples[samples.length - 1];
  if (!last) return undefined;
  let best: { dx: number; dt: number } | undefined;
  for (let i = samples.length - 2; i >= 0; i--) {
    const s = samples[i]!;
    const dt = last.t - s.t;
    if (dt > thresholds.windowMs) break;
    if (dt <= 0) continue;
    const dx = last.x - s.x;
    const dy = Math.abs(last.y - s.y);
    const dz = Math.abs(last.z - s.z);
    const adx = Math.abs(dx);
    if (adx < thresholds.minDistance) continue;
    if (adx < thresholds.lateralDominance * Math.max(dy, dz)) continue;
    if ((adx / dt) * 1000 < thresholds.minSpeed) continue;
    if (!best || adx > Math.abs(best.dx)) best = { dx, dt };
  }
  if (!best) return undefined;
  return best.dx < 0 ? 'left' : 'right';
}
