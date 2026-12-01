import { afterAll, describe, it } from 'vitest';
import fc from 'fast-check';
import type { SegmentedSentence } from '@wonderpages/shared';
import { buildPrompt } from '../src/analysis/prompt';

const NUM_RUNS = 150;
const runCounts: Record<string, number> = { P6: 0 };

afterAll(() => {
  console.log(`[Prompt PBT runs] ${JSON.stringify(runCounts)}`);
});

const CLOSE = '</story_text>';
const OPEN = '<story_text>\n';

const textArb = fc.oneof(
  fc.string({ maxLength: 60 }),
  fc.fullUnicodeString({ maxLength: 40 }),
  fc
    .array(fc.constantFrom('<', '>', '&', CLOSE, '<story_text>', '"', '\\', '\n', 'word', ' '), { maxLength: 8 })
    .map((p) => p.join('')),
);

const sentencesArb: fc.Arbitrary<SegmentedSentence[]> = fc.array(textArb, { maxLength: 8 }).map((texts) =>
  texts.map((text, i) => ({ id: `s${i + 1}`, index: i, text, sourceRange: { start: 0, end: text.length } })),
);

describe('prompt builder properties', () => {
  // Feature: storybook-intelligence, Property 6: Prompt embedding is round-trip safe against injection
  it('Property 6: Prompt embedding is round-trip safe against injection', () => {
    fc.assert(
      fc.property(sentencesArb, (sentences) => {
        runCounts.P6!++;
        const prompt = buildPrompt(sentences);
        if (prompt.split(CLOSE).length - 1 !== 1) return false;
        if (!prompt.startsWith(OPEN) || !prompt.endsWith(CLOSE)) return false;
        const body = prompt.slice(OPEN.length, prompt.length - CLOSE.length - 1);
        if (/[<>&]/.test(body)) return false;
        const parsed = JSON.parse(body) as Array<{ id: string; index: number; text: string }>;
        return (
          parsed.length === sentences.length &&
          parsed.every((r, i) => {
            const s = sentences[i]!;
            return Object.keys(r).join() === 'id,index,text' && r.id === s.id && r.index === s.index && r.text === s.text;
          })
        );
      }),
      { numRuns: NUM_RUNS },
    );
  });
});
