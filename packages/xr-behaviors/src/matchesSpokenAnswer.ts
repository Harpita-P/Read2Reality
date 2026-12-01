/**
 * Spoken-answer matcher for See & Speak activities.
 *
 * Evaluates word identification only (did the child say the right word?), never
 * pronunciation quality. Pure, deterministic, no dependencies.
 *
 * Normalization (applied identically to transcripts and accepted answers):
 *  1. Unicode NFC, then locale-independent `toLowerCase()`, then NFC again, so
 *     precomposed and decomposed accents compare equal.
 *  2. Typographic apostrophes (U+2019, U+2018, U+02BC) become `'`.
 *  3. Every character that is not a Unicode letter (\p{L}), combining mark (\p{M}),
 *     Unicode number (\p{N}), apostrophe, hyphen-minus, or whitespace becomes a space.
 *     Non-ASCII letters (e.g. `é`, `ñ`, `ß`) are therefore word characters, not
 *     separators. No accent folding is done: `cafe` does not match `café`.
 *  4. Split on whitespace. Leading and trailing apostrophes/hyphens are trimmed from
 *     each token (so a quoted `'cat'` is `cat`); tokens left without a letter or
 *     digit (a lone `-` or `'`) are dropped.
 *  5. All leading articles `a`, `an`, `the` are dropped (repeatedly, so `a the cat`
 *     becomes `cat`). Articles elsewhere are kept.
 *
 * A transcript matches when some accepted answer's token sequence occurs contiguously
 * in the transcript tokens and that occurrence is not negated. An answer that
 * normalizes to no tokens never matches.
 *
 * Negation: an occurrence is rejected when a negation word (`not`, `no`, `never`,
 * `nope`, `nah`, `neither`, `nor`, or any word ending in `n't`, e.g. `isn't`) appears
 * among the NEGATION_WINDOW non-article tokens just before it. So "that's not a cat"
 * does not match `cat`, while "it's not a dog, it's a cat" still does.
 */

const ARTICLES: ReadonlySet<string> = new Set(['a', 'an', 'the']);

export function normalizeSpoken(text: string): string[] {
  const cleaned = text
    .normalize('NFC')
    .toLowerCase()
    .normalize('NFC')
    .replace(/[\u2019\u2018\u02BC]/gu, "'")
    .replace(/[^\p{L}\p{M}\p{N}'\-\s]/gu, ' ');
  const tokens: string[] = [];
  for (const raw of cleaned.split(/\s+/u)) {
    const token = raw.replace(/^['-]+|['-]+$/gu, '');
    if (token !== '' && /[\p{L}\p{N}]/u.test(token)) tokens.push(token);
  }
  let start = 0;
  while (start < tokens.length && ARTICLES.has(tokens[start]!)) start++;
  return start === 0 ? tokens : tokens.slice(start);
}

const NEGATIONS: ReadonlySet<string> = new Set(['not', 'no', 'never', 'nope', 'nah', 'neither', 'nor']);
const NEGATION_WINDOW = 2;

function isNegation(token: string): boolean {
  return NEGATIONS.has(token) || token.endsWith("n't");
}

/** True when a negation word is among the NEGATION_WINDOW non-article tokens before `start`. */
function isNegated(tokens: readonly string[], start: number): boolean {
  let seen = 0;
  for (let i = start - 1; i >= 0 && seen < NEGATION_WINDOW; i--) {
    if (ARTICLES.has(tokens[i]!)) continue;
    if (isNegation(tokens[i]!)) return true;
    seen++;
  }
  return false;
}

function containsRun(haystack: readonly string[], needle: readonly string[]): boolean {
  if (needle.length === 0 || needle.length > haystack.length) return false;
  for (let i = 0; i + needle.length <= haystack.length; i++) {
    let j = 0;
    while (j < needle.length && haystack[i + j] === needle[j]) j++;
    if (j === needle.length && !isNegated(haystack, i)) return true;
  }
  return false;
}

export function matchesSpokenAnswer(transcript: string, acceptedAnswers: readonly string[]): boolean {
  const tokens = normalizeSpoken(transcript);
  if (tokens.length === 0) return false;
  return acceptedAnswers.some((answer) => containsRun(tokens, normalizeSpoken(answer)));
}
