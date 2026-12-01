// Focused regressions for the page-level activity refinements (farm example).
import { describe, expect, it } from 'vitest';
import { matchesSpokenAnswer } from '@wonderpages/xr-behaviors';
import { compileScenePlan } from '../src/planning/compiler';
import { validateScenePlanIntent } from '../src/planning/validator';
import { FARM_ANALYSIS, FARM_INTENT } from './fixtures/scene-interaction-planner/farmFixture';

const compile = (intent: unknown = FARM_INTENT) => compileScenePlan(structuredClone(intent), FARM_ANALYSIS);
const plan = () => {
  const r = compile();
  if (!r.ok) throw new Error(JSON.stringify(r.error));
  return r.plan;
};
const issueCodes = (intent: unknown) => {
  const v = validateScenePlanIntent(intent, FARM_ANALYSIS);
  return v.ok ? [] : v.issues.map((i) => `${i.path}:${i.code}`);
};

describe('farm example page', () => {
  it('validates and compiles with one of each activity and three spellings', () => {
    const p = plan();
    const acts = p.sentences.flatMap((s) => s.activities);
    expect(acts.map((a) => a.category)).toEqual([
      'spatial-placement', 'sound-association', 'see-and-speak', 'word-building', 'word-building', 'word-building',
    ]);
    expect(p.soundRequirements.map((s) => s.soundId)).toEqual(['rooster-crow']);
    expect(p.assetRequirements.map((a) => a.assetId).sort()).toEqual(['barn', 'bat', 'hen', 'nest', 'rooster']);
  });

  it('See & Speak uses the singular word and accepts natural answers, not negations', () => {
    const sas = plan().sentences[2]!.activities[0]!;
    if (sas.category !== 'see-and-speak') throw new Error('expected see-and-speak');
    expect(sas.prompts.independentRecall).toBe('What is this?');
    expect(sas.prompts.guidedRepetition).toBe('This is a bat. Can you say bat?');
    expect(matchesSpokenAnswer("I think that's a small bat with wings.", sas.acceptedAnswers)).toBe(true);
    expect(matchesSpokenAnswer("That's not a bat.", sas.acceptedAnswers)).toBe(false);
  });

  it('asks a comprehension question and shows repeated instances sharing one asset', () => {
    const s1 = plan().sentences[0]!;
    const place = s1.activities[0]!;
    if (place.category !== 'spatial-placement') throw new Error('expected placement');
    expect(place.question).toBe('Where do the hens sleep?');
    expect(place.prompt).toBe('Can you put the hens on the nests?');
    expect(s1.entities.map((e) => [e.slug, e.instanceCount, e.interactionType])).toEqual([
      ['hens', 3, 'grab'],
      ['nests', 3, 'none'],
    ]);
  });

  it('hear-and-find offers the rooster and unambiguous distractors, all selectable', () => {
    const s2 = plan().sentences[1]!;
    const sound = s2.activities[0]!;
    if (sound.category !== 'sound-association') throw new Error('expected sound');
    expect(sound.prompt).toBe('Which of these makes this sound?');
    expect([...sound.optionSlugs!].sort()).toEqual(['barn', 'bats', 'nests', 'roosters']);
    expect(s2.entities.every((e) => e.interactionType === 'poke')).toBe(true);
  });

  it('spells NEST, BARN and BAT from singular forms of page vocabulary', () => {
    const letters = plan().sentences[2]!.activities.flatMap((a) => (a.category === 'word-building' ? [a.letterSequence.letters] : []));
    expect(letters).toEqual(['NEST', 'BARN', 'BAT']);
  });

  it('rejects a placement activity that starts already solved', () => {
    const solved: any = structuredClone(FARM_INTENT);
    solved.defaultPlacements.hens = { kind: 'relative', relation: 'on', referenceSlug: 'nests' };
    const r = compile(solved);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.details.reason).toBe('goal-already-satisfied');
  });

  it('rejects invalid questions, distractors and instance counts', () => {
    const bad: any = structuredClone(FARM_INTENT);
    bad.sentences[0].activities[0].questionActionId = 's2-a1'; // the roosters rest: not a subject
    bad.sentences[1].activities[0].distractorSlugs = ['roosters', 'bats']; // the sound source itself
    bad.entityAffordances[0].instanceCount = 9;
    expect(issueCodes(bad)).toEqual(expect.arrayContaining([
      'sentences[0].activities[0].questionActionId:ACTIVITY_GROUNDING_INVALID',
      'sentences[1].activities[0].distractorSlugs[0]:INVALID_ENUM',
      'entityAffordances[0].instanceCount:LIMIT_EXCEEDED',
    ]));
    const singular: any = structuredClone(FARM_INTENT);
    singular.entityAffordances[0].instanceCount = 1; // one hen: "Where do the hens sleep?" needs plural
    expect(issueCodes(singular)).toContain('sentences[0].activities[0].questionActionId:INVALID_ENUM');
    const notAWord: any = structuredClone(FARM_INTENT);
    notAWord.sentences[2].activities[2].word = 'bar'; // not a vocabulary word or its singular
    expect(issueCodes(notAWord).some((c) => c.startsWith('sentences[2].activities[2].word:'))).toBe(true);
  });
});
