import { describe, it, expect, vi } from 'vitest';
import {
  createInteractionTracker,
  areHandsTracked,
  isHandTrackingFeatureAvailable,
  onInteraction,
  emitInteraction,
  ignoreTouchOnHandle,
  TRACKING_LOST_MESSAGE,
  TRACKING_RESTORED_MESSAGE,
  type InteractionEvent,
} from './InteractionSystem';
// Requirements 3.2, 3.4, 3.5, 3.6, 8.3, 8.4.

function setup() {
  const emit = vi.fn<[InteractionEvent], void>();
  const warn = vi.fn();
  const log = vi.fn();
  const t = createInteractionTracker({ emit, warn, log });
  return { emit, warn, log, t };
}

describe('InteractionTracker: poke', () => {
  it('emits exactly one poke event; repeated qualify does not re-emit', () => {
    const { emit, t } = setup();
    t.onPokeQualify('dragon-2');
    t.onPokeQualify('dragon-2');
    expect(emit).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenCalledWith({ entityId: 'dragon-2', type: 'poke' });
  });
});

describe('InteractionTracker: grab', () => {
  it('emits exactly one grab event; repeated begin does not re-emit', () => {
    const { emit, t } = setup();
    t.onGrabBegin('ball-1');
    t.onGrabBegin('ball-1');
    expect(emit).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenCalledWith({ entityId: 'ball-1', type: 'grab' });
  });

  it('does not emit when a grabbable merely exists (no begin call)', () => {
    const { emit, t } = setup();
    // Capability present at spawn: the tracker is never told about a grab.
    expect(t.trackingLost).toBe(false);
    expect(emit).not.toHaveBeenCalled();
  });
});

describe('InteractionTracker: re-arming and independence', () => {
  it('grab begin/end/begin emits twice', () => {
    const { emit, t } = setup();
    t.onGrabBegin('a');
    t.onGrabEnd('a');
    t.onGrabBegin('a');
    expect(emit).toHaveBeenCalledTimes(2);
  });

  it('poke qualify/end/qualify emits twice', () => {
    const { emit, t } = setup();
    t.onPokeQualify('a');
    t.onPokeEnd('a');
    t.onPokeQualify('a');
    expect(emit).toHaveBeenCalledTimes(2);
  });

  it('poke and grab on the same entity are independent', () => {
    const { emit, t } = setup();
    t.onPokeQualify('a');
    t.onGrabBegin('a');
    expect(emit).toHaveBeenCalledTimes(2);
    expect(emit).toHaveBeenNthCalledWith(1, { entityId: 'a', type: 'poke' });
    expect(emit).toHaveBeenNthCalledWith(2, { entityId: 'a', type: 'grab' });
    t.onPokeEnd('a');
    t.onGrabBegin('a'); // still active
    expect(emit).toHaveBeenCalledTimes(2);
  });
});

describe('InteractionTracker: tracking loss', () => {
  it('suppresses events while lost and resumes for new qualifies after restore', () => {
    const { emit, t } = setup();
    t.onTrackingChange(true);
    t.onPokeQualify('a');
    t.onGrabBegin('b');
    expect(emit).not.toHaveBeenCalled();
    t.onTrackingChange(false);
    t.onPokeQualify('c');
    expect(emit).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenCalledWith({ entityId: 'c', type: 'poke' });
  });

  it('emits nothing on restore for an entity that qualified during loss and stays active', () => {
    const { emit, t } = setup();
    t.onTrackingChange(true);
    t.onPokeQualify('a');
    t.onTrackingChange(false);
    t.onPokeQualify('a'); // repeated, still active
    expect(emit).not.toHaveBeenCalled();
    t.onPokeEnd('a');
    t.onPokeQualify('a');
    expect(emit).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenCalledWith({ entityId: 'a', type: 'poke' });
  });

  it('emits nothing on restore for an entity already active before loss', () => {
    const { emit, t } = setup();
    t.onGrabBegin('a');
    expect(emit).toHaveBeenCalledTimes(1);
    t.onTrackingChange(true);
    t.onTrackingChange(false);
    t.onGrabBegin('a');
    expect(emit).toHaveBeenCalledTimes(1);
  });

  it('honours an external isTrackingLost override', () => {
    const emit = vi.fn();
    let lost = true;
    const t = createInteractionTracker({ emit, isTrackingLost: () => lost });
    t.onPokeQualify('a');
    expect(emit).not.toHaveBeenCalled();
    expect(t.trackingLost).toBe(true);
    lost = false;
    t.onPokeQualify('b');
    expect(emit).toHaveBeenCalledTimes(1);
  });

  it('logs only on change', () => {
    const { log, t } = setup();
    t.onTrackingChange(false); // no change
    expect(log).not.toHaveBeenCalled();
    t.onTrackingChange(true);
    t.onTrackingChange(true);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenLastCalledWith(TRACKING_LOST_MESSAGE);
    t.onTrackingChange(false);
    t.onTrackingChange(false);
    expect(log).toHaveBeenCalledTimes(2);
    expect(log).toHaveBeenLastCalledWith(TRACKING_RESTORED_MESSAGE);
  });
});

describe('InteractionTracker: ids', () => {
  it.each([undefined, '', null])('ignores missing id %p and warns once per key', (bad) => {
    const { emit, warn, t } = setup();
    t.onPokeQualify(bad, 'k1');
    t.onPokeQualify(bad, 'k1');
    expect(emit).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
    t.onGrabBegin(bad, 'k2');
    expect(warn).toHaveBeenCalledTimes(2);
    expect(emit).not.toHaveBeenCalled();
  });

  it('events carry the exact id of each entity', () => {
    const { emit, t } = setup();
    t.onPokeQualify('dragon-2');
    t.onPokeQualify('cat-7');
    expect(emit.mock.calls.map((c) => c[0])).toEqual([
      { entityId: 'dragon-2', type: 'poke' },
      { entityId: 'cat-7', type: 'poke' },
    ]);
  });
});

describe('isHandTrackingFeatureAvailable', () => {
  const sess = (enabledFeatures?: string[]) => ({ enabledFeatures }) as unknown as XRSession;

  it('false when hand-tracking is absent from enabledFeatures', () => {
    expect(isHandTrackingFeatureAvailable(sess(['local-floor']))).toBe(false);
    expect(isHandTrackingFeatureAvailable(sess([]))).toBe(false);
  });

  it('true when present', () => {
    expect(isHandTrackingFeatureAvailable(sess(['hand-tracking']))).toBe(true);
  });

  it('true when feature list is unknown (assume available)', () => {
    expect(isHandTrackingFeatureAvailable(sess(undefined))).toBe(true);
  });

  it('true for undefined/null session (no session yet)', () => {
    expect(isHandTrackingFeatureAvailable(undefined)).toBe(true);
    expect(isHandTrackingFeatureAvailable(null)).toBe(true);
  });
});

describe('areHandsTracked', () => {
  const space = {} as XRSpace;
  const wrist = {};
  const handSource = { hand: { get: (n: string) => (n === 'wrist' ? wrist : undefined) } };
  const frame = (sources: unknown[], getJointPose: unknown) =>
    ({ session: { inputSources: sources }, getJointPose }) as unknown as XRFrame;

  it('true when frame or space is unavailable', () => {
    expect(areHandsTracked(null, space)).toBe(true);
    expect(areHandsTracked(frame([], vi.fn()), null)).toBe(true);
  });

  it('false with no input sources', () => {
    expect(areHandsTracked(frame([], vi.fn()), space)).toBe(false);
  });

  it('false for sources without hands', () => {
    expect(areHandsTracked(frame([{}], vi.fn()), space)).toBe(false);
  });

  it('true when a wrist pose resolves', () => {
    expect(areHandsTracked(frame([handSource], vi.fn(() => ({}))), space)).toBe(true);
  });

  it.each([null, undefined])('false when getJointPose returns %p', (v) => {
    expect(areHandsTracked(frame([handSource], vi.fn(() => v)), space)).toBe(false);
  });

  it('returns false without throwing when getJointPose throws', () => {
    const throwing = vi.fn(() => {
      throw new Error('boom');
    });
    expect(areHandsTracked(frame([handSource], throwing), space)).toBe(false);
  });
});

describe('interaction emitter', () => {
  const ev: InteractionEvent = { entityId: 'x', type: 'poke' };

  it('delivers events and stops after unsubscribe', () => {
    const l = vi.fn();
    const off = onInteraction(l);
    emitInteraction(ev);
    expect(l).toHaveBeenCalledWith(ev);
    off();
    emitInteraction(ev);
    expect(l).toHaveBeenCalledTimes(1);
  });

  it('a throwing listener does not block others', () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const bad = vi.fn(() => {
      throw new Error('x');
    });
    const good = vi.fn();
    const off1 = onInteraction(bad);
    const off2 = onInteraction(good);
    expect(() => emitInteraction(ev)).not.toThrow();
    expect(good).toHaveBeenCalledWith(ev);
    off1();
    off2();
    err.mockRestore();
  });
});

describe('ignoreTouchOnHandle', () => {
  it('adds a filter that rejects touch pointers and keeps the handle options', () => {
    const handle = { getOptions: () => ({ rotate: false, multitouch: false } as Record<string, unknown>) };
    expect(ignoreTouchOnHandle(handle)).toBe(true);
    const options = handle.getOptions() as { rotate: boolean; filter: (e: { pointerType?: string }) => boolean };
    expect(options.rotate).toBe(false);
    expect(options.filter({ pointerType: 'touch' })).toBe(false);
    expect(options.filter({ pointerType: 'grab' })).toBe(true);
    expect(options.filter({ pointerType: 'ray' })).toBe(true);
  });
  it('refuses a handle without getOptions', () => {
    expect(ignoreTouchOnHandle({})).toBe(false);
    expect(ignoreTouchOnHandle(undefined)).toBe(false);
  });
});
