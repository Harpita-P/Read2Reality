import { describe, expect, it } from 'vitest';
import { PAGE_EXTRA_LIMITS, type ScenePlanIntent, type StorybookAnalysis } from '@wonderpages/shared';
import { talkCandidates, buildPersonaPrompt } from '../src/conversation';
import { segmentStory } from '../src/analysis/segmenter';
import { validateAgentOutput } from '../src/analysis/validator';
import { compileScenePlan } from '../src/planning/compiler';
import { planExtraWords } from '../src/planning/extraWords';
import { FIXTURE_ANALYSIS, FIXTURE_INTENT, STORY_TEXT } from './fixtures/scene-interaction-planner/storyFixture';
const tagged = (): StorybookAnalysis => {
  const a = structuredClone(FIXTURE_ANALYSIS);
  const tag = (word: string, partOfSpeech: 'verb' | 'adjective') => {
    const v = a.vocabulary.find((x) => x.word === word);
    if (v) v.partOfSpeech = partOfSpeech;
  };
  tag('shiny', 'adjective'); tag('plays', 'verb');
  a.vocabulary.push(
    { word: 'has', sentenceIds: ['s1'], entitySlugs: [], partOfSpeech: 'verb' },
    { word: 'sits', sentenceIds: ['s2'], entitySlugs: ['kitten'], partOfSpeech: 'verb' },
  );
  return a;
};
const compile = (intent: unknown, analysis: StorybookAnalysis, caps = true) =>
  compileScenePlan(intent, analysis, undefined, { legacySeeAndSpeak: 'allow', enforcePageCaps: caps });
const spellings = (plan: any) => plan.sentences.flatMap((s: any) => s.activities).filter((a: any) => a.category === 'word-building');
describe('page caps', () => {
  it('keeps at most one sound-effect entity per page', () => {
    const intent: ScenePlanIntent = structuredClone(FIXTURE_INTENT);
    intent.sounds.push({ soundId: 'ball-bounce', entitySlug: 'ball', prompt: 'A rubber ball bouncing twice on a wooden floor', durationSeconds: 1.5 });
    intent.sentences[0]!.activities.push({ category: 'sound-association', mode: 'touch-to-hear', entitySlug: 'ball', soundId: 'ball-bounce', grounding: 'sentence' });
    const off = compile(intent, FIXTURE_ANALYSIS, false);
    expect(off.ok && off.plan.soundRequirements.map((s) => s.entitySlug)).toEqual(['kitten', 'ball']); // uncapped compile is unchanged
    const on = compile(intent, FIXTURE_ANALYSIS);
    expect(on.ok).toBe(true);
    if (!on.ok) return;
    expect(on.plan.soundRequirements.map((s) => s.entitySlug)).toEqual(['kitten']);
    const used = on.plan.sentences.flatMap((s) => s.activities).filter((a) => a.category === 'sound-association').map((a: any) => a.soundId);
    expect(used.every((id: string) => id === 'kitten-meow')).toBe(true);
  });
  it('adds at most 2 extra verb/adjective spellings per sentence and 5 per page, using the surface form', () => {
    const r = compile(FIXTURE_INTENT, tagged());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const all = spellings(r.plan);
    expect(all.length).toBeLessThanOrEqual(PAGE_EXTRA_LIMITS.spellingPerPage);
    for (const s of r.plan.sentences) {
      expect(s.activities.filter((a: any) => a.category === 'word-building' && a.wordType).length).toBeLessThanOrEqual(PAGE_EXTRA_LIMITS.extraWordsPerSentence);
    }
    const letters = all.map((a: any) => a.letterSequence.letters.toLowerCase());
    expect(new Set(letters).size).toBe(letters.length);
    expect(letters).not.toContain('has'); // function word
    expect(letters).not.toContain('play'); // only the form used in the story
    const plays = all.find((a: any) => a.letterSequence.letters === 'PLAYS');
    expect(plays).toMatchObject({ wordType: 'verb', entitySlug: 'kitten', cue: 'The little cat ____ with the ball.' });
    // no new assets, sounds or entities for the extra words
    const base = compile(FIXTURE_INTENT, FIXTURE_ANALYSIS);
    expect(base.ok && base.plan.assetRequirements).toEqual(r.plan.assetRequirements);
  });
  it('is unchanged for an old analysis without partOfSpeech', () => {
    const on = compile(FIXTURE_INTENT, FIXTURE_ANALYSIS);
    const off = compile(FIXTURE_INTENT, FIXTURE_ANALYSIS, false);
    expect(on).toEqual(off);
  });
  it('uses a text-only cue when no model is relevant, and respects the page total', () => {
    const analysis = tagged();
    const sentences = [{ sentenceId: 's1', visibleEntitySlugs: ['lily', 'ball', 'apple'] }];
    const out = planExtraWords({ analysis, sentences, existingWords: ['apple'], slugsWithModel: new Set(['lily', 'ball', 'apple']) });
    const shiny = out.get('s1')!.find((w) => w.word === 'shiny')!;
    expect(shiny.entitySlug).toBe('apple'); // the word describes the apple
    const crowded = planExtraWords({ analysis: { ...analysis, vocabulary: [...analysis.vocabulary, { word: 'red', sentenceIds: ['s1'], entitySlugs: ['ball'], partOfSpeech: 'adjective' as const }] }, sentences, existingWords: [], slugsWithModel: new Set(['ball']) }); // red + shiny + has in s1
    expect(crowded.get('s1')!.length).toBeLessThanOrEqual(PAGE_EXTRA_LIMITS.extraWordsPerSentence);
    const none = planExtraWords({ analysis: { ...analysis, vocabulary: [{ word: 'shiny', sentenceIds: ['s1'], entitySlugs: [], partOfSpeech: 'adjective' }] }, sentences, existingWords: [], slugsWithModel: new Set(['lily', 'ball']) });
    expect(none.get('s1')![0]).toMatchObject({ word: 'shiny', cue: expect.stringContaining('____') });
    expect(none.get('s1')![0]!.entitySlug).toBeUndefined();
    const full = planExtraWords({ analysis, sentences, existingWords: ['a1', 'a2', 'a3', 'a4', 'a5'], slugsWithModel: new Set() });
    expect(full.size).toBe(0);
  });
  it('selects at most one talk character', () => {
    const a = structuredClone(FIXTURE_ANALYSIS);
    expect(a.entities.filter((e) => e.kind === 'character')).toHaveLength(2);
    const picked = talkCandidates(a);
    expect(picked.map((e) => e.slug)).toEqual(['kitten']); // appears in the most sentences
    expect(talkCandidates(a, ['lily']).map((e) => e.slug)).toEqual(['lily']);
    const prompt = buildPersonaPrompt(a, [{ voiceId: 'v1' }]);
    expect(prompt).toContain('"slug":"kitten"');
    expect(prompt).not.toContain('"slug":"lily"');
  });
});

describe('analyst vocabulary tags', () => {
  const output = (vocab: unknown[]) => ({
    schemaVersion: 'storybook-analysis.agent.v1',
    sentences: FIXTURE_ANALYSIS.sentences.map(({ id, index, entitySlugs, actions }) => ({ id, index, entitySlugs, actions })),
    entities: FIXTURE_ANALYSIS.entities,
    vocabulary: vocab,
    warnings: [],
  });
  const run = (vocab: unknown[]) => validateAgentOutput(output(vocab), segmentStory(STORY_TEXT));
  it('accepts optional partOfSpeech and surfaceForm, and still accepts old entries', () => {
    expect(run(FIXTURE_ANALYSIS.vocabulary).ok).toBe(true);
    expect(run([{ word: 'plays', sentenceIds: ['s4'], entitySlugs: [], partOfSpeech: 'verb', surfaceForm: 'plays' }]).ok).toBe(true);
  });
  it('rejects an unknown partOfSpeech or a surfaceForm that differs from the word', () => {
    expect(run([{ word: 'plays', sentenceIds: ['s4'], entitySlugs: [], partOfSpeech: 'adverb' }]).ok).toBe(false);
    expect(run([{ word: 'plays', sentenceIds: ['s4'], entitySlugs: [], surfaceForm: 'play' }]).ok).toBe(false);
  });
});
