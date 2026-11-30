import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  createChallengeController,
  DEFAULT_HINT_DURATION_MS,
  type ChallengeController,
  type ChallengePresenter,
  type ChallengeScheduler,
  type SuccessEvent,
} from './ChallengeSystem';
import { emitInteraction, type InteractionEvent } from './InteractionSystem';

function makeEmitter() {
  const listeners = new Set<(e: InteractionEvent) => void>();
  let subscribeCalls = 0;
  return {
    subscribe(l: (e: InteractionEvent) => void) {
      subscribeCalls++;
      listeners.add(l);
      return () => {
        listeners.delete(l);
      };
    },
    emit(e: InteractionEvent) {
      for (const l of [...listeners]) l(e);
    },
    get count() {
      return listeners.size;
    },
    get subscribeCalls() {
      return subscribeCalls;
    },
  };
}

function makeScheduler() {
  let nextId = 1;
  const timers = new Map<number, { fn: () => void; ms: number }>();
  const scheduler: ChallengeScheduler = {
    setTimeout(fn, ms) {
      const id = nextId++;
      timers.set(id, { fn, ms });
      return id;
    },
    clearTimeout(h) {
      timers.delete(h as number);
    },
  };
  return {
    scheduler,
    get active() {
      return timers.size;
    },
    delays: () => [...timers.values()].map((t) => t.ms),
    fireAll() {
      for (const [id, t] of [...timers]) {
        timers.delete(id);
        t.fn();
      }
    },
  };
}

function makePresenter() {
  return {
    showPrompt: vi.fn<(label: string, targetId: string) => void>(),
    clearPrompt: vi.fn<() => void>(),
    pulseEntity: vi.fn<(id: string) => void>(),
    showHint: vi.fn<(id: string) => void>(),
    clearHint: vi.fn<(id: string) => void>(),
  } satisfies ChallengePresenter;
}

const poke = (entityId: string): InteractionEvent => ({ entityId, type: 'poke' });
const grab = (entityId: string): InteractionEvent => ({ entityId, type: 'grab' });

describe('ChallengeSystem controller', () => {
  let em: ReturnType<typeof makeEmitter>;
  let sch: ReturnType<typeof makeScheduler>;
  let presenter: ReturnType<typeof makePresenter>;
  let clock: number;
  let onSuccess: ReturnType<typeof vi.fn<(e: SuccessEvent) => void>>;
  let c: ChallengeController;

  function make(extra: { hintDurationMs?: number } = {}) {
    c = createChallengeController({
      subscribe: em.subscribe,
      now: () => clock,
      presenter,
      scheduler: sch.scheduler,
      onSuccess,
      ...extra,
    });
    return c;
  }

  beforeEach(() => {
    em = makeEmitter();
    sch = makeScheduler();
    presenter = makePresenter();
    clock = 1000;
    onSuccess = vi.fn<(e: SuccessEvent) => void>();
    make();
  });

  it('startChallenge moves idle -> active and shows prompt once, before accepting interactions', () => {
    let statusAtPrompt: string | undefined;
    presenter.showPrompt.mockImplementation(() => {
      statusAtPrompt = c.state.status;
    });
    expect(c.state.status).toBe('idle');
    c.startChallenge('dragon', 'Dragon');
    expect(statusAtPrompt).toBe('idle');
    expect(c.state.status).toBe('active');
    expect(c.state.targetId).toBe('dragon');
    expect(presenter.showPrompt).toHaveBeenCalledTimes(1);
    expect(presenter.showPrompt).toHaveBeenCalledWith('Dragon', 'dragon');
  });

  it('label defaults to targetId', () => {
    c.startChallenge('dragon');
    expect(presenter.showPrompt).toHaveBeenCalledWith('dragon', 'dragon');
  });

  it('ignores interactions while idle', () => {
    em.emit(poke('dragon'));
    expect(c.state.attempts).toHaveLength(0);
    expect(c.state.status).toBe('idle');
    expect(presenter.pulseEntity).not.toHaveBeenCalled();
    expect(onSuccess).not.toHaveBeenCalled();
  });

  it.each(['poke', 'grab'] as const)('target %s emits exactly one SuccessEvent', (type) => {
    c.startChallenge('dragon');
    clock = 4242;
    em.emit({ entityId: 'dragon', type });
    expect(onSuccess).toHaveBeenCalledTimes(1);
    expect(onSuccess).toHaveBeenCalledWith({
      entityId: 'dragon',
      interactionType: type,
      timestamp: 4242,
    });
    expect(c.state.status).toBe('succeeded');
    expect(c.state.emitted).toBe(true);
    expect(presenter.clearPrompt).toHaveBeenCalledTimes(1);
  });

  it('interactions while succeeded emit nothing and record nothing', () => {
    c.startChallenge('dragon');
    em.emit(poke('dragon'));
    em.emit(grab('dragon'));
    em.emit(poke('cat'));
    expect(onSuccess).toHaveBeenCalledTimes(1);
    expect(c.state.attempts).toHaveLength(0);
    expect(presenter.pulseEntity).not.toHaveBeenCalled();
    expect(c.state.status).toBe('succeeded');
  });

  it('succeeded -> active on new target; resets state; new target succeeds once; old target no longer matches', () => {
    c.startChallenge('dragon');
    em.emit(poke('cat'));
    em.emit(poke('dragon'));
    c.startChallenge('moon');
    expect(c.state.status).toBe('active');
    expect(c.state.emitted).toBe(false);
    expect(c.state.attempts).toHaveLength(0);
    em.emit(poke('dragon'));
    expect(onSuccess).toHaveBeenCalledTimes(1);
    expect(c.state.attempts.map((a) => a.entityId)).toEqual(['dragon']);
    em.emit(grab('moon'));
    em.emit(grab('moon'));
    expect(onSuccess).toHaveBeenCalledTimes(2);
    expect(onSuccess).toHaveBeenLastCalledWith(
      expect.objectContaining({ entityId: 'moon', interactionType: 'grab' }),
    );
  });

  it('matches by strict entity id equality only', () => {
    c.startChallenge('dragon-2', 'dragon');
    em.emit(poke('dragon'));
    em.emit(poke('Dragon-2'));
    em.emit(poke('dragon-2 '));
    expect(onSuccess).not.toHaveBeenCalled();
    expect(c.state.attempts.map((a) => a.entityId)).toEqual(['dragon', 'Dragon-2', 'dragon-2 ']);
    expect(c.state.status).toBe('active');
  });

  it('non-target records attempt, pulses, stays active, no failure surface', () => {
    c.startChallenge('dragon');
    clock = 1500;
    em.emit(poke('cat'));
    expect(c.state.attempts).toEqual([{ entityId: 'cat', timestamp: 1500 }]);
    expect(presenter.pulseEntity).toHaveBeenCalledWith('cat');
    expect(c.state.status).toBe('active');
    expect(onSuccess).not.toHaveBeenCalled();
    expect(Object.keys(presenter).filter((k) => /fail|wrong|error/i.test(k))).toEqual([]);
    expect(presenter.clearPrompt).not.toHaveBeenCalled();
  });

  it('target is not highlighted by default; requestHint shows hint once', () => {
    c.startChallenge('dragon');
    em.emit(poke('cat'));
    em.emit(poke('bird'));
    expect(presenter.showHint).not.toHaveBeenCalled();
    c.requestHint();
    expect(presenter.showHint).toHaveBeenCalledTimes(1);
    expect(presenter.showHint).toHaveBeenCalledWith('dragon');
  });

  it('requestHint is a no-op in idle and succeeded', () => {
    expect(() => c.requestHint()).not.toThrow();
    c.startChallenge('dragon');
    em.emit(poke('dragon'));
    expect(() => c.requestHint()).not.toThrow();
    expect(presenter.showHint).not.toHaveBeenCalled();
    expect(sch.active).toBe(0);
  });

  it('hint expires after default duration, not before', () => {
    c.startChallenge('dragon');
    c.requestHint();
    expect(sch.delays()).toEqual([DEFAULT_HINT_DURATION_MS]);
    expect(DEFAULT_HINT_DURATION_MS).toBe(2000);
    expect(presenter.clearHint).not.toHaveBeenCalled();
    sch.fireAll();
    expect(presenter.clearHint).toHaveBeenCalledTimes(1);
    expect(presenter.clearHint).toHaveBeenCalledWith('dragon');
    expect(sch.active).toBe(0);
  });

  it('hint honours custom duration', () => {
    make({ hintDurationMs: 750 });
    c.startChallenge('dragon');
    c.requestHint();
    expect(sch.delays()).toEqual([750]);
  });

  it('requestHint twice does not stack timers', () => {
    c.startChallenge('dragon');
    c.requestHint();
    c.requestHint();
    expect(sch.active).toBe(1);
    sch.fireAll();
    expect(presenter.clearHint).toHaveBeenCalledTimes(1);
  });

  describe('hint is cleared immediately', () => {
    beforeEach(() => {
      c.startChallenge('dragon');
      c.requestHint();
    });
    const expectCleared = () => {
      expect(presenter.clearHint).toHaveBeenCalledTimes(1);
      expect(presenter.clearHint).toHaveBeenCalledWith('dragon');
      expect(sch.active).toBe(0);
      sch.fireAll();
      expect(presenter.clearHint).toHaveBeenCalledTimes(1);
    };
    it('on success', () => {
      em.emit(poke('dragon'));
      expectCleared();
    });
    it('on reset', () => {
      c.reset();
      expectCleared();
    });
    it('on dispose', () => {
      c.dispose();
      expectCleared();
    });
    it('when a new challenge starts', () => {
      c.startChallenge('moon');
      expectCleared();
    });
  });

  it('reset/cancel returns to idle and clears everything', () => {
    for (const fn of ['reset', 'cancel'] as const) {
      c.startChallenge('dragon');
      em.emit(poke('cat'));
      c.requestHint();
      c[fn]();
      expect(c.state).toEqual({ status: 'idle', targetId: null, emitted: false, attempts: [] });
      expect(sch.active).toBe(0);
      em.emit(poke('dragon'));
      expect(c.state.attempts).toHaveLength(0);
    }
    expect(onSuccess).not.toHaveBeenCalled();
    expect(presenter.clearPrompt).toHaveBeenCalledTimes(2);
  });

  it('restarting an active challenge resets attempts, emitted and hint', () => {
    c.startChallenge('dragon');
    em.emit(poke('cat'));
    c.requestHint();
    c.startChallenge('dragon');
    expect(c.state.attempts).toHaveLength(0);
    expect(c.state.emitted).toBe(false);
    expect(c.state.status).toBe('active');
    expect(sch.active).toBe(0);
    expect(presenter.clearHint).toHaveBeenCalledTimes(1);
    em.emit(poke('dragon'));
    expect(onSuccess).toHaveBeenCalledTimes(1);
  });

  it('subscribes once at creation; dispose unsubscribes, is idempotent, and disables the controller', () => {
    expect(em.subscribeCalls).toBe(1);
    expect(em.count).toBe(1);
    c.startChallenge('a');
    c.startChallenge('b');
    c.reset();
    c.startChallenge('c');
    expect(em.subscribeCalls).toBe(1);
    expect(em.count).toBe(1);
    c.dispose();
    expect(em.count).toBe(0);
    expect(() => c.dispose()).not.toThrow();
    expect(em.count).toBe(0);

    // Actual behaviour: after dispose, start/hint are silent no-ops, state is left as-is.
    const prompts = presenter.showPrompt.mock.calls.length;
    em.emit(poke('c'));
    expect(onSuccess).not.toHaveBeenCalled();
    expect(() => c.startChallenge('x')).not.toThrow();
    expect(() => c.requestHint()).not.toThrow();
    expect(presenter.showPrompt.mock.calls.length).toBe(prompts);
    expect(presenter.showHint).not.toHaveBeenCalled();
    expect(sch.active).toBe(0);
    expect(c.state.targetId).toBe('c');
  });

  it.each(['', '   ', '\t\n'])('startChallenge(%j) throws TypeError and leaves state unchanged', (bad) => {
    c.startChallenge('dragon');
    em.emit(poke('cat'));
    const before = c.state;
    expect(() => c.startChallenge(bad)).toThrow(TypeError);
    expect(c.state).toEqual(before);
    expect(presenter.showPrompt).toHaveBeenCalledTimes(1);
  });

  it('empty targetId from idle keeps state idle', () => {
    expect(() => c.startChallenge('')).toThrow(TypeError);
    expect(c.state.status).toBe('idle');
    expect(c.state.targetId).toBeNull();
  });

  describe('onSuccess listeners', () => {
    it('calls all listeners once, option included, and unsubscribe works', () => {
      const a = vi.fn();
      const b = vi.fn();
      const offA = c.onSuccess(a);
      c.onSuccess(b);
      offA();
      c.startChallenge('dragon');
      em.emit(poke('dragon'));
      expect(a).not.toHaveBeenCalled();
      expect(b).toHaveBeenCalledTimes(1);
      expect(onSuccess).toHaveBeenCalledTimes(1);
    });

    it('a throwing listener does not stop others or break state', () => {
      const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const bad = vi.fn(() => {
        throw new Error('boom');
      });
      const good = vi.fn();
      c.onSuccess(bad);
      c.onSuccess(good);
      c.startChallenge('dragon');
      expect(() => em.emit(poke('dragon'))).not.toThrow();
      expect(bad).toHaveBeenCalledTimes(1);
      expect(good).toHaveBeenCalledTimes(1);
      expect(onSuccess).toHaveBeenCalledTimes(1);
      expect(c.state.status).toBe('succeeded');
      spy.mockRestore();
    });
  });

  it('state getter returns a copy of attempts', () => {
    c.startChallenge('dragon');
    em.emit(poke('cat'));
    const snap = c.state;
    (snap.attempts as unknown as unknown[]).push({ entityId: 'x', timestamp: 0 });
    expect(c.state.attempts).toHaveLength(1);
  });
});

describe('ChallengeSystem default subscribe', () => {
  it('is wired to InteractionSystem onInteraction', () => {
    const onSuccess = vi.fn();
    const ctrl = createChallengeController({ onSuccess, presenter: makePresenter() });
    ctrl.startChallenge('dragon');
    emitInteraction({ entityId: 'cat', type: 'poke' });
    expect(ctrl.state.attempts.map((a) => a.entityId)).toEqual(['cat']);
    ctrl.dispose();
    emitInteraction({ entityId: 'dragon', type: 'poke' });
    expect(onSuccess).not.toHaveBeenCalled();
    expect(ctrl.state.attempts).toHaveLength(1);
  });
});
