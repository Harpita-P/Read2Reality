import { describe, expect, it } from 'vitest';
import { slotOffset, stepActive, offsetAt, SWIPE_DIRECTION_MAP } from './carousel';
import { classifySwipe, type SwipeSample } from './swipe';

const line = (dx: number, ms: number, dy = 0, n = 8): SwipeSample[] =>
  Array.from({ length: n }, (_, i) => ({ t: (i * ms) / (n - 1), x: (i * dx) / (n - 1), y: (i * dy) / (n - 1), z: 0 }));

describe('classifySwipe', () => {
  it('detects a fast lateral movement in both directions', () => {
    expect(classifySwipe(line(-0.3, 250))).toBe('left');
    expect(classifySwipe(line(0.3, 250))).toBe('right');
  });
  it('rejects too slow, too short and diagonal movements', () => {
    expect(classifySwipe(line(0.3, 700))).toBeUndefined(); // 0.43 m/s
    expect(classifySwipe(line(0.1, 150))).toBeUndefined(); // short
    expect(classifySwipe(line(0.3, 250, 0.25))).toBeUndefined(); // diagonal
  });
});

describe('carousel maths', () => {
  it('wraps slots and steps in both directions', () => {
    expect([0, 1, 2].map((p) => slotOffset(p, 0, 3))).toEqual([0, 1, -1]);
    expect([0, 1, 2].map((p) => slotOffset(p, 2, 3))).toEqual([1, -1, 0]);
    expect(stepActive(2, 'next', 3)).toBe(0);
    expect(stepActive(0, 'previous', 3)).toBe(2);
    expect(SWIPE_DIRECTION_MAP.left).toBe('next');
  });
  it('a wrapping pair leaves outward and re-enters from the other side', () => {
    expect(offsetAt(-1, 1, 0)).toBe(-1);
    expect(offsetAt(-1, 1, 0.499)).toBeCloseTo(-2, 2);
    expect(offsetAt(-1, 1, 0.5)).toBe(2);
    expect(offsetAt(-1, 1, 1)).toBe(1);
    expect(offsetAt(0, -1, 0.5)).toBe(-0.5);
  });
});
