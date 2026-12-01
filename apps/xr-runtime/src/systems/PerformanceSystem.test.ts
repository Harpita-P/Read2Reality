import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  createFrameRateMonitor,
  TARGET_FPS,
  WARN_FPS_THRESHOLD,
  SUSTAINED_MS,
  WARN_MESSAGE,
} from './PerformanceSystem';

// Requirement 2.5. Deltas are in SECONDS.
function setup() {
  const warn = vi.fn();
  const monitor = createFrameRateMonitor({ warn });
  return { warn, monitor };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('createFrameRateMonitor', () => {
  it('does not warn at 72 fps or exactly 36 fps (boundary is not slow)', () => {
    const a = setup();
    for (let i = 0; i < 100; i++) a.monitor.tick(1 / 72);
    expect(a.warn).not.toHaveBeenCalled();

    const b = setup();
    for (let i = 0; i < 100; i++) b.monitor.tick(1 / 36);
    expect(b.warn).not.toHaveBeenCalled();
    expect(b.monitor.state.slowMs).toBe(0);
  });

  it('does not warn before 200 ms of cumulative slow time, warns after', () => {
    const a = setup();
    for (let i = 0; i < 3; i++) a.monitor.tick(0.05); // 150 ms at 20 fps
    expect(a.warn).not.toHaveBeenCalled();

    const b = setup();
    for (let i = 0; i < 10; i++) b.monitor.tick(0.05); // 500 ms
    expect(b.warn).toHaveBeenCalledTimes(1);
  });

  it('boundary: exactly 200 ms does not warn; exceeding it does (slowMs > 200)', () => {
    const { warn, monitor } = setup();
    monitor.tick(0.2); // 5 fps, 200 ms exactly
    expect(monitor.state.slowMs).toBe(200);
    expect(warn).not.toHaveBeenCalled();
    monitor.tick(0.05); // still slow (20 fps): 250 ms > 200
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('warns exactly once per episode with the expected message', () => {
    const { warn, monitor } = setup();
    for (let i = 0; i < 100; i++) monitor.tick(0.05);
    expect(warn).toHaveBeenCalledTimes(1);
    const msg = warn.mock.calls[0][0] as string;
    expect(msg).toContain('36 fps');
    expect(msg).toContain('200 ms');
    expect(msg).toBe(WARN_MESSAGE);
  });

  it('a good frame resets state and a new episode warns again', () => {
    const { warn, monitor } = setup();
    for (let i = 0; i < 10; i++) monitor.tick(0.05);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(monitor.state.warned).toBe(true);

    monitor.tick(1 / 72);
    expect(monitor.state.slowMs).toBe(0);
    expect(monitor.state.warned).toBe(false);

    for (let i = 0; i < 10; i++) monitor.tick(0.05);
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it('intermittent drops interrupted by a good frame never accumulate', () => {
    const { warn, monitor } = setup();
    for (let i = 0; i < 50; i++) {
      monitor.tick(0.05);
      monitor.tick(0.05);
      monitor.tick(0.05); // 150 ms
      monitor.tick(1 / 72);
    }
    expect(warn).not.toHaveBeenCalled();
  });

  it.each([0, -0.05, NaN, Infinity, -Infinity])(
    'ignores invalid delta %s without throwing or changing state',
    (bad) => {
      const { warn, monitor } = setup();
      expect(() => monitor.tick(bad)).not.toThrow();
      expect(warn).not.toHaveBeenCalled();
      expect(monitor.state).toEqual({ slowMs: 0, warned: false });

      // Existing slow accumulation is preserved.
      monitor.tick(0.05);
      monitor.tick(bad);
      expect(monitor.state).toEqual({ slowMs: 50, warned: false });

      // Existing warned latch is preserved.
      for (let i = 0; i < 10; i++) monitor.tick(0.05);
      const before = { ...monitor.state };
      expect(before.warned).toBe(true);
      monitor.tick(bad);
      expect(monitor.state).toEqual(before);
      expect(warn).toHaveBeenCalledTimes(1);
    },
  );

  it('treats deltas as seconds: 0.0139 is fast, 16 (mistaken ms) is extremely slow', () => {
    const a = setup();
    for (let i = 0; i < 100; i++) a.monitor.tick(0.0139);
    expect(a.warn).not.toHaveBeenCalled();

    const b = setup();
    b.monitor.tick(16); // 16 seconds -> 0.0625 fps, 16000 ms
    expect(b.warn).toHaveBeenCalledTimes(1);
  });

  it('uses console.warn by default', () => {
    const spy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const monitor = createFrameRateMonitor();
    for (let i = 0; i < 10; i++) monitor.tick(0.05);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith(WARN_MESSAGE);
  });

  it('exports the expected constants', () => {
    expect(TARGET_FPS).toBe(72);
    expect(WARN_FPS_THRESHOLD).toBe(36);
    expect(SUSTAINED_MS).toBe(200);
  });
});

describe('instance count in the warning (Requirement 7.9)', () => {
  it('names the current instance count when a provider is given', () => {
    const warn = vi.fn();
    const monitor = createFrameRateMonitor({ warn, getInstanceCount: () => 7 });
    monitor.tick(0.15);
    monitor.tick(0.15);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(`${WARN_MESSAGE} (7 instances)`);
  });
});
