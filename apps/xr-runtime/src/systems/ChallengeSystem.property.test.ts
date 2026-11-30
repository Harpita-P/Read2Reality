import { afterAll, describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import { createChallengeController, type ChallengePresenter, type SuccessEvent } from './ChallengeSystem';
import type { InteractionEvent } from './InteractionSystem';

const NUM_RUNS = 100;

/** Actual predicate invocations per property, incremented inside each property body. */
const runCounts: Record<string, number> = {};
function counter(name: string): () => void {
  runCounts[name] = 0;
  return () => {
    runCounts[name]++;
  };
}

function setup() {
  let listener: ((e: InteractionEvent) => void) | null = null;
  let clock = 0;
  const presenter = {
    showPrompt: vi.fn(),
    clearPrompt: vi.fn(),
    pulseEntity: vi.fn(),
    showHint: vi.fn(),
    clearHint: vi.fn(),
  } satisfies ChallengePresenter;
  const successes: SuccessEvent[] = [];
  const controller = createChallengeController({
    subscribe: (l) => {
      listener = l;
      return () => {
        listener = null;
      };
    },
    now: () => ++clock,
    presenter,
    onSuccess: (e) => successes.push(e),
  });
  const send = (e: InteractionEvent) => {
    if (!listener) throw new Error('no listener');
    listener(e);
  };
  return { controller, presenter, successes, send };
}

// ---------------------------------------------------------------------------
// Generators
// ---------------------------------------------------------------------------

/** Non-empty, non-whitespace-only ids, including unicode and `name-N` style ids. */
const entityId = fc
  .oneof(
    fc.string({ minLength: 1, maxLength: 20 }),
    fc.string({ unit: 'binary', minLength: 1, maxLength: 10 }),
    fc.tuple(fc.constantFrom('dragon', 'cat', 'ball', 'star'), fc.nat(99)).map(([n, i]) => `${n}-${i}`),
  )
  .filter((s) => s.trim() !== '');

const type = fc.constantFrom('poke' as const, 'grab' as const);

/** A non-target id: arbitrary, or a near-miss variant of the target. */
function nonTargetId(target: string): fc.Arbitrary<string> {
  const variants = [
    target.toUpperCase(),
    target.toLowerCase(),
    ` ${target}`,
    `${target} `,
    `${target}\n`,
    `${target}-`,
    target.slice(1),
    target.slice(0, -1),
  ].filter((v) => v !== target && v !== '');
  const arbitrary = entityId.filter((id) => id !== target);
  return variants.length > 0 ? fc.oneof(arbitrary, fc.constantFrom(...variants)) : arbitrary;
}

function nonTargetEvents(target: string, maxLength: number, minLength = 0): fc.Arbitrary<InteractionEvent[]> {
  return fc.array(
    fc.record({ entityId: nonTargetId(target), type }),
    { minLength, maxLength },
  );
}

describe('ChallengeSystem properties', () => {
  afterAll(() => {
    console.log(`[ChallengeSystem PBT runs] ${JSON.stringify(runCounts)}`);
  });

  it('P5: matching interactions emit exactly one SuccessEvent with the first match type', () => {
    const tick = counter('P5');
    // Feature: xr-runtime-foundation, Property 5: Challenge single-emission invariant
    fc.assert(
      fc.property(
        entityId.chain((target) =>
          fc.tuple(
            fc.constant(target),
            fc.array(type, { minLength: 1, maxLength: 50 }),
            nonTargetEvents(target, 10),
            nonTargetEvents(target, 10),
          ),
        ),
        ([target, matchTypes, before, after]) => {
          tick();
          const { controller, successes, send } = setup();
          controller.startChallenge(target);
          for (const e of before) send(e);
          expect(successes).toHaveLength(0);
          matchTypes.forEach((t, i) => {
            send({ entityId: target, type: t });
            // Never 0 on the first matching interaction, never >1 afterwards.
            expect(successes).toHaveLength(1);
            if (i === 0) expect(controller.state.status).toBe('succeeded');
          });
          for (const e of after) send(e);
          expect(successes).toHaveLength(1);
          expect(successes[0].entityId).toBe(target);
          expect(successes[0].interactionType).toBe(matchTypes[0]);
        },
      ),
      { numRuns: NUM_RUNS },
    );
    expect(runCounts.P5).toBeGreaterThanOrEqual(NUM_RUNS);
  });

  it('P6: non-target interactions never emit a SuccessEvent and the challenge stays active', () => {
    const tick = counter('P6');
    // Feature: xr-runtime-foundation, Property 6: Non-target interaction isolation
    fc.assert(
      fc.property(
        entityId.chain((target) => fc.tuple(fc.constant(target), nonTargetEvents(target, 50))),
        ([target, events]) => {
          tick();
          const { controller, successes, send } = setup();
          controller.startChallenge(target);
          for (const e of events) send(e);
          expect(successes).toHaveLength(0);
          expect(controller.state.status).toBe('active');
          expect(controller.state.emitted).toBe(false);
        },
      ),
      { numRuns: NUM_RUNS },
    );
    expect(runCounts.P6).toBeGreaterThanOrEqual(NUM_RUNS);
  });

  it('P7: every non-target interaction is recorded in order, pulsed, and never triggers a hint', () => {
    const tick = counter('P7');
    // Feature: xr-runtime-foundation, Property 7: Challenge attempt recording completeness
    fc.assert(
      fc.property(
        entityId.chain((target) => fc.tuple(fc.constant(target), nonTargetEvents(target, 50))),
        ([target, events]) => {
          tick();
          const { controller, presenter, send } = setup();
          controller.startChallenge(target);
          for (const e of events) send(e);
          const { attempts } = controller.state;
          expect(attempts).toHaveLength(events.length);
          attempts.forEach((a, i) => {
            expect(a.entityId).toBe(events[i].entityId);
            expect(a.timestamp).toBe(i + 1); // fake clock ticks once per attempt
          });
          expect(presenter.pulseEntity).toHaveBeenCalledTimes(events.length);
          events.forEach((e, i) => {
            expect(presenter.pulseEntity).toHaveBeenNthCalledWith(i + 1, e.entityId);
          });
          expect(presenter.showHint).not.toHaveBeenCalled();
        },
      ),
      { numRuns: NUM_RUNS },
    );
    expect(runCounts.P7).toBeGreaterThanOrEqual(NUM_RUNS);
  });
});
