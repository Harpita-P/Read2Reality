/* eslint-disable @typescript-eslint/no-explicit-any */
import { afterAll, describe, expect, it } from 'vitest';
import fc from 'fast-check';
import type { StorybookAnalysis } from '@wonderpages/shared';
import { compileScenePlan } from '../src/planning/compiler';
import { normalizeWord, toLetterSequence } from '../src/planning/wordBuilding';
import { ANALYSIS } from './support/scenePlanArbitrary';
import { compilableIntentArb } from './support/compilableIntent';

const NUM_RUNS = 150;
const runCounts: Record<string, number> = { P20: 0, P21: 0, P22: 0 };
afterAll(() => {
  console.log(`[WordBuilding PBT runs] ${JSON.stringify(runCounts)}`);
});

const sortedChars = (s: string): string => Array.from(s).sort().join('');
const lettersArb = (minLength: number, maxLength: number) =>
  fc.array(fc.constantFrom(...'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('')), { minLength, maxLength }).map((cs) => cs.join(''));

/** The fixed analysis plus one extra vocabulary word on the kitten in sentence s1. */
function analysisWith(word: string): StorybookAnalysis {
  return {
    ...ANALYSIS,
    vocabulary: [...ANALYSIS.vocabulary, { word, sentenceIds: ['s1'], entitySlugs: ['kitten'] }],
  };
}

/** A compilable intent whose sentence s1 holds only a word-building activity for `word`. */
function intentWithWord(base: any, word: string): any {
  const intent = structuredClone(base);
  for (const sentence of intent.sentences.slice(1)) sentence.activities = sentence.activities.filter((a: any) => a.category !== 'word-building');
  intent.sentences[0].activities = [{ category: 'word-building', word, entitySlug: 'kitten', grounding: 'sentence' }];
  return intent;
}

describe('word-building normalization properties', () => {
  // Feature: scene-interaction-planner, Property 20: Word normalization preserves the A-Z letter multiset including repeats
  it('Property 20: Word normalization preserves the A-Z letter multiset including repeats', () => {
    fc.assert(
      fc.property(
        lettersArb(2, 10),
        (word) => {
          runCounts.P20!++;
          const r = normalizeWord(word);
          expect(r.ok).toBe(true);
          if (!r.ok) return;
          expect(r.letters).toBe(r.letters.toUpperCase());
          expect(r.letters).toMatch(/^[A-Z]+$/);
          expect(sortedChars(r.letters)).toBe(sortedChars(word.toUpperCase()));
          expect(r.letters).toHaveLength(word.length);
        },
      ),
      { numRuns: NUM_RUNS, examples: [['apple'], ['APPLE'], ['aPpLe'], ['aa']] },
    );
    expect(normalizeWord('apple')).toEqual({ ok: true, letters: 'APPLE' }); // two Ps survive
    expect(toLetterSequence('APPLE')).toEqual({ letters: 'APPLE', slotCount: 5 });
  });

  // Feature: scene-interaction-planner, Property 21: Letter-sequence length outside the configured bound is always rejected
  it('Property 21: Letter-sequence length outside the configured bound is always rejected', () => {
    const outside = fc.oneof(lettersArb(0, 1), lettersArb(11, 40));
    fc.assert(
      fc.property(fc.tuple(outside, lettersArb(2, 10)), ([bad, good]) => {
        runCounts.P21!++;
        expect(normalizeWord(bad)).toEqual({ ok: false, reason: 'length' });
        expect(normalizeWord(good).ok).toBe(true);
      }),
      { numRuns: NUM_RUNS, examples: [[['', 'ab']], [['a', 'ab']], [['abcdefghijk', 'abcdefghij']]] },
    );
  });

  // Feature: scene-interaction-planner, Property 21 (end to end): compile reports SCHEMA_INVALID for out-of-bound lengths
  it('Property 21: compileScenePlan reports SCHEMA_INVALID outside [2, 10] and accepts inside', () => {
    fc.assert(
      fc.property(compilableIntentArb, fc.oneof(lettersArb(1, 1), lettersArb(11, 20)), lettersArb(2, 10), (base, bad, good) => {
        runCounts.P21!++;
        const rejected = compileScenePlan(intentWithWord(base, bad), analysisWith(bad));
        expect(rejected.ok).toBe(false);
        if (!rejected.ok) expect(rejected.error.code).toBe('SCHEMA_INVALID');
        const accepted = compileScenePlan(intentWithWord(base, good), analysisWith(good));
        expect(accepted.ok).toBe(true);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  // Feature: scene-interaction-planner, Property 22: Any character outside A-Z causes rejection
  it('Property 22: Any character outside A-Z causes rejection', () => {
    // Characters whose uppercase form is not a plain A-Z letter sequence, plus non-letters.
    const nonAz = fc
      .oneof(
        fc.constantFrom('é', 'ñ', 'ü', 'ç', 'ø', '1', '9', ' ', '-', "'", '.', '_', 'é', '字', '😀', '\n'),
        fc.string({ unit: 'binary', minLength: 1, maxLength: 1 }),
      )
      .filter((c) => !/^[A-Z]+$/.test(c.toUpperCase()));
    fc.assert(
      fc.property(lettersArb(0, 4), nonAz, lettersArb(0, 4), (pre, bad, post) => {
        runCounts.P22!++;
        expect(normalizeWord(pre + bad + post)).toEqual({ ok: false, reason: 'char' });
      }),
      { numRuns: NUM_RUNS },
    );
  });

  // Feature: scene-interaction-planner, Property 22 (end to end): compile reports SCHEMA_INVALID for a bad character
  it('Property 22: compileScenePlan reports SCHEMA_INVALID for a word with a character outside A-Z', () => {
    fc.assert(
      fc.property(compilableIntentArb, lettersArb(1, 3), fc.constantFrom('1', ' ', '-', 'é', 'ß', '字'), lettersArb(1, 3), (base, pre, bad, post) => {
        runCounts.P22!++;
        const word = pre + bad + post;
        const r = compileScenePlan(intentWithWord(base, word), analysisWith(word));
        expect(r.ok).toBe(false);
        if (!r.ok) expect(r.error.code).toBe('SCHEMA_INVALID');
      }),
      { numRuns: NUM_RUNS },
    );
  });
});

describe('word-building examples', () => {
  it('is strict about ASCII: ß and dotless ı are rejected even though their uppercase forms are letters', () => {
    expect(normalizeWord('ßa')).toEqual({ ok: false, reason: 'char' });
    expect(normalizeWord('ıa')).toEqual({ ok: false, reason: 'char' });
  });
  it('checks characters before length', () => {
    expect(normalizeWord('é')).toEqual({ ok: false, reason: 'char' });
    expect(normalizeWord('')).toEqual({ ok: false, reason: 'length' });
  });
  it('accepts the boundary lengths 2 and 10', () => {
    expect(normalizeWord('ab').ok).toBe(true);
    expect(normalizeWord('abcdefghij').ok).toBe(true);
    expect(normalizeWord('abcdefghijk').ok).toBe(false);
  });
});
