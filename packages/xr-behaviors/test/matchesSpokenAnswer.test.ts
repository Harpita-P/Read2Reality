import { describe, expect, it } from 'vitest';
import { matchesSpokenAnswer, normalizeSpoken } from '../src/matchesSpokenAnswer';

describe('normalizeSpoken', () => {
  it('lowercases, strips punctuation, keeps apostrophes and hyphens', () => {
    expect(normalizeSpoken("It's a KITTEN!")).toEqual(["it's", 'a', 'kitten']);
    expect(normalizeSpoken('ice-cream, please.')).toEqual(['ice-cream', 'please']);
  });

  it('drops all leading articles only', () => {
    expect(normalizeSpoken('The cat')).toEqual(['cat']);
    expect(normalizeSpoken('a an the cat a dog')).toEqual(['cat', 'a', 'dog']);
    expect(normalizeSpoken('the')).toEqual([]);
  });

  it('treats non-ASCII letters as word characters and unifies NFC/NFD', () => {
    expect(normalizeSpoken('Café')).toEqual(['café']);
    expect(normalizeSpoken('cafe\u0301')).toEqual(['café']);
    expect(normalizeSpoken('niño—cat')).toEqual(['niño', 'cat']);
    expect(normalizeSpoken('it\u2019s')).toEqual(["it's"]);
  });

  it('trims edge apostrophes/hyphens and drops symbol-only tokens', () => {
    expect(normalizeSpoken("'cat' - dog")).toEqual(['cat', 'dog']);
  });
});

describe('matchesSpokenAnswer', () => {
  it('matches an answer inside a sentence', () => {
    expect(matchesSpokenAnswer("It's a kitten!", ['kitten', 'cat'])).toBe(true);
  });
  it('matches with a leading article on transcript or answer', () => {
    expect(matchesSpokenAnswer('the cat', ['cat'])).toBe(true);
    expect(matchesSpokenAnswer('cat', ['the cat'])).toBe(true);
  });
  it('matches multi-word answers contiguously only', () => {
    expect(matchesSpokenAnswer('I see a teddy bear!', ['teddy bear'])).toBe(true);
    expect(matchesSpokenAnswer('teddy and bear', ['teddy bear'])).toBe(false);
    expect(matchesSpokenAnswer('bear teddy', ['teddy bear'])).toBe(false);
  });
  it('does not match substrings of longer words', () => {
    expect(matchesSpokenAnswer('concatenate', ['cat'])).toBe(false);
    expect(matchesSpokenAnswer('cats', ['cat'])).toBe(false);
  });
  it('does not fold accents', () => {
    expect(matchesSpokenAnswer('cafe', ['café'])).toBe(false);
    expect(matchesSpokenAnswer('CAFÉ!', ['café'])).toBe(true);
  });
  it('returns false for empty transcript, empty answers, or empty-normalizing answers', () => {
    expect(matchesSpokenAnswer('', ['cat'])).toBe(false);
    expect(matchesSpokenAnswer('   ...  ', ['cat'])).toBe(false);
    expect(matchesSpokenAnswer('cat', [])).toBe(false);
    expect(matchesSpokenAnswer('the cat', ['', '!!', 'the'])).toBe(false);
  });
});

describe('matchesSpokenAnswer negation', () => {
  it('rejects an explicitly negated answer', () => {
    expect(matchesSpokenAnswer("That's not a cat.", ['cat'])).toBe(false);
    expect(matchesSpokenAnswer('It is not the kitten', ['kitten', 'cat'])).toBe(false);
    expect(matchesSpokenAnswer("It isn't a cat", ['cat'])).toBe(false);
    expect(matchesSpokenAnswer('No cat', ['cat'])).toBe(false);
    expect(matchesSpokenAnswer('never a little cat', ['little cat'])).toBe(false);
    expect(matchesSpokenAnswer('not really a cat', ['cat'])).toBe(false);
  });

  it('still accepts a correction or an answer far from the negation', () => {
    expect(matchesSpokenAnswer("It's not a dog, it's a cat!", ['cat'])).toBe(true);
    expect(matchesSpokenAnswer('No, I think it is a big orange cat', ['cat'])).toBe(true);
    expect(matchesSpokenAnswer('Kitten', ['kitten'])).toBe(true);
  });
});
