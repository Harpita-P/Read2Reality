import { afterAll, describe, it } from 'vitest';
import fc from 'fast-check';
import { matchesSpokenAnswer } from '../src/matchesSpokenAnswer';

const NUM_RUNS = 200;
const runCounts: Record<string, number> = { P24: 0, P25: 0, P26: 0 };
afterAll(() => {
  console.log(`[Matcher PBT runs] ${JSON.stringify(runCounts)}`);
});

const ARTICLES = ['a', 'an', 'the'];
const isArticle = (w: string) => ARTICLES.includes(w);

/** Separator made of punctuation and spaces only (never apostrophe/hyphen), at least one char. */
const sepArb = fc
  .array(fc.constantFrom(' ', ' ', ',', '.', '!', '?', ';', ':', '"', '(', ')', '\u2014', '\u2026', '\t'), {
    minLength: 1,
    maxLength: 4,
  })
  .map((p) => p.join(''));
const edgePunctArb = fc
  .array(fc.constantFrom(' ', ',', '.', '!', '?', '"', '\u2014'), { maxLength: 3 })
  .map((p) => p.join(''));

/** Words over a letter alphabet (ASCII plus accented letters), never an article. */
const answerWordArb = fc
  .stringOf(fc.constantFrom(...'abcdefghijklmnoprstuvwxy', 'é', 'ñ'), { minLength: 1, maxLength: 7 })
  .filter((w) => !isArticle(w));
const answerArb = fc.array(answerWordArb, { minLength: 1, maxLength: 3 });
const caseArb = (w: string) => fc.constantFrom(w, w.toUpperCase(), w[0]!.toUpperCase() + w.slice(1));
const cased = (words: string[]) => fc.tuple(...words.map(caseArb));
const joinWith = (words: string[], seps: string[]) =>
  words.map((w, i) => (i === 0 ? w : (seps[i - 1] ?? ' ') + w)).join('');

describe('matchesSpokenAnswer properties', () => {
  // Feature: scene-interaction-planner, Property 24: Any accepted answer embedded in surrounding words matches
  it('Property 24: Any accepted answer embedded in surrounding words matches', () => {
    fc.assert(
      fc.property(
        fc.array(answerArb, { minLength: 1, maxLength: 4 }),
        fc.nat(),
        fc.array(fc.string({ maxLength: 8 }), { maxLength: 4 }),
        fc.array(fc.string({ maxLength: 8 }), { maxLength: 4 }),
        fc.array(sepArb, { minLength: 8, maxLength: 8 }),
        edgePunctArb,
        edgePunctArb,
        fc.nat(),
        (answers, pick, before, after, seps, lead, trail, caseSeed) => {
          runCounts.P24!++;
          const chosen = answers[pick % answers.length]!;
          const cs = chosen.map((w, i) => (caseSeed >> i) % 3);
          const variants = chosen.map((w, i) =>
            cs[i] === 0 ? w : cs[i] === 1 ? w.toUpperCase() : w[0]!.toUpperCase() + w.slice(1),
          );
          // surrounding words contain only letters/spaces so they cannot swallow the answer
          const NEG = /^(not|no|never|nope|nah|neither|nor|.*n't)$/i;
          const clean = (s: string) => {
            const w = s.replace(/[^a-z ]/gi, '').trim();
            // negation words would (correctly) reject the match; keep fillers neutral
            return w.split(/\s+/).filter((x) => x && !NEG.test(x)).join(' ') || 'zz';
          };
          const words = [...before.map(clean), joinWith(variants, seps), ...after.map(clean)];
          const transcript = lead + joinWith(words, seps.slice(4)) + trail;
          const list = answers.map((a) => a.join(' '));
          return matchesSpokenAnswer(transcript, list) === true;
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  // Feature: scene-interaction-planner, Property 25: A transcript containing no accepted answer as a whole word never matches
  it('Property 25: A transcript containing no accepted answer as a whole word never matches', () => {
    // Answer words never contain 'z'; transcript words either contain 'z' (substring-style
    // mutations of answer words) or come from a disjoint alphabet, so no token equals an answer word.
    const noZ = fc
      .stringOf(fc.constantFrom(...'abcdefghijklmnoprstuvwxy'), { minLength: 1, maxLength: 7 })
      .filter((w) => !isArticle(w));
    const mutated = (words: string[]) =>
      fc.tuple(fc.constantFrom(...words), fc.constantFrom('prefix', 'suffix', 'infix'), fc.nat()).map(([w, kind, n]) =>
        kind === 'prefix' ? 'z' + w : kind === 'suffix' ? w + 'z' : w.slice(0, n % w.length) + 'z' + w.slice(n % w.length),
      );
    fc.assert(
      fc.property(
        fc.array(fc.array(noZ, { minLength: 1, maxLength: 3 }), { minLength: 1, maxLength: 4 }),
        fc.constantFrom<string[]>([], [''], ['!!', 'the'], ['a an', '   ']),
        fc.integer({ min: 0, max: 10 }),
        fc.nat(),
        fc.array(sepArb, { minLength: 12, maxLength: 12 }),
        edgePunctArb,
        (answers, deadAnswers, len, seed, seps, lead) => {
          runCounts.P25!++;
          const vocab = [...new Set(answers.flat())];
          const filler = fc.sample(fc.stringOf(fc.constantFrom('z', 'Z'), { minLength: 1, maxLength: 5 }), {
            numRuns: 1,
            seed,
          })[0]!;
          const mutations = fc.sample(mutated(vocab), { numRuns: Math.max(len, 1), seed });
          const words = Array.from({ length: len }, (_, i) =>
            i % 3 === 2 ? filler : i % 3 === 1 ? 'the' : mutations[i % mutations.length]!,
          );
          const transcript = lead + joinWith(words, seps);
          const list = [...answers.map((a) => a.join(' ')), ...deadAnswers];
          return matchesSpokenAnswer(transcript, list) === false;
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  // Feature: scene-interaction-planner, Property 26: Articles and punctuation never change the matcher result
  it('Property 26: Articles and punctuation never change the matcher result', () => {
    const vocab = ['cat', 'dog', 'the', 'a', 'an', 'kitten', "it's", 'ice-cream', 'café', 'bear', 'teddy', 'x1'];
    const wordArb = fc.oneof(fc.constantFrom(...vocab), answerWordArb);
    fc.assert(
      fc.property(
        fc.array(wordArb, { maxLength: 8 }),
        fc.array(fc.tuple(fc.nat(), fc.integer({ min: 1, max: 3 })), { maxLength: 4 }),
        fc.array(wordArb, { maxLength: 2 }),
        fc.array(fc.constantFrom(...ARTICLES), { minLength: 1, maxLength: 3 }),
        fc.array(sepArb, { minLength: 10, maxLength: 10 }),
        edgePunctArb,
        fc.boolean(),
        (words, slices, extraAnswerWords, articles, seps, lead, upper) => {
          runCounts.P26!++;
          const original = words.join(' ');
          // Answers: slices of the transcript (likely matches) plus unrelated ones (likely misses).
          const answers = slices.map(([start, n]) =>
            words.slice(words.length === 0 ? 0 : start % words.length, (words.length === 0 ? 0 : start % words.length) + n).join(' '),
          );
          answers.push(extraAnswerWords.join(' '));
          const prefix = articles.map((a) => (upper ? a.toUpperCase() : a));
          const variant = lead + joinWith([...prefix, ...words], seps) + '!';
          const base = matchesSpokenAnswer(original, answers);
          return matchesSpokenAnswer(variant, answers) === base && matchesSpokenAnswer(joinWith(words, seps), answers) === base;
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });
});
