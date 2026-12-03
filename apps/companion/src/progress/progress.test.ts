import { describe, expect, it } from 'vitest';
import type { WordSkillStatus } from '@wonderpages/shared';
import { buildFlashcard, type FlashcardPackage } from './flashcards';
import type { ProgressWords, WordSkill } from '../api/client';
import { displayWord } from './grouping';
import { buildInsights, composition, overview, percentages, skillMastery } from './summary';
import { modelPathForWord } from './modelPath';
import { buildWordList, needsPracticePairs, STATUS_TEXT } from './wordList';
const url = (dir: string, f: string) => `/api/experiences/b/p/files/${dir}/${f}`;
const pkg = {
  bookId: 'b', pageId: 'p',
  plan: {
    assetRequirements: [
      { assetId: 'hen-a', entitySlugs: ['hen'] }, { assetId: 'nest-a', entitySlugs: ['nest'] },
      { assetId: 'bat-a', entitySlugs: ['bat'] }, { assetId: 'calf-a', entitySlugs: ['calf'] },
    ],
    sentences: [{
      entities: [{ slug: 'hen', label: 'Hen' }, { slug: 'nest', label: 'Nest' }, { slug: 'bat', label: 'Bat' }, { slug: 'calf', label: 'Calf' }, { slug: 'seed', label: 'Seed' }],
      activities: [
        { id: 'w1', category: 'word-building', entitySlug: 'hen', letterSequence: { letters: 'HEN', slotCount: 3 } },
        { id: 'w2', category: 'word-building', entitySlug: 'seed', letterSequence: { letters: 'SEED', slotCount: 4 } },
        { id: 's1', category: 'sound-association', mode: 'hear-and-find', entitySlug: 'calf', soundId: 'calf-moo' },
        { id: 's2', category: 'sound-association', mode: 'hear-and-find', entitySlug: 'hen', soundId: 'hen-cluck' },
        { id: 'c1', category: 'color-and-paint', entitySlug: 'bat', correctColor: 'black' },
        { id: 'p1', category: 'spatial-placement', subjectSlugs: ['hen'], referenceSlug: 'nest', relation: 'on' },
      ],
    }],
  },
  assets: { 'hen-a': { url: url('assets', 'hen.glb') }, 'nest-a': { url: url('assets', 'nest.glb') }, 'bat-a': { url: url('assets', 'bat.glb') }, 'calf-a': { url: url('assets', 'calf.glb') } },
  sounds: { 'calf-moo': { url: url('sounds', 'calf-moo.mp3') } },
} as unknown as FlashcardPackage;
const row = (word: string, skill: WordSkillStatus['skill'], status: WordSkillStatus['status'] = 'needs-practice', extra: Partial<WordSkillStatus> = {}): WordSkillStatus =>
  ({ word, label: word, skill, status, ...extra });
describe('buildFlashcard', () => {
  it('spelling uses the activity letters and the entity model', () => {
    const c = buildFlashcard(pkg, row('hen', 'spelling'))!;
    expect(c.prompt).toBe('Can you spell this word?');
    expect(c.answer).toEqual({ kind: 'letters', letters: ['H', 'E', 'N'] });
    expect(c.media.models[0]?.model?.path).toBe('experiences/b/p/assets/hen.glb');
  });
  it('spelling falls back to the word with no model when no letter sequence exists', () => {
    const c = buildFlashcard(pkg, row('fence', 'spelling'))!;
    expect(c.answer).toEqual({ kind: 'letters', letters: ['F', 'E', 'N', 'C', 'E'] });
    expect(c.media.models).toEqual([]);
  });
  it('auditory card plays the word\'s own sound effect', () => {
    const c = buildFlashcard(pkg, row('calf', 'auditory-semantic'))!;
    expect(c.media.sound?.audio?.path).toBe('experiences/b/p/sounds/calf-moo.mp3');
    expect(c.media.modelsOnFront).toBe(false);
  });
  it('auditory card with no sound effect offers no audio (no narration substitute)', () => {
    const c = buildFlashcard({ ...pkg, narration: { x: { url: url('narration', 'x.mp3') } } } as FlashcardPackage, row('hen', 'auditory-semantic'))!;
    expect(c.media.sound).toEqual({});
  });
  it('colour card reveals the target colour', () => {
    const c = buildFlashcard(pkg, row('bat', 'color-recognition', 'needs-practice', { detail: 'black' }))!;
    expect(c.prompt).toBe('What colour is it?');
    expect(c.answer).toEqual({ kind: 'color', name: 'black' });
  });
  it('spatial card shows both models and the relation phrase', () => {
    const c = buildFlashcard(pkg, row('hen', 'spatial-understanding', 'needs-practice', { detail: 'on nest' }))!;
    expect(c.media.models.map((m) => m.label)).toEqual(['Hen', 'Nest']);
    expect(c.answer).toEqual({ kind: 'relation', text: 'on nest' });
  });
  it('only builds for needs-practice rows', () => {
    expect(buildFlashcard(pkg, row('hen', 'spelling', 'mastered'))).toBeUndefined();
  });
});
describe('buildWordList', () => {
  const src = { bookId: 'b', pageId: 'p' };
  const sk = (skill: WordSkill['skill'], status: string, extra: Partial<WordSkill> = {}) => ({ skill, status, source: src, ...extra }) as WordSkill;
  const res = {
    words: [
      { word: 'seed', label: 'Golden Seeds', skills: [sk('spelling', 'mastered')] },
      { word: 'ghost', label: 'Ghost', skills: [sk('spelling', 'not-practiced')] }, // all unattempted: hidden
      { word: 'hen', label: 'Little Hen', skills: [sk('spatial-understanding', 'needs-practice', { detail: 'on nest' }), sk('spelling', 'needs-practice'), sk('color-recognition', 'not-practiced')] },
    ],
  } as ProgressWords;
  it('hides unattempted pairs and words, groups skills under one word, orders words and skills', () => {
    const list = buildWordList(res);
    expect(list.map((w) => displayWord(w))).toEqual(['Hen', 'Seed']);
    expect(displayWord({ word: 'ice-cream cone' })).toBe('Ice-cream cone');
    expect(list[0]!.skills.map((s) => s.skill)).toEqual(['spelling', 'spatial-understanding']);
    expect(buildWordList({ words: [] })).toEqual([]);
    expect(buildWordList(null)).toEqual([]);
  });
  it('headings use the word, not the entity label, sorted by the word', () => {
    const w = (word: string, label: string) => ({ word, label, skills: [sk('spelling', 'mastered')] });
    const list = buildWordList({ words: [w('seed', 'Golden Seeds'), w('hen', 'Little Hen'), w('fence', 'Old Fence'), w('calf', 'Curious Calf')] } as ProgressWords);
    expect(list.map((c) => displayWord(c))).toEqual(['Calf', 'Fence', 'Hen', 'Seed']);
  });
  it('maps status text and collects needs-practice pairs with their source', () => {
    expect(STATUS_TEXT).toEqual({ mastered: 'Mastered', 'needs-practice': 'Needs Practice' });
    const pairs = needsPracticePairs(buildWordList(res));
    expect(pairs.map((p) => `${p.status.word}/${p.status.skill}`)).toEqual(['hen/spelling', 'hen/spatial-understanding']);
    expect(pairs[1]!.status).toMatchObject({ detail: 'on nest', status: 'needs-practice' });
    expect(pairs[0]!.source).toEqual(src);
    expect(needsPracticePairs(buildWordList({ words: [res.words[0]!] }))).toEqual([]);
  });
});

describe('dashboard summary', () => {
  const src = { bookId: 'b', pageId: 'p' };
  const sk = (skill: WordSkill['skill'], status: WordSkill['status']) => ({ skill, status, source: src }) as WordSkill;
  const list = buildWordList({
    words: [
      { word: 'seed', label: 'Seed', skills: [sk('spelling', 'mastered')] },
      { word: 'hen', label: 'Hen', skills: [sk('spelling', 'needs-practice')] },
      { word: 'fence', label: 'Fence', skills: [sk('spelling', 'needs-practice')] },
      { word: 'calf', label: 'Calf', skills: [sk('auditory-semantic', 'needs-practice')] },
    ],
  } as ProgressWords);
  it('counts words and word-skill pairs', () => {
    expect(overview(list)).toEqual({ words: 4, mastered: 1, needsPractice: 3, pairs: 4 });
  });
  it('composition uses distinct pairs and totals 100', () => {
    expect(composition(list).map((s) => [s.skill, s.count, s.pct])).toEqual([
      ['spelling', 3, 75], ['auditory-semantic', 1, 25], ['color-recognition', 0, 0], ['spatial-understanding', 0, 0],
    ]);
    expect(percentages([1, 1, 1]).reduce((a, b) => a + b, 0)).toBe(100);
    expect(percentages([0, 0])).toEqual([0, 0]);
  });
  it('per-skill mastery; unattempted skills have no percentage', () => {
    const m = skillMastery(list);
    expect(m[0]).toMatchObject({ mastered: 1, total: 3, pct: 33 });
    expect(m[1]).toMatchObject({ mastered: 0, total: 1, pct: 0 });
    expect(m[2]).toMatchObject({ total: 0, pct: null });
  });
  it('insights name strengths and practice words, hedged for small samples', () => {
    expect(buildInsights(list)).toEqual([
      'Early results: Seed spelling was correct on the first try.',
      'Next, practice Fence and Hen spelling and Calf Auditory Association.',
    ]);
    expect(buildInsights([])).toEqual([]);
  });
  it('maps a word to its existing model path, undefined when none', () => {
    expect(modelPathForWord(pkg, 'hen')).toBe('experiences/b/p/assets/hen.glb');
    expect(modelPathForWord(pkg, 'fence')).toBeUndefined();
  });
});

describe('text-only extra spelling words', () => {
  const extra = {
    ...pkg,
    plan: {
      ...pkg.plan,
      sentences: [{
        ...pkg.plan.sentences[0]!,
        activities: [
          { id: 'x1', category: 'word-building', letterSequence: { letters: 'PECKED', slotCount: 6 }, wordType: 'verb', cue: 'The hen ____ the seeds.' },
          { id: 'x2', category: 'word-building', entitySlug: 'hen', letterSequence: { letters: 'GOLDEN', slotCount: 6 }, wordType: 'adjective', cue: 'The ____ hen sat.' },
        ],
      }],
    },
  } as unknown as FlashcardPackage;
  it('builds a text-only front with the sentence cue and the spelling reveal', () => {
    const c = buildFlashcard(extra, row('pecked', 'spelling'))!;
    expect(c.cue).toBe('The hen ____ the seeds.');
    expect(c.wordType).toBe('verb');
    expect(c.media.models).toEqual([]);
    expect(c.answer).toEqual({ kind: 'letters', letters: ['P', 'E', 'C', 'K', 'E', 'D'] });
    expect(modelPathForWord(extra, 'pecked')).toBeUndefined();
  });
  it('reuses the existing model when the word has an entity', () => {
    const c = buildFlashcard(extra, row('golden', 'spelling'))!;
    expect(c.media.models[0]?.model?.path).toBe('experiences/b/p/assets/hen.glb');
    expect(modelPathForWord(extra, 'golden')).toBe('experiences/b/p/assets/hen.glb');
  });
  it('lists a practiced verb in the word list with its type', () => {
    const list = buildWordList({ words: [{ word: 'pecked', label: 'pecked', wordType: 'verb', skills: [{ skill: 'spelling', status: 'needs-practice', source: { bookId: 'b', pageId: 'p' } }] }] });
    expect(list[0]).toMatchObject({ word: 'pecked', wordType: 'verb' });
  });
});
