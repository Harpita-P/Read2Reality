import { afterAll, describe, it } from 'vitest';
import fc from 'fast-check';
import { normalizeWhitespace, segmentStory } from './segmenter';

const NUM_RUNS = 200;
const runs = { P1: 0, P2: 0 };

const fragments = [
  '', ' ', '  ', '\n', '\r\n', '\n\n', '\r\n\r\n', '\t', '\u2028', '\u2029', '\u00A0',
  '.', '!', '?', '...', '\u2026', '?!', '!!!', '....',
  '"', "'", '\u201D', '\u2019', ')', ']', '}', '\u300D',
  '\u3002', '\uFF01', '\uFF1F', '\u4ECA\u65E5\u306F', '\u6797\u3055\u3093',
  'Mr.', 'Dr.', 'St.', 'e.g.', 'i.e.', 'vs.', 'A.', 'J. K.', 'Mrs.',
  '\uD83D\uDE00', '\uD83D\uDC69\u200D\uD83D\uDC67', '\uD800', '\uDC00', '\uDBFF',
  'cat', 'Tom', 'said', 'the', 'caf\u00E9', '3.5', '-', 'of',
];

const sourceArb: fc.Arbitrary<string> = fc.oneof(
  fc.constant(''),
  fc.stringOf(fc.constantFrom(' ', '\n', '\t', '\r', '\u2028', '\u00A0'), { maxLength: 12 }),
  fc.array(fc.constantFrom(...fragments), { maxLength: 30 }).map((a) => a.join('')),
  fc.array(fc.constantFrom(...fragments), { maxLength: 30 }).map((a) => a.join(' ')),
  fc.string16bits({ maxLength: 60 }),
  fc.fullUnicodeString({ maxLength: 60 }),
  fc.array(fc.oneof(fc.constantFrom(...fragments), fc.string16bits({ maxLength: 4 })), { maxLength: 25 }).map((a) =>
    a.join(''),
  ),
);

const isWs = (c: string): boolean => /\s/.test(c);

describe('Segmenter properties', () => {
  afterAll(() => {
    console.log(`[Segmenter PBT runs] ${JSON.stringify(runs)}`);
  });

  // Feature: storybook-intelligence, Property 1: Segmentation covers the source exactly once with sequential identity
  // **Validates: Requirements 2.2, 2.3, 2.5, 2.11**
  it('Property 1: Segmentation covers the source exactly once with sequential identity', () => {
    fc.assert(
      fc.property(sourceArb, (source) => {
        runs.P1++;
        const out = segmentStory(source);
        const again = segmentStory(source);
        expectDeepEqual(out, again);

        const hasContent = [...source].some((c) => !isWs(c));
        if (!hasContent) {
          if (out.length !== 0) throw new Error('expected no sentences');
          return;
        }
        if (out.length === 0) throw new Error('expected sentences');

        const coverage = new Array<number>(source.length).fill(0);
        let prevEnd = 0;
        out.forEach((s, k) => {
          if (s.id !== `s${k + 1}` || s.index !== k) throw new Error(`bad identity at ${k}`);
          const { start, end } = s.sourceRange;
          if (!(start >= prevEnd && end > start && end <= source.length)) throw new Error(`bad range at ${k}`);
          if (isWs(source[start]!) || isWs(source[end - 1]!)) throw new Error(`range not bounded at ${k}`);
          for (let p = start; p < end; p++) coverage[p]!++;
          prevEnd = end;
        });
        for (let p = 0; p < source.length; p++) {
          const expected = isWs(source[p]!) ? null : 1;
          if (expected === 1 && coverage[p] !== 1) throw new Error(`non-ws position ${p} covered ${coverage[p]}x`);
        }
        // Whitespace may only be covered when it lies strictly inside a range, which the bounds guarantee.
      }),
      { numRuns: NUM_RUNS },
    );
  });

  // Feature: storybook-intelligence, Property 2: Sentence text is the exact whitespace-normalized slice
  // **Validates: Requirements 2.4**
  it('Property 2: Sentence text is the exact whitespace-normalized slice', () => {
    fc.assert(
      fc.property(sourceArb, (source) => {
        runs.P2++;
        for (const s of segmentStory(source)) {
          const expected = normalizeWhitespace(source.slice(s.sourceRange.start, s.sourceRange.end));
          if (s.text !== expected) throw new Error(`text mismatch for ${s.id}`);
        }
      }),
      { numRuns: NUM_RUNS },
    );
  });
});

function expectDeepEqual(a: unknown, b: unknown): void {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error('segmentStory is not deterministic');
}
