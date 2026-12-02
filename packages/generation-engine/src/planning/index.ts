export { planScene, SCENE_ARCHITECT_AGENT } from './service';
export type { PlanSceneOptions, PlanSceneResult } from './service';
export { compileScenePlan, toSceneGraph, VERTICAL_RELATIONS } from './compiler';
export type { CompileOptions, CompileResult, SceneGraphResult, SceneGraphWarning } from './compiler';
export { validateScenePlanIntent, validateGenerationPrompt } from './validator';
export { buildScenePlanPrompt } from './prompt';
export {
  ASSET_PROMPT_BOILERPLATE_WORDS,
  illustrationColorGrounding,
  promptWords,
  ungroundedPromptWords,
  validateAppearanceText,
} from './generationPrompt';
export { DEFAULT_STAGE_CONFIG } from './stageConfig';
export * from './prompts';
export { normalizeWord, toLetterSequence } from './wordBuilding';
export { deriveInteractionTypes } from './interaction';
export {
  compileDiscoveries,
  mergeDiscoveries,
  stripDiscoveries,
  validateDiscoveryIntents,
  parseProceduralShape,
  visualKey,
  storyAssetsFromPlan,
  storyAssetsFromIntentAssets,
} from './discovery';
export type { CompiledDiscoveries, CompileDiscoveriesResult, DiscoveryPlanContext, StoryAssetRef } from './discovery';
export { planDiscoveries, buildDiscoveryPlanPrompt, validateDiscoveryPlanOutput } from './discoveryService';
export type { PlanDiscoveriesOptions, PlanDiscoveriesResult } from './discoveryService';
export { planIssuesToError } from './errors';
