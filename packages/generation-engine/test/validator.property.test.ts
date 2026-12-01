/* eslint-disable @typescript-eslint/no-explicit-any */
import { afterAll, describe, it } from 'vitest';
import fc from 'fast-check';
import type { AgentOutput, SegmentedSentence, ValidationIssue } from '@wonderpages/shared';
import { validateAgentOutput } from '../src/analysis/validator';
import type { IssueClass } from '../src/analysis/errors';
import { analyzeStory } from '../src/analysis/service';
import { ScriptedRunner, buildStream, streamScript } from './support/serviceHarness';
import {
  FAULT_KINDS,
  SENTENCE_MUTATIONS,
  validCaseArb,
  type FaultKind,
} from './support/agentOutputArbitrary';

const NUM_RUNS = 150;

/** Actual predicate invocations per property, incremented inside each property body. */
const runCounts: Record<string, number> = {};
/** How many times each fault kind was actually injected and checked, per property. */
const faultCounts: Record<string, Record<string, number>> = {};
function counter(name: string): () => void {
  runCounts[name] = 0;
  faultCounts[name] = {};
  return () => {
    runCounts[name]++;
  };
}
function countFault(prop: string, kind: string): void {
  faultCounts[prop]![kind] = (faultCounts[prop]![kind] ?? 0) + 1;
}

afterAll(() => {
  console.log(`[Validator PBT runs] ${JSON.stringify(runCounts)}`);
  console.log(`[Validator PBT fault coverage] ${JSON.stringify(faultCounts)}`);
});

const faultIndexArb = fc.integer({ min: 0, max: FAULT_KINDS.length - 1 });
const pickArb = fc.nat({ max: 1000 });

function validate(o: unknown, s: readonly SegmentedSentence[]): ValidationIssue[] {
  const r = validateAgentOutput(structuredClone(o), s);
  return r.ok ? [] : r.issues;
}

function inject(o: AgentOutput, kind: FaultKind, pick: number): AgentOutput {
  const copy = structuredClone(o);
  kind.apply(copy, pick);
  return copy;
}

/**
 * Runs the real `analyzeStory` end to end: the source is the generated sentences joined by single
 * spaces (which the Segmenter splits back into exactly those sentences), and a scripted fake runner
 * replays a captured-envelope stream whose final text is the (possibly faulty) output.
 */
async function serviceResult(o: unknown, s: readonly SegmentedSentence[]) {
  const source = s.map((x) => x.text).join(' ');
  const runner = new ScriptedRunner([streamScript(buildStream({ finalText: JSON.stringify(o) }))]);
  const result = await analyzeStory(source, { runner });
  if (runner.startCount !== 1 || !runner.allCleaned) throw new Error('service did not run the fake runner exactly once');
  return result;
}

describe('validator properties', () => {
  it('sanity: generated valid outputs are accepted', () => {
    const tick = counter('sanity');
    fc.assert(
      fc.property(validCaseArb, ({ sentences, output }) => {
        tick();
        const issues = validate(output, sentences);
        if (issues.length > 0) throw new Error(`unexpected issues: ${JSON.stringify(issues)}`);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  // Feature: storybook-intelligence, Property 12: Validator rejects each single injected fault with its specific issue code
  it('Property 12: Validator rejects each single injected fault with its specific issue code', () => {
    const tick = counter('P12');
    fc.assert(
      fc.property(validCaseArb, faultIndexArb, pickArb, ({ sentences, output }, fi, pick) => {
        tick();
        const kind = FAULT_KINDS[fi]!;
        countFault('P12', kind.name);
        if (validate(output, sentences).some((i) => i.code === kind.code)) return false;
        const issues = validate(inject(output, kind, pick), sentences);
        return issues.some((i) => i.code === kind.code);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it('Property 12 coverage: every fault kind is detected (exhaustive sweep)', () => {
    const tick = counter('P12-sweep');
    fc.assert(
      fc.property(validCaseArb, pickArb, ({ sentences, output }, pick) => {
        tick();
        for (const kind of FAULT_KINDS) {
          countFault('P12-sweep', kind.name);
          const issues = validate(inject(output, kind, pick), sentences);
          if (!issues.some((i) => i.code === kind.code)) return false;
        }
        return true;
      }),
      { numRuns: 50 },
    );
  });

  // Feature: storybook-intelligence, Property 13: Sentence-identity mismatches are always detected
  it('Property 13: Sentence-identity mismatches are always detected', async () => {
    const tick = counter('P13');
    return fc.assert(
      fc.asyncProperty(
        validCaseArb,
        fc.integer({ min: 0, max: SENTENCE_MUTATIONS.length - 1 }),
        pickArb,
        pickArb,
        async ({ sentences, output }, mi, a, b) => {
          tick();
          const mutation = SENTENCE_MUTATIONS[mi]!;
          countFault('P13', mutation.name);
          const copy = structuredClone(output);
          mutation.apply(copy, a, b);
          const issues = validate(copy, sentences);
          if (!issues.some((i) => i.code === 'SENTENCE_MISMATCH')) return false;
          const result = await serviceResult(copy, sentences);
          return !result.ok && result.error.code === 'SEGMENTATION_MISMATCH';
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  // Feature: storybook-intelligence, Property 14: Multiple simultaneous faults are all reported
  it('Property 14: Multiple simultaneous faults are all reported', () => {
    const tick = counter('P14');
    fc.assert(
      fc.property(
        validCaseArb,
        fc.uniqueArray(faultIndexArb, { minLength: 2, maxLength: 6 }),
        fc.array(pickArb, { minLength: 6, maxLength: 6 }),
        ({ sentences, output }, indices, picks) => {
          tick();
          let o = structuredClone(output);
          indices.forEach((fi, k) => {
            countFault('P14', FAULT_KINDS[fi]!.name);
            o = inject(o, FAULT_KINDS[fi]!, picks[k]!);
          });
          const codes = new Set(validate(o, sentences).map((i) => i.code));
          return indices.every((fi) => codes.has(FAULT_KINDS[fi]!.code));
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  // Feature: storybook-intelligence, Property 15: Error class precedence is deterministic and failures carry no partial analysis
  it('Property 15: Error class precedence is deterministic and failures carry no partial analysis', async () => {
    const tick = counter('P15');
    const expectedCode = {
      segmentation: 'SEGMENTATION_MISMATCH',
      schema: 'SCHEMA_INVALID',
      integrity: 'INTEGRITY_VIOLATION',
    } as const;
    const rank: Record<IssueClass, number> = { segmentation: 0, schema: 1, integrity: 2 };

    const checkFailure = async (o: unknown, s: readonly SegmentedSentence[], cls: IssueClass): Promise<boolean> => {
      const r = await serviceResult(o, s);
      if (r.ok || 'analysis' in r) return false;
      const issues = (r.error.details.issues as unknown[]).length;
      return r.error.code === expectedCode[cls] && issues > 0 && r.error.details.issueCount === issues;
    };

    return fc.assert(
      fc.asyncProperty(
        validCaseArb,
        // Mode 0..2: faults of exactly one class. Mode 3: a mix; the expected class is the highest present.
        fc.integer({ min: 0, max: 3 }),
        fc.uniqueArray(faultIndexArb, { minLength: 1, maxLength: 4 }),
        fc.integer({ min: 0, max: SENTENCE_MUTATIONS.length - 1 }),
        fc.boolean(),
        fc.array(pickArb, { minLength: 6, maxLength: 6 }),
        async ({ sentences, output }, mode, indices, mi, withSentenceFault, picks) => {
          tick();
          const classes: IssueClass[] = ['segmentation', 'schema', 'integrity'];
          let o = structuredClone(output);
          let highest: IssueClass = 'integrity';
          const note = (c: IssueClass) => {
            if (rank[c] < rank[highest]) highest = c;
          };

          const wanted = mode === 3 ? null : classes[mode]!;
          const chosen = indices
            .map((fi) => FAULT_KINDS[fi]!)
            .filter((k) => wanted === null || k.cls === wanted);
          chosen.forEach((k, j) => {
            countFault('P15', k.name);
            note(k.cls);
            o = inject(o, k, picks[j]!);
          });
          // Segmentation faults are applied last so other faults still see the intact sentence list.
          if (wanted === 'segmentation' || (wanted === null && withSentenceFault)) {
            const m = SENTENCE_MUTATIONS[mi]!;
            countFault('P15', `sentence:${m.name}`);
            note('segmentation');
            m.apply(o, picks[4]!, picks[5]!);
          }
          if (wanted !== null && wanted !== 'segmentation' && chosen.length === 0) {
            // No fault of the wanted class was drawn; force one so every run exercises a class.
            const pool = FAULT_KINDS.filter((k) => k.cls === wanted);
            const k = pool[picks[0]! % pool.length]!;
            countFault('P15', k.name);
            note(k.cls);
            o = inject(o, k, picks[1]!);
          }
          if (wanted === null && chosen.length === 0 && !withSentenceFault) return true;
          return await checkFailure(o, sentences, highest);
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });
});
