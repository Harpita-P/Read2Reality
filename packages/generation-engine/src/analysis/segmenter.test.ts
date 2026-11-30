import { describe, expect, it } from 'vitest';
import { normalizeWhitespace, segmentStory } from './segmenter';

const texts = (s: string): string[] => segmentStory(s).map((x) => x.text);

describe('segmentStory', () => {
  it('returns [] for empty and whitespace-only input', () => {
    expect(segmentStory('')).toEqual([]);
    expect(segmentStory(' \n\t \r\n\n ')).toEqual([]);
  });

  it('splits on ordinary periods and assigns ids, indices and ranges', () => {
    const src = 'Tom ran. Sam sat.';
    const out = segmentStory(src);
    expect(out.map((s) => [s.id, s.index, s.text])).toEqual([
      ['s1', 0, 'Tom ran.'],
      ['s2', 1, 'Sam sat.'],
    ]);
    expect(out[1]!.sourceRange).toEqual({ start: 9, end: 17 });
  });

  it('keeps the last sentence without terminal punctuation', () => {
    expect(texts('He ran. She sat')).toEqual(['He ran.', 'She sat']);
  });

  it('does not end a sentence after abbreviations or initials', () => {
    expect(texts('Mr. Fox met Dr. Owl at St. Anne. They left.')).toEqual([
      'Mr. Fox met Dr. Owl at St. Anne.',
      'They left.',
    ]);
    expect(texts('J. K. Rowling wrote it. Yes.')).toEqual(['J. K. Rowling wrote it.', 'Yes.']);
    expect(texts('Cats vs. dogs, e.g. Rex, i.e. pets. Done.')).toEqual([
      'Cats vs. dogs, e.g. Rex, i.e. pets.',
      'Done.',
    ]);
  });

  it('still splits when a word merely ends with an abbreviation', () => {
    expect(texts('It was the first. Next came more.')).toEqual(['It was the first.', 'Next came more.']);
  });

  it('keeps an ellipsis before a lowercase word, ends it before uppercase or at end', () => {
    expect(texts('Well... maybe so.')).toEqual(['Well... maybe so.']);
    expect(texts('Well\u2026 maybe so.')).toEqual(['Well\u2026 maybe so.']);
    expect(texts('Well... Maybe so.')).toEqual(['Well...', 'Maybe so.']);
    expect(texts('He waited...')).toEqual(['He waited...']);
  });

  it('keeps closing quotes and brackets with their terminal punctuation', () => {
    expect(texts('She said "Go." Then left.')).toEqual(['She said "Go."', 'Then left.']);
    expect(texts('(He ran.) She sat.')).toEqual(['(He ran.)', 'She sat.']);
    expect(texts('\u201CRun!\u201D Tom ran.')).toEqual(['\u201CRun!\u201D', 'Tom ran.']);
  });

  it('keeps dialogue tags with their dialogue', () => {
    expect(texts('"Stop!" said Tom.')).toEqual(['"Stop!" said Tom.']);
    expect(texts('"Why?" asked Sam. "Because."')).toEqual(['"Why?" asked Sam.', '"Because."']);
  });

  it('ends a sentence at a blank line but not at a single line break', () => {
    expect(texts('The cat\nsat down.')).toEqual(['The cat sat down.']);
    expect(texts('The cat\n\nsat down.')).toEqual(['The cat', 'sat down.']);
    expect(texts('One\r\n\r\nTwo')).toEqual(['One', 'Two']);
    expect(texts('One\r\nTwo')).toEqual(['One Two']);
    expect(texts('Mr.\n\nSmith')).toEqual(['Mr.', 'Smith']);
  });

  it('treats CJK terminals as boundaries without following whitespace', () => {
    expect(texts('\u4ECA\u65E5\u306F\u6674\u308C\u3002\u660E\u65E5\u3082\uFF01\u3055\u3088\u3046\u306A\uFF1F')).toEqual([
      '\u4ECA\u65E5\u306F\u6674\u308C\u3002',
      '\u660E\u65E5\u3082\uFF01',
      '\u3055\u3088\u3046\u306A\uFF1F',
    ]);
  });

  it('does not split inside decimals or when no whitespace follows', () => {
    expect(texts('It cost 3.5 coins.')).toEqual(['It cost 3.5 coins.']);
  });

  it('keeps repeated terminal punctuation together', () => {
    expect(texts('Really?! Yes.')).toEqual(['Really?!', 'Yes.']);
  });

  it('preserves characters other than whitespace runs', () => {
    expect(texts('Caf\u00E9   au\tlait.')).toEqual(['Caf\u00E9 au lait.']);
  });

  it('is deterministic', () => {
    const src = 'Mr. A said "Hi!" then left...\n\nOk. \uD83D\uDE00 \uD800 end';
    expect(segmentStory(src)).toEqual(segmentStory(src));
  });
});

describe('normalizeWhitespace', () => {
  it('collapses whitespace runs to one space and changes nothing else', () => {
    expect(normalizeWhitespace('a \n\t b')).toBe('a b');
    expect(normalizeWhitespace('')).toBe('');
    expect(normalizeWhitespace('Ab-c')).toBe('Ab-c');
  });
});
