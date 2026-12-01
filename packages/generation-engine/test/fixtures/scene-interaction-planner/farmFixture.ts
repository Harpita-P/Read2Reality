// Representative page used as the scene-architect's guiding example (not application logic).
// The analysis is built with the real segmenter, analyst validator and assembler.
import type { AgentOutput, ScenePlanIntent, StorybookAnalysis } from '@wonderpages/shared';
import { assembleAnalysis } from '../../../src/analysis/assemble';
import { segmentStory } from '../../../src/analysis/segmenter';
import { validateAgentOutput } from '../../../src/analysis/validator';

export const FARM_TEXT =
  'The hens were sleeping on their nests. Even the roosters took a rest. The little black bats flew away out of the barn at the end of the day.';

const OUTPUT: AgentOutput = {
  schemaVersion: 'storybook-analysis.agent.v1',
  sentences: [
    { id: 's1', index: 0, entitySlugs: ['hens', 'nests'], actions: [{ id: 's1-a1', verb: 'sleep', actorSlug: 'hens', targetSlug: 'nests', description: 'The hens sleep on their nests.' }] },
    { id: 's2', index: 1, entitySlugs: ['roosters'], actions: [{ id: 's2-a1', verb: 'rest', actorSlug: 'roosters', targetSlug: null, description: 'The roosters rest.' }] },
    { id: 's3', index: 2, entitySlugs: ['bats', 'barn'], actions: [{ id: 's3-a1', verb: 'fly away', actorSlug: 'bats', targetSlug: 'barn', description: 'The bats fly out of the barn.' }] },
  ],
  entities: [
    { slug: 'hens', label: 'Hens', kind: 'character', visualDescription: 'hens', descriptionSource: 'generic', firstSentenceId: 's1', sentenceIds: ['s1'] },
    { slug: 'nests', label: 'Nests', kind: 'object', visualDescription: 'nests', descriptionSource: 'generic', firstSentenceId: 's1', sentenceIds: ['s1'] },
    { slug: 'roosters', label: 'Roosters', kind: 'character', visualDescription: 'roosters', descriptionSource: 'generic', firstSentenceId: 's2', sentenceIds: ['s2'] },
    { slug: 'bats', label: 'Little Black Bats', kind: 'character', visualDescription: 'little black bats', descriptionSource: 'text', firstSentenceId: 's3', sentenceIds: ['s3'] },
    { slug: 'barn', label: 'Barn', kind: 'object', visualDescription: 'a barn', descriptionSource: 'generic', firstSentenceId: 's3', sentenceIds: ['s3'] },
  ],
  vocabulary: [
    { word: 'hens', sentenceIds: ['s1'], entitySlugs: ['hens'] },
    { word: 'sleeping', sentenceIds: ['s1'], entitySlugs: [] },
    { word: 'nests', sentenceIds: ['s1'], entitySlugs: ['nests'] },
    { word: 'roosters', sentenceIds: ['s2'], entitySlugs: ['roosters'] },
    { word: 'rest', sentenceIds: ['s2'], entitySlugs: [] },
    { word: 'black', sentenceIds: ['s3'], entitySlugs: ['bats'] },
    { word: 'bats', sentenceIds: ['s3'], entitySlugs: ['bats'] },
    { word: 'barn', sentenceIds: ['s3'], entitySlugs: ['barn'] },
  ],
  warnings: [],
};

export const FARM_ANALYSIS: StorybookAnalysis = (() => {
  const sentences = segmentStory(FARM_TEXT);
  const v = validateAgentOutput(OUTPUT, sentences);
  if (!v.ok) throw new Error(`farm analysis invalid: ${JSON.stringify(v.issues)}`);
  return assembleAnalysis(sentences, v.output);
})();

const gen = (entitySlug: string, assetId: string, prompt: string, heightMeters: number) =>
  ({ entitySlug, assetId, source: { kind: 'generate' as const, prompt }, heightMeters });

/** One See & Speak, one comprehension placement, one sound identification, three spellings. */
export const FARM_INTENT: ScenePlanIntent = {
  schemaVersion: 'scene-plan.agent.v1',
  entityAffordances: [
    { slug: 'hens', heightMeters: 0.12, kind: 'character', affordances: [], instanceCount: 3 },
    { slug: 'nests', heightMeters: 0.06, kind: 'object', affordances: ['surface'], instanceCount: 3 },
    { slug: 'roosters', heightMeters: 0.18, kind: 'character', affordances: [] },
    { slug: 'bats', heightMeters: 0.08, kind: 'character', affordances: [] },
    { slug: 'barn', heightMeters: 0.3, kind: 'object', affordances: [] },
  ],
  defaultPlacements: {
    hens: { kind: 'anchor', anchor: 'left' },
    nests: { kind: 'anchor', anchor: 'right' },
    roosters: { kind: 'anchor', anchor: 'center' },
    bats: { kind: 'anchor', anchor: 'front-left' },
    barn: { kind: 'anchor', anchor: 'front-right' },
  },
  sentences: [
    {
      sentenceId: 's1',
      visibleEntitySlugs: ['hens', 'nests'],
      activities: [
        { category: 'spatial-placement', subjectSlugs: ['hens'], relation: 'on', referenceSlug: 'nests', grounding: 'sentence', questionActionId: 's1-a1' },
      ],
    },
    {
      sentenceId: 's2',
      visibleEntitySlugs: ['roosters', 'bats', 'barn', 'nests'],
      activities: [
        { category: 'sound-association', mode: 'hear-and-find', entitySlug: 'roosters', soundId: 'rooster-crow', grounding: 'sentence', distractorSlugs: ['bats', 'barn', 'nests'] },
      ],
    },
    {
      sentenceId: 's3',
      visibleEntitySlugs: ['bats', 'barn', 'nests'],
      activities: [
        {
          category: 'see-and-speak',
          entitySlug: 'bats',
          word: 'bat',
          acceptedAnswers: ['bat', 'bats'],
          hint: { type: 'semantic', category: 'animal' },
          nonverbalAlternative: { mode: 'word-cards', distractorWords: ['barn', 'nests'] },
          grounding: 'sentence',
        },
        { category: 'word-building', word: 'nest', entitySlug: 'nests', grounding: 'related', relatedWord: 'nests' },
        { category: 'word-building', word: 'barn', entitySlug: 'barn', grounding: 'sentence' },
        { category: 'word-building', word: 'bat', entitySlug: 'bats', grounding: 'sentence' },
      ],
    },
  ],
  assets: [
    gen('hens', 'hen', 'A plump brown farm hen standing, children\'s storybook style, single animal, no background', 0.12),
    gen('nests', 'nest', 'A round straw bird nest, children\'s storybook style, single object, no background', 0.06),
    gen('roosters', 'rooster', 'A proud farm rooster with a red comb standing, children\'s storybook style, no background', 0.18),
    gen('bats', 'bat', 'A small black bat with open wings, friendly children\'s storybook style, no background', 0.08),
    gen('barn', 'barn', 'A small red wooden farm barn, children\'s storybook style, single object, no background', 0.3),
  ],
  sounds: [{ soundId: 'rooster-crow', entitySlug: 'roosters', prompt: 'A rooster crowing once, clear and cheerful', durationSeconds: 2.5 }],
};
