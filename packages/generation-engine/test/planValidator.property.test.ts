/* eslint-disable @typescript-eslint/no-explicit-any */
import { afterAll, describe, expect, it } from 'vitest';
import fc from 'fast-check';
import type { PlanValidationIssueCode } from '@wonderpages/shared';
import { validateGenerationPrompt, validateScenePlanIntent } from '../src/planning/validator';
import {
  ANALYSIS,
  ANSWER_CONTROLS,
  ANSWER_FAULTS,
  CATEGORY_FAULTS,
  DANGLING_FAULTS,
  DENY_PHRASES,
  GATED_RELATIONS,
  GROUNDING_FAULTS,
  HINT_CONTROLS,
  HINT_FAULTS,
  appendActivity,
  configureClearance,
  configureGatedRelation,
  safePrompt,
  validIntentArb,
  type FaultKind,
} from './support/scenePlanArbitrary';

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
  console.log(`[PlanValidator PBT runs] ${JSON.stringify(runCounts)}`);
  console.log(`[PlanValidator PBT fault coverage] ${JSON.stringify(faultCounts)}`);
});

function issuesOf(intent: unknown) {
  const r = validateScenePlanIntent(structuredClone(intent), ANALYSIS);
  return r.ok ? [] : r.issues;
}
const codesOf = (issues: ReadonlyArray<{ code: string }>): string[] => [...new Set(issues.map((i) => i.code))].sort();
const sorted = (codes: readonly string[]): string[] => [...codes].sort();

/** A fixed valid intent used as the seed for `examples`, so every fault kind runs at least once. */
const exampleIntent = fc.sample(validIntentArb, { numRuns: 1, seed: 20240501 })[0]!;

/** Runs `check` for every fault index once (via examples) and then for random draws. */
function assertForFaults(
  prop: string,
  faults: readonly FaultKind[],
  body: (intent: any, fault: FaultKind, n: number) => void,
): void {
  fc.assert(
    fc.property(validIntentArb, fc.integer({ min: 0, max: faults.length - 1 }), fc.nat({ max: 10_000 }), (intent, k, n) => {
      const fault = faults[k]!;
      countFault(prop, fault.name);
      body(intent, fault, n);
    }),
    {
      numRuns: NUM_RUNS,
      examples: faults.map((_, k) => [exampleIntent, k, k * 7 + 1] as [any, number, number]),
    },
  );
}

function expectExactFault(intent: any, fault: FaultKind, n: number, exact = true): void {
  const faulty = structuredClone(intent);
  const prefix = fault.apply(faulty, n);
  const issues = issuesOf(faulty);
  if (issues.length === 0) throw new Error(`fault "${fault.name}" was not detected`);
  const codes = codesOf(issues);
  if (exact) {
    expect(codes, `fault "${fault.name}": ${JSON.stringify(issues)}`).toEqual(sorted(fault.codes));
  } else {
    for (const c of fault.codes) expect(codes, `fault "${fault.name}": ${JSON.stringify(issues)}`).toContain(c);
  }
  if (prefix !== undefined) {
    for (const i of issues) {
      expect(i.path.startsWith(prefix), `issue path ${i.path} outside ${prefix}`).toBe(true);
    }
  }
}

function expectControlValid(intent: any, fault: FaultKind, n: number): void {
  if (!fault.control) return;
  const c = structuredClone(intent);
  fault.control(c, n);
  const issues = issuesOf(c);
  expect(issues, `control for "${fault.name}"`).toEqual([]);
}

describe('scene plan validator properties', () => {
  it('sanity: generated valid intents are accepted', () => {
    const tick = counter('sanity');
    fc.assert(
      fc.property(validIntentArb, (intent) => {
        tick();
        const issues = issuesOf(intent);
        if (issues.length > 0) throw new Error(`unexpected issues: ${JSON.stringify(issues)}`);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  // Feature: scene-interaction-planner, Property 3: Affordance-gated relations are rejected exactly when the affordance is missing
  it('Property 3: Affordance-gated relations are rejected exactly when the affordance is missing', () => {
    const tick = counter('P3');
    fc.assert(
      fc.property(
        validIntentArb,
        fc.integer({ min: 0, max: GATED_RELATIONS.length - 1 }),
        fc.nat({ max: 10_000 }),
        (intent, k, n) => {
          tick();
          const relation = GATED_RELATIONS[k]!;
          countFault('P3', relation);
          // requirement present -> valid
          const ok = structuredClone(intent) as any;
          configureGatedRelation(ok, relation, true, n);
          expect(issuesOf(ok), `${relation} satisfied`).toEqual([]);
          // exactly that requirement removed -> PLACEMENT_UNRESOLVABLE only, inside the activity
          const bad = structuredClone(intent) as any;
          const path = configureGatedRelation(bad, relation, false, n);
          const issues = issuesOf(bad);
          expect(codesOf(issues), `${relation} missing: ${JSON.stringify(issues)}`).toEqual(['PLACEMENT_UNRESOLVABLE']);
          for (const i of issues) expect(i.path.startsWith(path)).toBe(true);
        },
      ),
      {
        numRuns: NUM_RUNS,
        examples: GATED_RELATIONS.map((_, k) => [exampleIntent, k, k + 3] as [any, number, number]),
      },
    );
  });

  // Feature: scene-interaction-planner, Property 4: Clearance and elevation boundaries for under and below are enforced at the configured threshold
  it('Property 4: Clearance and elevation boundaries for under and below are enforced at the configured threshold', () => {
    const tick = counter('P4');
    fc.assert(
      fc.property(
        validIntentArb,
        fc.constantFrom('under' as const, 'below' as const),
        fc.integer({ min: -4, max: 10 }),
        fc.boolean(),
        fc.nat({ max: 10_000 }),
        (intent, relation, delta, viaElevation, n) => {
          tick();
          countFault('P4', `${relation}${relation === 'under' ? (viaElevation ? '/elevation' : '/clearance') : ''}/${delta < 0 ? 'below' : delta === 0 ? 'equal' : 'above'}`);
          const i = structuredClone(intent) as any;
          const path = configureClearance(i, relation, delta, viaElevation, n);
          const issues = issuesOf(i);
          if (delta < 0) {
            expect(codesOf(issues), JSON.stringify(issues)).toEqual(['PLACEMENT_UNRESOLVABLE']);
            for (const x of issues) expect(x.path.startsWith(path)).toBe(true);
          } else {
            expect(issues).toEqual([]);
          }
        },
      ),
      {
        numRuns: NUM_RUNS,
        examples: [
          [exampleIntent, 'under', -1, false, 0],
          [exampleIntent, 'under', 0, false, 1],
          [exampleIntent, 'under', -1, true, 2],
          [exampleIntent, 'under', 0, true, 3],
          [exampleIntent, 'below', -1, false, 4],
          [exampleIntent, 'below', 0, false, 5],
        ] as Array<[any, 'under' | 'below', number, boolean, number]>,
      },
    );
  });

  // Feature: scene-interaction-planner, Property 6: Activity fields matching a different category than declared are always rejected
  it('Property 6: Activity fields matching a different category than declared are always rejected', () => {
    const tick = counter('P6');
    assertForFaults('P6', CATEGORY_FAULTS, (intent, fault, n) => {
      tick();
      // The substituted field set may also trip other checks (the template entities need not
      // belong to the host sentence), so assert that the mismatch is reported, inside the activity.
      expectExactFault(intent, fault, n, false);
    });
  });

  // Feature: scene-interaction-planner, Property 7: Grounding violations are detected for both grounding kinds
  it('Property 7: Grounding violations are detected for both grounding kinds', () => {
    const tick = counter('P7');
    assertForFaults('P7', GROUNDING_FAULTS, (intent, fault, n) => {
      tick();
      expectExactFault(intent, fault, n);
      expectControlValid(intent, fault, n);
    });
  });

  // Feature: scene-interaction-planner, Property 8: Dangling entity references are always detected
  it('Property 8: Dangling entity references are always detected', () => {
    const tick = counter('P8');
    assertForFaults('P8', DANGLING_FAULTS, (intent, fault, n) => {
      tick();
      expectExactFault(intent, fault, n);
    });
  });

  // Feature: scene-interaction-planner, Property 9: See & Speak accepted answers are validated exactly
  it('Property 9: See & Speak accepted answers are validated exactly', () => {
    const tick = counter('P9');
    fc.assert(
      fc.property(
        validIntentArb,
        fc.integer({ min: 0, max: ANSWER_FAULTS.length + ANSWER_CONTROLS.length - 1 }),
        fc.nat({ max: 10_000 }),
        (intent, k, n) => {
          tick();
          if (k < ANSWER_FAULTS.length) {
            const fault = ANSWER_FAULTS[k]!;
            countFault('P9', fault.name);
            expectExactFault(intent, fault, n);
          } else {
            const idx = k - ANSWER_FAULTS.length;
            countFault('P9', `control${idx}`);
            const c = structuredClone(intent) as any;
            appendActivity(c, 0, ANSWER_CONTROLS[idx]!(n));
            expect(issuesOf(c), `answer control ${idx}`).toEqual([]);
          }
        },
      ),
      {
        numRuns: NUM_RUNS,
        examples: [...ANSWER_FAULTS, ...ANSWER_CONTROLS].map((_, k) => [exampleIntent, k, k * 5 + 2] as [any, number, number]),
      },
    );
  });

  // Feature: scene-interaction-planner, Property 10: See & Speak hint and nonverbal alternative are validated exactly
  it('Property 10: See & Speak hint and nonverbal alternative are validated exactly', () => {
    const tick = counter('P10');
    fc.assert(
      fc.property(
        validIntentArb,
        fc.integer({ min: 0, max: HINT_FAULTS.length + HINT_CONTROLS.length - 1 }),
        fc.nat({ max: 10_000 }),
        (intent, k, n) => {
          tick();
          if (k < HINT_FAULTS.length) {
            const fault = HINT_FAULTS[k]!;
            countFault('P10', fault.name);
            expectExactFault(intent, fault, n);
          } else {
            const idx = k - HINT_FAULTS.length;
            countFault('P10', `control${idx}`);
            const c = structuredClone(intent) as any;
            appendActivity(c, 0, HINT_CONTROLS[idx]!(n));
            expect(issuesOf(c), `hint control ${idx}`).toEqual([]);
          }
        },
      ),
      {
        numRuns: NUM_RUNS,
        examples: [...HINT_FAULTS, ...HINT_CONTROLS].map((_, k) => [exampleIntent, k, k * 3 + 1] as [any, number, number]),
      },
    );
  });

  // Feature: scene-interaction-planner, Property 14: Sound duration outside the configured bound is always rejected, inside is always accepted
  it('Property 14: Sound duration outside the configured bound is always rejected, inside is always accepted', () => {
    const tick = counter('P14');
    const durationArb = fc.oneof(
      fc.double({ min: 0.5, max: 10, noNaN: true }),
      fc.double({ min: -1e6, max: 0.5, maxExcluded: true, noNaN: true }),
      fc.double({ min: 10, max: 1e6, minExcluded: true, noNaN: true }),
      fc.constantFrom(0.5, 10, 0.4999999, 10.0000001, 0, -1),
    );
    fc.assert(
      fc.property(validIntentArb, fc.integer({ min: 0, max: 1 }), durationArb, (intent, which, d) => {
        tick();
        const inside = d >= 0.5 && d <= 10;
        countFault('P14', inside ? 'inside' : 'outside');
        const i = structuredClone(intent) as any;
        i.sounds[which].durationSeconds = d;
        const issues = issuesOf(i);
        if (inside) {
          expect(issues).toEqual([]);
        } else {
          expect(codesOf(issues), JSON.stringify(issues)).toEqual(['LIMIT_EXCEEDED']);
          expect(issues[0]!.path).toBe(`sounds[${which}].durationSeconds`);
        }
      }),
      {
        numRuns: NUM_RUNS,
        examples: [
          [exampleIntent, 0, 0.5],
          [exampleIntent, 1, 10],
          [exampleIntent, 0, 0.4999999],
          [exampleIntent, 1, 10.0000001],
        ] as Array<[any, number, number]>,
      },
    );
  });

  // Feature: scene-interaction-planner, Property 15: Generation prompts are bounded plain text
  it('Property 15: Generation prompts are bounded plain text', () => {
    const tick = counter('P15');
    const MAX = { sound: 200, asset: 400 } as const;
    // Independent oracle for the documented criteria.
    const oracle = (t: string, kind: 'sound' | 'asset'): boolean =>
      t.length >= 3 &&
      t.length <= MAX[kind] &&
      !t.includes('://') &&
      !/www\./i.test(t) &&
      !/[<>]/.test(t) &&
      !/[\p{Cc}\u2028\u2029]/u.test(t) &&
      !DENY_PHRASES.some((p) => t.toLowerCase().includes(p.toLowerCase()));

    const idxArb = fc.array(fc.nat({ max: 1000 }), { minLength: 1, maxLength: 12 });
    const kindArb = fc.constantFrom('sound' as const, 'asset' as const);
    const variants = [
      'valid',
      'tooShort',
      'tooLong',
      'url',
      'www',
      'lt',
      'gt',
      'control',
      'deny',
      'randomUnicode',
    ] as const;
    const caseArb = fc
      .tuple(kindArb, idxArb, fc.constantFrom(...variants), fc.nat({ max: 10_000 }), fc.fullUnicodeString({ maxLength: 60 }))
      .map(([kind, idx, variant, n, uni]) => {
        const max = MAX[kind];
        const len = 3 + (n % (max - 2));
        let text = safePrompt(idx, len);
        const insert = (s: string) => {
          const at = n % Math.max(1, text.length - 1);
          return `${text.slice(0, at)} ${s} ${text.slice(at + 1)}`;
        };
        switch (variant) {
          case 'tooShort':
            text = safePrompt(idx, n % 3);
            break;
          case 'tooLong':
            text = safePrompt(idx, max + 1 + (n % 50));
            break;
          case 'url':
            text = insert(['http://x.test', 'https://a.b/c', 'ftp://h'][n % 3]!);
            break;
          case 'www':
            text = insert(['www.example', 'WWW.example', 'Www.x'][n % 3]!);
            break;
          case 'lt':
            text = insert('<b>');
            break;
          case 'gt':
            text = insert('a > b');
            break;
          case 'control':
            text = insert(['\n', '\t', '\u0000', '\u007f', '\u0085', '\u2028'][n % 6]!);
            break;
          case 'deny':
            text = insert(DENY_PHRASES[n % DENY_PHRASES.length]!);
            break;
          case 'randomUnicode':
            text = uni;
            break;
          default:
            break;
        }
        return { kind, text, variant };
      });

    fc.assert(
      fc.property(validIntentArb, caseArb, fc.boolean(), (intent, { kind, text, variant }, viaIntent) => {
        tick();
        countFault('P15', variant);
        const expected = oracle(text, kind);
        const direct = validateGenerationPrompt(text, kind);
        expect(direct.ok, `direct: ${JSON.stringify(text)}`).toBe(expected);
        if (viaIntent) {
          const i = structuredClone(intent) as any;
          if (kind === 'sound') i.sounds[0].prompt = text;
          else i.assets[1].source = { kind: 'generate', prompt: text };
          const r = validateScenePlanIntent(i, ANALYSIS);
          expect(r.ok, `intent: ${JSON.stringify(text)}`).toBe(expected);
          if (r.ok) {
            // accepted prompts pass through unchanged
            const got = kind === 'sound' ? r.intent.sounds[0]!.prompt : (r.intent.assets[1]!.source as any).prompt;
            expect(got).toBe(text);
          } else {
            const path = kind === 'sound' ? 'sounds[0].prompt' : 'assets[1].source.prompt';
            expect(r.issues.every((x) => x.path === path)).toBe(true);
          }
        }
      }),
      {
        numRuns: NUM_RUNS,
        examples: variants.map((v, k) => [exampleIntent, { kind: k % 2 ? 'sound' : 'asset', text: v === 'valid' ? 'A soft kitten meow' : v === 'tooShort' ? 'ab' : v === 'tooLong' ? 'x'.repeat(401) : v === 'url' ? 'see http://x.test now' : v === 'www' ? 'visit www.x.com now' : v === 'lt' ? 'a <b> c' : v === 'gt' ? 'a > b' : v === 'control' ? 'two\nlines' : v === 'deny' ? 'please make a kitten' : 'ok 🙂 text', variant: v }, true] as [any, any, boolean]),
      },
    );
  });

  it('every injected fault kind was exercised', () => {
    const expectKinds = (prop: string, names: string[]) => {
      for (const n of names) {
        expect(faultCounts[prop]?.[n] ?? 0, `${prop}:${n}`).toBeGreaterThan(0);
      }
    };
    expectKinds('P3', [...GATED_RELATIONS]);
    expectKinds('P6', CATEGORY_FAULTS.map((f) => f.name));
    expectKinds('P7', GROUNDING_FAULTS.map((f) => f.name));
    expectKinds('P8', DANGLING_FAULTS.map((f) => f.name));
    expectKinds('P9', ANSWER_FAULTS.map((f) => f.name));
    expectKinds('P10', HINT_FAULTS.map((f) => f.name));
    expectKinds('P14', ['inside', 'outside']);
    expectKinds('P15', ['valid', 'tooShort', 'tooLong', 'url', 'www', 'lt', 'gt', 'control', 'deny', 'randomUnicode']);
    for (const [prop, n] of Object.entries(runCounts)) expect(n, prop).toBeGreaterThanOrEqual(100);
  });
});

// Type-level reference so unused-import linting keeps the code type exported for readers.
export type _Code = PlanValidationIssueCode;
