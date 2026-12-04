// Color & Paint contract: grounding, palette rules, retired See & Speak, legacy compile.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { StorybookAnalysis } from '@wonderpages/shared';
import { compileScenePlan } from '../src/planning/compiler';
import { validateScenePlanIntent } from '../src/planning/validator';
import { colorQuestion } from '../src/planning/prompts';
import { FARM_INTENT as LEGACY_FARM_INTENT } from './fixtures/scene-interaction-planner/farmFixture';
import { FARM_ANALYSIS as LEGACY_FARM_ANALYSIS } from './fixtures/scene-interaction-planner/farmFixture';

const live = (name: string) => JSON.parse(readFileSync(resolve(__dirname, 'fixtures/live-pipeline', name), 'utf8'));
const ANALYSIS = live('farm-analysis.json') as StorybookAnalysis;
const INTENT = live('farm-intent.json');

/** The live farm intent with the s3 color activity patched. */
const withColor = (over: Record<string, unknown>) => {
  const i = structuredClone(INTENT);
  Object.assign(i.sentences[2].activities[0], over);
  return i;
};
const codes = (intent: unknown) => {
  const v = validateScenePlanIntent(structuredClone(intent), ANALYSIS);
  return v.ok ? [] : v.issues.map((x) => `${x.path.replace(/^sentences\[2\]\.activities\[0\]\./, '')}:${x.code}`);
};

describe('color-and-paint validation', () => {
  it('accepts "little black bats" grounding black and compiles a plural question', () => {
    expect(codes(INTENT)).toEqual([]);
    const r = compileScenePlan(structuredClone(INTENT), ANALYSIS);
    if (!r.ok) throw new Error(JSON.stringify(r.error));
    const a = r.plan.sentences[2]!.activities[0]!;
    if (a.category !== 'color-and-paint') throw new Error('expected color-and-paint');
    expect(a.prompt).toBe('What color are the bats?');
    expect(a.correctColor).toBe('black');
    expect([...a.options].sort()).toEqual(['black', 'brown', 'orange', 'white']);
    expect(r.plan.sentences[2]!.entities.find((e) => e.slug === 'bat')?.interactionType).toBe('poke');
  });

  it('rejects a color absent from the sentence', () => {
    expect(codes(withColor({ correctColor: 'green', distractorColors: ['red', 'blue'] }))).toEqual(['grounding:ACTIVITY_GROUNDING_INVALID']);
  });

  it('rejects illustration grounding until the analysis carries color data', () => {
    expect(codes(withColor({ grounding: 'illustration' }))).toEqual(['grounding:ACTIVITY_GROUNDING_INVALID']);
  });

  it('appearance-recall needs the recall question and the color in the asset prompt', () => {
    expect(codes(withColor({ grounding: 'appearance-recall', questionTemplate: 'recall-color' }))).toEqual([]); // bat prompt says "black"
    expect(codes(withColor({ grounding: 'appearance-recall' }))).toEqual(['questionTemplate:ACTIVITY_GROUNDING_INVALID']);
    const noColor = withColor({ grounding: 'appearance-recall', questionTemplate: 'recall-color', correctColor: 'purple', distractorColors: ['red', 'blue'] });
    expect(codes(noColor)).toEqual(['grounding:ACTIVITY_GROUNDING_INVALID']);
    expect(colorQuestion('recall-color', 'bat', true)).toBe('Think about the bats you saw. What color were they?');
  });

  it('enforces palette, distinct colors and 2-4 distractors', () => {
    expect(codes(withColor({ distractorColors: ['brown', 'brown'] }))).toEqual(['distractorColors[1]:DUPLICATE_VOCAB_WORD']);
    expect(codes(withColor({ distractorColors: ['black', 'brown'] }))).toEqual(['distractorColors[0]:INVALID_ENUM']);
    expect(codes(withColor({ distractorColors: ['brown'] }))).toEqual(['distractorColors:LIMIT_EXCEEDED']);
    expect(codes(withColor({ distractorColors: ['brown', 'red', 'blue', 'pink', 'gray'] }))).toEqual(['distractorColors:LIMIT_EXCEEDED']);
    expect(codes(withColor({ distractorColors: ['brown', 'turquoise'] }))).toEqual(['distractorColors[1]:INVALID_ENUM']);
  });

  it('allows at most five word-building activities per page', () => {
    const i = structuredClone(INTENT);
    for (let n = 0; n < 5; n++) i.sentences[0].activities.push({ category: 'word-building', word: 'nest', entitySlug: 'nest', grounding: 'sentence' });
    expect(validateScenePlanIntent(i, ANALYSIS).ok).toBe(false);
  });
});

describe('retired see-and-speak', () => {
  it('is rejected in new agent output and still compiles as a legacy plan', () => {
    const rejected = compileScenePlan(structuredClone(LEGACY_FARM_INTENT), LEGACY_FARM_ANALYSIS, undefined, { legacySeeAndSpeak: 'reject' });
    expect(rejected.ok).toBe(false);
    if (!rejected.ok) expect(JSON.stringify(rejected.error.details)).toContain('ACTIVITY_CATEGORY_RETIRED');
    const legacy = compileScenePlan(structuredClone(LEGACY_FARM_INTENT), LEGACY_FARM_ANALYSIS);
    if (!legacy.ok) throw new Error(JSON.stringify(legacy.error));
    expect(legacy.plan.sentences.flatMap((s) => s.activities).some((a) => a.category === 'see-and-speak')).toBe(true);
  });
});
