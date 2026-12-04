// Scene & Interaction Planner contracts. Types and plain constants only.
import type { Vector3Like } from './index';
import type { CompiledDiscovery, DiscoveryEntity, DiscoveryIntent } from './discovery';
import type {
  AnalysisError,
  AnalysisErrorCode,
  AnalysisMetrics,
  ValidationIssueCode,
} from './storybook-analysis';

export const SCENE_PLAN_SCHEMA_VERSION = 'scene-plan.v1' as const;
export const SCENE_PLAN_AGENT_OUTPUT_SCHEMA_VERSION = 'scene-plan.agent.v1' as const;

export const SCENE_PLAN_LIMITS = {
  maxActivitiesPerSentence: 6,
  maxSubjectsPerPlacement: 6,
  soundDurationSeconds: { min: 0.5, max: 10 },
  wordBuildingLetters: { min: 2, max: 10 },
  acceptedAnswers: { minCount: 1, maxCount: 8, maxWords: 3, maxChars: 32 },
  distractorWords: { min: 1, max: 3 },
  instanceCount: { min: 1, max: 3 },
  /** Most visible instances (all entities) on one page. */
  maxInstancesPerPage: 10,
  /** Most distinct model variants of one entity. */
  maxVariantsPerEntity: 3,
  maxEffectsPerEntity: 2,
  /** Optional per-asset pose / look text appended to the generation prompt. */
  variantDescriptorChars: { min: 3, max: 120 },
  soundDistractors: { min: 1, max: 4 },
  soundPromptChars: { min: 3, max: 200 },
  assetPromptChars: { min: 3, max: 400 },
  defaultAspectRatio: 0.6,
} as const;

export type StageAnchorName = 'left' | 'center' | 'right' | 'front-left' | 'front-center' | 'front-right';

export interface StageConfig {
  surfaceHeightMeters: number; // default 0.9
  originFacing: 'z-negative';
  anchorSpacingMeters: number;
  anchors: Record<StageAnchorName, { x: number; z: number }>;
  reachBox: { minX: number; maxX: number; minZ: number; maxZ: number; maxHeightMeters: number };
  footprintAspectRatio: number;
}

export type SpatialRelation =
  | 'near' | 'beside' | 'inside' | 'on' | 'under' | 'above' | 'below' | 'in-front-of' | 'behind' | 'give-to';

export type Affordance = 'container' | 'surface';

export interface EntityAffordances {
  slug: string;
  heightMeters: number;
  kind: 'character' | 'object';
  affordances: Affordance[];
  clearanceMeters?: number;
  elevationMeters?: number;
  /**
   * True only for a named person/character the story calls by a capitalised name (e.g. "Lily").
   * Default false: animals and other creatures are common nouns even when `kind` is 'character'.
   * The validator allows true only when the analysis kind is 'character', the entity label occurs
   * verbatim (case-sensitive, whole word) in one of its sentences, and starts with an uppercase letter.
   */
  properName?: boolean;
  /**
   * Number of identical instances of this entity to show (default 1), e.g. three hens and three
   * nests. All instances share the entity's single asset; the runtime lays them out in a row.
   */
  instanceCount?: number;
  /**
   * Optional per-instance look (index order, at most `instanceCount` entries; "" = the entity's default model).
   * Each distinct non-empty text (<= SCENE_PLAN_LIMITS.maxVariantsPerEntity) becomes its own generated model, derived
   * deterministically from the entity's asset prompt. Identical texts share one model. The entity keeps one identity.
   */
  instanceVariants?: string[];
  /** Ambient procedural effects shown above every instance of this entity (no asset, no cost). */
  effects?: EntityEffect[];
}
/** Extendable list of ambient effects the runtime knows how to render procedurally. */
export const ENTITY_EFFECTS = ['sleeping-z'] as const;
export type EntityEffect = (typeof ENTITY_EFFECTS)[number];
/** Validated feature hints; every field optional. Invalid or ineligible values are dropped (automatic selection applies). */
export interface FeatureAssignments {
  /** Entity slug (talk-eligible character) that gets Talk to the Story. */
  talk?: string;
  /** Entity slugs (at most `PAGE_EXTRA_LIMITS.exploreCharacters`) that get a Word Discovery, in priority order. */
  discovery?: string[];
  /** Entity slug whose sounds are generated. */
  sound?: string;
}
export type Placement =
  | { kind: 'anchor'; anchor: StageAnchorName }
  | { kind: 'relative'; relation: SpatialRelation; referenceSlug: string };

export type Grounding = 'sentence' | 'related';

export type EntityCategory =
  | 'animal' | 'toy' | 'food' | 'vehicle' | 'clothing' | 'furniture' | 'nature' | 'person' | 'place' | 'object';

export type SeeAndSpeakHint =
  | { type: 'phonetic' }
  | { type: 'semantic'; category: EntityCategory; soundId?: string };

export interface NonverbalAlternative {
  mode: 'word-cards';
  distractorWords: string[]; // 1-3, from analysis vocabulary
}

export interface SeeAndSpeakActivity {
  category: 'see-and-speak';
  entitySlug: string;
  word: string;
  acceptedAnswers: string[];
  hint?: SeeAndSpeakHint;
  nonverbalAlternative: NonverbalAlternative;
  grounding: Grounding;
  relatedWord?: string;
}

export interface SpatialPlacementActivity {
  category: 'spatial-placement';
  subjectSlugs: string[];
  relation: SpatialRelation;
  referenceSlug: string;
  grounding: Grounding;
  relatedWord?: string;
  /**
   * Optional analysis action (its actor must be a subject) that turns the activity into a story
   * comprehension question, e.g. "Where do the hens sleep?". Requires plural subjects.
   */
  questionActionId?: string;
}

export interface SoundAssociationActivity {
  category: 'sound-association';
  mode: 'touch-to-hear' | 'hear-and-find';
  entitySlug: string;
  soundId: string;
  grounding: Grounding;
  relatedWord?: string;
  /** hear-and-find only: 1-4 other selectable entities, none of which owns a declared sound. */
  distractorSlugs?: string[];
}

export interface WordBuildingActivity {
  category: 'word-building';
  word: string;
  entitySlug: string;
  grounding: Grounding;
  relatedWord?: string;
}

// --- Color & Paint (Spec 7) -------------------------------------------------------------------

export const PALETTE_COLORS = [
  'red', 'blue', 'green', 'yellow', 'orange', 'purple', 'black', 'white', 'brown', 'pink', 'gray',
] as const;
export type PaletteColor = (typeof PALETTE_COLORS)[number];

/** Why the correct color is true: the sentence says so, the illustration shows it, or the model's own prompt says so. */
export type ColorGrounding = 'story-text' | 'illustration' | 'appearance-recall';

/** Fixed question frames; the compiler turns them into child-facing text. */
export type ColorQuestionTemplate = 'what-color' | 'recall-color';

/** Word Building's one question. It never names the target word; the runtime shows it whatever a plan carries. */
export const WORD_BUILDING_PROMPT = 'Can you spell this word?';
/** Per-page caps on the optional extras. Story characters and objects in the reading scenes are never capped. */
export const PAGE_EXTRA_LIMITS = {
  /** Characters that get Talk to the Story (persona, greeting, fallback). */
  talkCharacters: 1,
  /** Characters whose sound effects are generated. */
  soundCharacters: 1,
  /** Characters/nouns with a Word Discovery (three facts and visuals). */
    exploreCharacters: 2,
  /** Extra verb/adjective Word Building words per sentence. */
  extraWordsPerSentence: 2,
  /** All Word Building activities on a page, noun spellings included. */
  spellingPerPage: 5,
  /** Letters of an extra word (function words and very long words are not spelling targets). */
  extraWordLetters: { min: 3, max: 8 },
} as const;
export const COLOR_AND_PAINT_LIMITS = { distractors: { min: 2, max: 4 }, maxWordBuildingPerPage: 5 } as const;

export interface ColorAndPaintActivity {
  category: 'color-and-paint';
  entitySlug: string;
  correctColor: PaletteColor;
  distractorColors: PaletteColor[]; // 2-4, distinct from each other and from correctColor
  grounding: ColorGrounding;
  questionTemplate: ColorQuestionTemplate;
}

export type ActivityIntent =
  | SeeAndSpeakActivity | SpatialPlacementActivity | SoundAssociationActivity | WordBuildingActivity
  | ColorAndPaintActivity;

export type ActivityCategory = ActivityIntent['category'];

export interface SentencePlanIntent {
  sentenceId: string;
  visibleEntitySlugs: string[];
  placementOverrides?: Record<string, Placement>;
  activities: ActivityIntent[];
}

export interface AssetRequestIntent {
  entitySlug: string;
  assetId: string;
  /** `prompt` is an Agent-written Generation_Prompt (3-400 chars, validated plain text). */
  source: { kind: 'generate'; prompt: string } | { kind: 'procedural'; shape: string; color: string };
  heightMeters: number;
}

export interface SoundRequestIntent {
  soundId: string;
  entitySlug: string;
  word?: string;
  /** Agent-written Generation_Prompt for a sound effect (3-200 chars, validated plain text). */
  prompt: string;
  durationSeconds: number;
}

export interface ScenePlanIntent {
  schemaVersion: typeof SCENE_PLAN_AGENT_OUTPUT_SCHEMA_VERSION;
  entityAffordances: EntityAffordances[];
  defaultPlacements: Record<string, Placement>;
  sentences: SentencePlanIntent[];
  assets: AssetRequestIntent[];
  sounds: SoundRequestIntent[];
  /** Optional Word Discovery intents (at most `DISCOVERY_CONFIG.maxPerPage`). Absent in old plans. */
  discoveries?: DiscoveryIntent[];
  /** Optional hints from the creative direction; honoured only when valid and eligible. */
  featureAssignments?: FeatureAssignments;
}

// Outcome tracking contract (types only; recorded by the future runtime)
export type RecallLevel = 'independent-recall' | 'assisted-recall' | 'guided-repetition' | 'nonverbal';

export interface SeeAndSpeakOutcome {
  activityId: string;
  entitySlug: string;
  word: string;
  level: RecallLevel;
  transcript?: string;
  attempts: number;
  completedAt: string; // ISO 8601
}

// Compiled output

export interface LetterSequence {
  readonly letters: string;
  readonly slotCount: number;
}

export interface CompiledSeeAndSpeak {
  id: string;
  category: 'see-and-speak';
  entitySlug: string;
  word: string;
  acceptedAnswers: string[];
  grounding: Grounding;
  prompts: {
    independentRecall: string;
    hint?: string;
    guidedRepetition: string;
    nonverbal: string;
  };
  nonverbal: { mode: 'word-cards'; cardWords: string[] }; // deterministic shuffled order
}

export interface CompiledColorAndPaint {
  id: string;
  category: 'color-and-paint';
  entitySlug: string;
  correctColor: PaletteColor;
  /** Correct color plus distractors in a deterministic shuffled order. */
  options: PaletteColor[];
  grounding: ColorGrounding;
  prompt: string;
}

export interface TargetRegion {
  minX: number; maxX: number;
  minY: number; maxY: number;
  minZ: number; maxZ: number;
  toleranceMeters: number;
}

export type CompiledActivity =
  | CompiledSeeAndSpeak
  | (Omit<SpatialPlacementActivity, 'relatedWord'> & { id: string; targetRegion: TargetRegion; prompt: string; question?: string })
  | (Omit<SoundAssociationActivity, 'relatedWord'> & { id: string; prompt: string; optionSlugs?: string[] })
  | (Omit<WordBuildingActivity, 'word' | 'relatedWord' | 'entitySlug'> & {
      id: string;
      /** The reused model's entity. Absent for an extra verb/adjective word without a suitable model (text-only cue). */
      entitySlug?: string;
      letterSequence: LetterSequence;
      prompt: string;
      /** Extra words only: `noun` words omit this. */
      wordType?: 'verb' | 'adjective';
      /** Extra words only: the story sentence with the target word blanked, e.g. "The hen ____ the seeds." */
      cue?: string;
    })
  | CompiledColorAndPaint;

export interface CompiledEntity {
  slug: string;
  label: string; // copied from the analysis entity; used by toSceneGraph
  heightMeters: number;
  position: Vector3Like;
  footprint: { widthMeters: number; depthMeters: number };
  interactionType: 'poke' | 'grab' | 'none';
  /** Copied from the validated `EntityAffordances.properName` (false when omitted). */
  properName: boolean;
  /** Number of instances to show (from `EntityAffordances.instanceCount`, default 1). */
  instanceCount: number;
  /** Per-instance variant texts (index order, "" = the default model); present only when some instance has a variant. */
  instanceVariants?: string[];
  /** Ambient effects (absent when none). */
  effects?: EntityEffect[];
}
export interface SceneConfiguration {
  sentenceId: string;
  text: string; // copied verbatim from StorybookAnalysis
  visibleEntitySlugs: string[];
  entities: CompiledEntity[];
  activities: CompiledActivity[];
}

export interface AssetRequirement {
  assetId: string;
  /** Set on a variant model derived from an entity's `instanceVariants` text; absent on the default model. */
  variant?: string;
  source: AssetRequestIntent['source'];
  heightMeters: number;
  entitySlugs: string[];
  sentenceIds: string[];
}

export interface SoundRequirement {
  soundId: string;
  entitySlug: string;
  word?: string;
  prompt: string;
  durationSeconds: number;
  sentenceIds: string[];
}

export interface ScenePlan {
  schemaVersion: typeof SCENE_PLAN_SCHEMA_VERSION;
  sentences: SceneConfiguration[];
  assetRequirements: AssetRequirement[];
  soundRequirements: SoundRequirement[];
  /**
   * Word Discovery data, kept apart from the story: never part of `sentences`, `assetRequirements`
   * or `soundRequirements`, and ignored by `toSceneGraph`, relevance and activities.
   */
  discoveries?: CompiledDiscovery[];
  discoveryEntities?: DiscoveryEntity[];
  /** The validated feature hints that were honoured. Absent in old plans. */
  featureAssignments?: FeatureAssignments;
}

export type AssetManifest = Record<string, { url: string; forwardYawOffsetDegrees?: number }>;

export type PlanValidationIssueCode =
  | ValidationIssueCode
  | 'PLACEMENT_UNRESOLVABLE'
  | 'ACTIVITY_GROUNDING_INVALID'
  | 'INTERACTION_CONFLICT'
  | 'ACTIVITY_CATEGORY_MISMATCH'
  | 'ACTIVITY_CATEGORY_RETIRED' // see-and-speak in a new agent output
  | 'ASSET_CONFLICT'; // one assetId declared with a different source or height

export type PlanErrorCode =
  | AnalysisErrorCode
  | 'PLACEMENT_UNRESOLVABLE'
  | 'ACTIVITY_GROUNDING_INVALID'
  | 'INTERACTION_CONFLICT';

export type PlanError = Omit<AnalysisError, 'code'> & { code: PlanErrorCode };
export type PlanMetrics = AnalysisMetrics;
