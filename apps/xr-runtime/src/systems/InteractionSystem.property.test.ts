import { afterAll, describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { createInteractionTracker, type InteractionEvent } from './InteractionSystem';

const NUM_RUNS = 100;

/** Actual predicate invocations per property, incremented inside each property body. */
const runCounts: Record<string, number> = {};
function counter(name: string): () => void {
  runCounts[name] = 0;
  return () => {
    runCounts[name]++;
  };
}

function newTracker() {
  const events: InteractionEvent[] = [];
  const tracker = createInteractionTracker({
    emit: (e) => events.push(e),
    warn: () => {},
    log: () => {},
  });
  return { tracker, events };
}

// ---------------------------------------------------------------------------
// Generators
// ---------------------------------------------------------------------------

/** Non-empty ids, including unicode and `name-N` style ids. */
const entityId = fc.oneof(
  fc.string({ minLength: 1, maxLength: 20 }),
  fc.string({ unit: 'binary', minLength: 1, maxLength: 10 }),
  fc.tuple(fc.constantFrom('dragon', 'cat', 'ball', 'star'), fc.nat(99)).map(([n, i]) => `${n}-${i}`),
);

const frames = fc.integer({ min: 1, max: 50 });
const kind = fc.constantFrom('poke' as const, 'grab' as const);

function begin(t: ReturnType<typeof newTracker>['tracker'], k: 'poke' | 'grab', id: string) {
  if (k === 'poke') t.onPokeQualify(id);
  else t.onGrabBegin(id);
}
function end(t: ReturnType<typeof newTracker>['tracker'], k: 'poke' | 'grab', id: string) {
  if (k === 'poke') t.onPokeEnd(id);
  else t.onGrabEnd(id);
}

describe('InteractionSystem properties', () => {
  afterAll(() => {
    console.log(`[InteractionSystem PBT runs] ${JSON.stringify(runCounts)}`);
  });

  it('P12a: continuous poke over N frames emits exactly one poke event', () => {
    const tick = counter('P12a');
    // Feature: xr-runtime-foundation, Property 12: Interaction deduplication
    fc.assert(
      fc.property(entityId, frames, (id, n) => {
        tick();
        const { tracker, events } = newTracker();
        for (let f = 0; f < n; f++) tracker.onPokeQualify(id);
        expect(events).toEqual([{ entityId: id, type: 'poke' }]);
      }),
      { numRuns: NUM_RUNS },
    );
    expect(runCounts.P12a).toBeGreaterThanOrEqual(NUM_RUNS);
  });

  it('P12b: continuous grab over N frames emits exactly one grab event', () => {
    const tick = counter('P12b');
    // Feature: xr-runtime-foundation, Property 12: Interaction deduplication
    fc.assert(
      fc.property(entityId, frames, (id, n) => {
        tick();
        const { tracker, events } = newTracker();
        for (let f = 0; f < n; f++) tracker.onGrabBegin(id);
        expect(events).toEqual([{ entityId: id, type: 'grab' }]);
      }),
      { numRuns: NUM_RUNS },
    );
    expect(runCounts.P12b).toBeGreaterThanOrEqual(NUM_RUNS);
  });

  it('P12c: K separate contacts (each held N frames, split by an end) emit exactly K events', () => {
    const tick = counter('P12c');
    // Feature: xr-runtime-foundation, Property 12: Interaction deduplication
    fc.assert(
      fc.property(
        kind,
        entityId,
        fc.array(frames, { minLength: 1, maxLength: 10 }),
        (k, id, holds) => {
          tick();
          const { tracker, events } = newTracker();
          for (const n of holds) {
            for (let f = 0; f < n; f++) begin(tracker, k, id);
            end(tracker, k, id);
          }
          expect(events).toHaveLength(holds.length);
          events.forEach((e) => expect(e).toEqual({ entityId: id, type: k }));
        },
      ),
      { numRuns: NUM_RUNS },
    );
    expect(runCounts.P12c).toBeGreaterThanOrEqual(NUM_RUNS);
  });

  it('P12d: spawned grabbable entities with no begin call emit nothing', () => {
    const tick = counter('P12d');
    // Feature: xr-runtime-foundation, Property 12: Interaction deduplication
    fc.assert(
      fc.property(fc.array(entityId, { maxLength: 20 }), frames, (spawned, n) => {
        tick();
        const { tracker, events } = newTracker();
        for (let f = 0; f < n; f++) {
          // Frame ticks pass; spawned entities are never begun. Tracking may flap.
          tracker.onTrackingChange(f % 2 === 1);
        }
        expect(spawned.length).toBeGreaterThanOrEqual(0);
        expect(events).toHaveLength(0);
      }),
      { numRuns: NUM_RUNS },
    );
    expect(runCounts.P12d).toBeGreaterThanOrEqual(NUM_RUNS);
  });

  it('P12e: tracking loss — events match a reference model for arbitrary command sequences', () => {
    const tick = counter('P12e');
    // Feature: xr-runtime-foundation, Property 12: Interaction deduplication
    const ids = ['a', 'b', 'dragon-2'];
    const command = fc.oneof(
      fc.record({ op: fc.constant('begin' as const), k: kind, id: fc.constantFrom(...ids) }),
      fc.record({ op: fc.constant('end' as const), k: kind, id: fc.constantFrom(...ids) }),
      fc.record({ op: fc.constant('lost' as const) }),
      fc.record({ op: fc.constant('restored' as const) }),
    );
    fc.assert(
      fc.property(fc.array(command, { maxLength: 80 }), (cmds) => {
        tick();
        const { tracker, events } = newTracker();
        const active = { poke: new Set<string>(), grab: new Set<string>() };
        const expected: InteractionEvent[] = [];
        let lost = false;

        for (const c of cmds) {
          if (c.op === 'begin') {
            begin(tracker, c.k, c.id);
            if (!active[c.k].has(c.id)) {
              active[c.k].add(c.id);
              if (!lost) expected.push({ entityId: c.id, type: c.k });
            }
          } else if (c.op === 'end') {
            end(tracker, c.k, c.id);
            active[c.k].delete(c.id);
          } else if (c.op === 'lost') {
            tracker.onTrackingChange(true);
            lost = true;
          } else {
            const before = events.length;
            tracker.onTrackingChange(false);
            lost = false;
            // Restoring never emits for entities that are merely still active.
            expect(events.length).toBe(before);
          }
          expect(tracker.trackingLost).toBe(lost);
        }

        expect(events).toEqual(expected);
        for (const e of events) {
          expect(ids).toContain(e.entityId);
          expect(['poke', 'grab']).toContain(e.type);
        }
      }),
      { numRuns: NUM_RUNS },
    );
    expect(runCounts.P12e).toBeGreaterThanOrEqual(NUM_RUNS);
  });

  it('P12f: interleaved distinct entities each emit their own id once per contact', () => {
    const tick = counter('P12f');
    // Feature: xr-runtime-foundation, Property 12: Interaction deduplication
    fc.assert(
      fc.property(
        fc.uniqueArray(entityId, { minLength: 2, maxLength: 8 }),
        kind,
        frames,
        (idList, k, n) => {
          tick();
          const { tracker, events } = newTracker();
          // Round-robin: every frame re-delivers every entity's held contact.
          for (let f = 0; f < n; f++) for (const id of idList) begin(tracker, k, id);
          expect(events.map((e) => e.entityId)).toEqual(idList);
          events.forEach((e) => expect(e.type).toBe(k));
          expect(new Set(events.map((e) => e.entityId)).size).toBe(idList.length);
        },
      ),
      { numRuns: NUM_RUNS },
    );
    expect(runCounts.P12f).toBeGreaterThanOrEqual(NUM_RUNS);
  });
});
