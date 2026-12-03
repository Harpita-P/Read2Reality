import { describe, expect, it } from 'vitest';
import { computeFraming, fits, type Bounds } from './framing';

const bounds: Bounds = { min: [-0.9, 0, -1.4], max: [0.9, 1.6, -0.3] };

describe('computeFraming', () => {
  it('keeps every corner in view with a margin at several aspect ratios', () => {
    for (const aspect of [16 / 9, 1, 9 / 16, 4 / 3]) {
      const f = computeFraming(bounds, 50, aspect, 0.14);
      expect(fits(bounds, f, 50, aspect)).toBe(true);
      // The margin is real: the same view with a 14% smaller field of view would clip something.
      expect(fits(bounds, f, 50 / 1.14 - 1, aspect)).toBe(false);
    }
  });
  it('backs off further for a narrower viewport and for more content', () => {
    const wide = computeFraming(bounds, 50, 16 / 9).distance;
    const tall = computeFraming(bounds, 50, 9 / 16).distance;
    expect(tall).toBeGreaterThan(wide);
    const big: Bounds = { min: [-2, 0, -2], max: [2, 2, 0] };
    expect(computeFraming(big, 50, 16 / 9).distance).toBeGreaterThan(wide);
  });
  it('looks at the centre of the bounds and survives a degenerate box', () => {
    const f = computeFraming(bounds, 50, 1.6);
    expect(f.target).toEqual([0, 0.8, -0.85]);
    const flat = computeFraming({ min: [0, 0, 0], max: [0, 0, 0] }, 50, 1.6);
    expect(Number.isFinite(flat.distance) && flat.distance > 0).toBe(true);
    expect(flat.position.every(Number.isFinite)).toBe(true);
  });
});
