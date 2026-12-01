import { describe, expect, it } from 'vitest';
import type { SoundRequirement } from '@wonderpages/shared';
import { associateSounds, findEntitySpan, mapEntitySpans, relevantEntitySlugs, wrapText } from '../src';

const slice = (text: string, s?: { start: number; end: number }) => (s ? text.slice(s.start, s.end) : undefined);

describe('findEntitySpan / mapEntitySpans', () => {
  it('matches singular and plural forms and keeps the original wording', () => {
    const text = 'The hens were sleeping on their nests.';
    const spans = mapEntitySpans(text, [
      { slug: 'hen', label: 'Hen' },
      { slug: 'nest', label: 'Nests' },
    ]);
    expect(slice(text, spans.get('hen'))).toBe('hens');
    expect(slice(text, spans.get('nest'))).toBe('nests');
  });

  it('matches multi-word labels, ignores partial words, preserves punctuation and case', () => {
    const text = 'Then the Little Black Bats flew off, away from the barnyard.';
    expect(slice(text, findEntitySpan(text, { slug: 'bat', label: 'Little Black Bats' }))).toBe('Little Black Bats');
    expect(findEntitySpan(text, { slug: 'barn', label: 'Barn' })).toBeUndefined();
    expect(slice('A pony, she said.', findEntitySpan('A pony, she said.', { slug: 'pony', label: 'Ponies' }))).toBe('pony');
  });

  it('falls back to the head noun of a multi-word label', () => {
    const text = 'The bats flew.';
    expect(slice(text, findEntitySpan(text, { slug: 'bat', label: 'Little Black Bats' }))).toBe('bats');
  });
});

describe('relevantEntitySlugs', () => {
  const entities = [
    { slug: 'rooster', label: 'Roosters' },
    { slug: 'bat', label: 'Bats' },
    { slug: 'barn', label: 'Barn' },
  ];
  it('hides entities that only exist as activity distractors', () => {
    const keep = relevantEntitySlugs({
      text: 'Even the roosters took a rest.',
      entities,
      activities: [{ entitySlug: 'rooster', grounding: 'sentence', distractorSlugs: ['bat', 'barn'], optionSlugs: ['barn', 'rooster', 'bat'] }],
    });
    expect([...keep]).toEqual(['rooster']);
  });
  it('keeps distractors the sentence text mentions, and unexplained entities', () => {
    const keep = relevantEntitySlugs({
      text: 'The roosters left the barn. She smiled.',
      entities: [...entities, { slug: 'girl', label: 'Girl' }],
      activities: [{ entitySlug: 'rooster', grounding: 'sentence', distractorSlugs: ['bat', 'barn'] }],
    });
    expect([...keep].sort()).toEqual(['barn', 'girl', 'rooster']);
  });
});

describe('associateSounds', () => {
  const req = (over: Partial<SoundRequirement>): SoundRequirement => ({
    soundId: 'rooster-crow',
    entitySlug: 'rooster',
    prompt: 'p',
    durationSeconds: 2,
    sentenceIds: ['s2'],
    ...over,
  });
  const base = { sentenceId: 's2', text: 'Even the roosters took a rest.', activities: [], availableSoundIds: ['rooster-crow'] };

  it('ties a sound to its shown entity, once, only for its sentence and when the file exists', () => {
    const shown = [{ slug: 'rooster', label: 'Roosters' }];
    expect(associateSounds({ ...base, shownEntities: shown, soundRequirements: [req({}), req({})] })).toEqual([
      { soundId: 'rooster-crow', entitySlug: 'rooster' },
    ]);
    expect(associateSounds({ ...base, sentenceId: 's3', shownEntities: shown, soundRequirements: [req({})] })).toEqual([]);
    expect(associateSounds({ ...base, availableSoundIds: [], shownEntities: shown, soundRequirements: [req({})] })).toEqual([]);
    expect(associateSounds({ ...base, shownEntities: [{ slug: 'barn', label: 'Barn' }], soundRequirements: [req({})] })).toEqual([]);
  });
  it('falls back to the sentence activity, then to the requirement word', () => {
    const shown = [{ slug: 'hen', label: 'Hens' }];
    expect(
      associateSounds({ ...base, shownEntities: shown, activities: [{ soundId: 'rooster-crow', entitySlug: 'hen' }], soundRequirements: [req({})] }),
    ).toEqual([{ soundId: 'rooster-crow', entitySlug: 'hen' }]);
    expect(associateSounds({ ...base, shownEntities: shown, soundRequirements: [req({ word: 'hen' })] })).toEqual([
      { soundId: 'rooster-crow', entitySlug: 'hen' },
    ]);
  });
});

describe('wrapText', () => {
  it('returns ranges over the original text and never drops punctuation', () => {
    const text = 'The little black bats flew away, out of the barn.';
    const lines = wrapText(text, 20, (s) => s.length);
    expect(lines.map((l) => text.slice(l.start, l.end)).join(' ')).toBe(text);
    expect(lines.every((l) => l.end - l.start <= 20)).toBe(true);
  });
});
