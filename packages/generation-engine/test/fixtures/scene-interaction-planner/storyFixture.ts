// Representative Scene & Interaction Planner fixture covering all four activity categories.
// The analysis is built with the REAL segmenter, analyst validator and assembler, so it is
// exactly what the storybook-intelligence pipeline would accept.
import type { AgentOutput, AssetManifest, ScenePlanIntent, StorybookAnalysis } from '@wonderpages/shared';
import { assembleAnalysis } from '../../../src/analysis/assemble';
import { segmentStory } from '../../../src/analysis/segmenter';
import { validateAgentOutput } from '../../../src/analysis/validator';

export const STORY_TEXT =
  'Lily has a red ball and a shiny apple. A small orange kitten sits near Lily. The kitten says meow. The little cat plays with the ball.';

const AGENT_OUTPUT: AgentOutput = {
  schemaVersion: 'storybook-analysis.agent.v1',
  sentences: [
    { id: 's1', index: 0, entitySlugs: ['lily', 'ball', 'apple'], actions: [{ id: 's1-a1', verb: 'have', actorSlug: 'lily', targetSlug: 'ball', description: 'Lily has a ball and an apple.' }] },
    { id: 's2', index: 1, entitySlugs: ['kitten', 'lily'], actions: [{ id: 's2-a1', verb: 'sit', actorSlug: 'kitten', targetSlug: null, description: 'The kitten sits near Lily.' }] },
    { id: 's3', index: 2, entitySlugs: ['kitten'], actions: [{ id: 's3-a1', verb: 'say', actorSlug: 'kitten', targetSlug: null, description: 'The kitten says meow.' }] },
    { id: 's4', index: 3, entitySlugs: ['kitten', 'ball'], actions: [{ id: 's4-a1', verb: 'play', actorSlug: 'kitten', targetSlug: 'ball', description: 'The cat plays with the ball.' }] },
  ],
  entities: [
    { slug: 'lily', label: 'Lily', kind: 'character', visualDescription: 'a girl named Lily', descriptionSource: 'generic', firstSentenceId: 's1', sentenceIds: ['s1', 's2'] },
    { slug: 'ball', label: 'Red Ball', kind: 'object', visualDescription: 'a red ball', descriptionSource: 'text', firstSentenceId: 's1', sentenceIds: ['s1', 's4'] },
    { slug: 'apple', label: 'Shiny Apple', kind: 'object', visualDescription: 'a shiny apple', descriptionSource: 'text', firstSentenceId: 's1', sentenceIds: ['s1'] },
    { slug: 'kitten', label: 'Orange Kitten', kind: 'character', visualDescription: 'a small orange kitten', descriptionSource: 'text', firstSentenceId: 's2', sentenceIds: ['s2', 's3', 's4'] },
  ],
  vocabulary: [
    { word: 'red', sentenceIds: ['s1'], entitySlugs: ['ball'] },
    { word: 'ball', sentenceIds: ['s1', 's4'], entitySlugs: ['ball'] },
    { word: 'shiny', sentenceIds: ['s1'], entitySlugs: ['apple'] },
    { word: 'apple', sentenceIds: ['s1'], entitySlugs: ['apple'] },
    { word: 'orange', sentenceIds: ['s2'], entitySlugs: ['kitten'] },
    { word: 'kitten', sentenceIds: ['s2', 's3'], entitySlugs: ['kitten'] },
    { word: 'meow', sentenceIds: ['s3'], entitySlugs: ['kitten'] },
    { word: 'cat', sentenceIds: ['s4'], entitySlugs: ['kitten'] },
    { word: 'plays', sentenceIds: ['s4'], entitySlugs: [] },
  ],
  warnings: [],
};

function buildAnalysis(): StorybookAnalysis {
  const sentences = segmentStory(STORY_TEXT);
  const validated = validateAgentOutput(AGENT_OUTPUT, sentences);
  if (!validated.ok) throw new Error(`fixture analysis is invalid: ${JSON.stringify(validated.issues)}`);
  return assembleAnalysis(sentences, validated.output);
}

export const FIXTURE_ANALYSIS: StorybookAnalysis = buildAnalysis();

export const KITTEN_ASSET_ID = 'orange-kitten-model';

/** A scene-architect intent using all four categories, spread so no sentence has an interaction conflict. */
export const FIXTURE_INTENT: ScenePlanIntent = {
  schemaVersion: 'scene-plan.agent.v1',
  entityAffordances: [
    { slug: 'lily', heightMeters: 0.3, kind: 'character', affordances: [], properName: true },
    { slug: 'ball', heightMeters: 0.1, kind: 'object', affordances: [] },
    { slug: 'apple', heightMeters: 0.08, kind: 'object', affordances: [] },
    { slug: 'kitten', heightMeters: 0.2, kind: 'character', affordances: [] },
  ],
  defaultPlacements: {
    lily: { kind: 'anchor', anchor: 'left' },
    kitten: { kind: 'anchor', anchor: 'center' },
    ball: { kind: 'anchor', anchor: 'right' },
    apple: { kind: 'anchor', anchor: 'front-left' },
  },
  sentences: [
    {
      sentenceId: 's1',
      visibleEntitySlugs: ['lily', 'ball', 'apple'],
      activities: [{ category: 'word-building', word: 'apple', entitySlug: 'apple', grounding: 'sentence' }],
    },
    {
      sentenceId: 's2',
      visibleEntitySlugs: ['kitten', 'lily'],
      activities: [
        {
          category: 'see-and-speak',
          entitySlug: 'kitten',
          word: 'kitten',
          acceptedAnswers: ['kitten', 'cat', 'kitty'],
          hint: { type: 'semantic', category: 'animal', soundId: 'kitten-meow' },
          nonverbalAlternative: { mode: 'word-cards', distractorWords: ['ball', 'apple'] },
          grounding: 'sentence',
        },
      ],
    },
    {
      sentenceId: 's3',
      visibleEntitySlugs: ['kitten'],
      activities: [
        { category: 'sound-association', mode: 'touch-to-hear', entitySlug: 'kitten', soundId: 'kitten-meow', grounding: 'sentence' },
        { category: 'sound-association', mode: 'hear-and-find', entitySlug: 'kitten', soundId: 'kitten-meow', grounding: 'sentence' },
      ],
    },
    {
      sentenceId: 's4',
      visibleEntitySlugs: ['kitten', 'ball'],
      activities: [
        { category: 'spatial-placement', subjectSlugs: ['ball'], relation: 'near', referenceSlug: 'kitten', grounding: 'sentence' },
        { category: 'word-building', word: 'cat', entitySlug: 'kitten', grounding: 'sentence' },
      ],
    },
  ],
  assets: [
    { entitySlug: 'lily', assetId: 'lily-model', source: { kind: 'generate', prompt: 'A friendly young girl in a simple children\'s storybook style, standing upright, full body, single character, no background' }, heightMeters: 0.3 },
    { entitySlug: 'ball', assetId: 'red-ball', source: { kind: 'procedural', shape: 'sphere', color: 'red' }, heightMeters: 0.1 },
    { entitySlug: 'apple', assetId: 'shiny-apple', source: { kind: 'generate', prompt: 'A shiny red apple, single object, simple storybook style, no background' }, heightMeters: 0.08 },
    { entitySlug: 'kitten', assetId: KITTEN_ASSET_ID, source: { kind: 'generate', prompt: 'A small orange kitten sitting upright, soft children\'s storybook style, single animal, no background' }, heightMeters: 0.2 },
  ],
  sounds: [{ soundId: 'kitten-meow', entitySlug: 'kitten', word: 'meow', prompt: 'A soft, happy kitten meowing twice', durationSeconds: 1.5 }],
};

/** Reuses the existing Meshy-generated kitten GLB (path relative to apps/xr-runtime/public). */
export const FIXTURE_MANIFEST: AssetManifest = {
  [KITTEN_ASSET_ID]: { url: 'assets/generated/orange-kitten.glb', forwardYawOffsetDegrees: 0 },
};
