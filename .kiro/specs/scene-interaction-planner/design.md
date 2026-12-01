# Design Document: scene-interaction-planner

## Overview

`scene-interaction-planner` converts a validated `StorybookAnalysis` into a validated `ScenePlan`. The `scene-architect` agent, invoked through Kiro CLI V3 exactly like `storybook-analyst`, proposes a `ScenePlanIntent`: which entities get which optional activities, how entities relate spatially (by named anchor or relation-to-reference, never coordinates), what assets/sounds are needed, and concise generation prompts for those assets and sounds. A deterministic Compiler then validates that intent against the source analysis and a configurable virtual stage, resolves every placement to a position, derives per-sentence interaction types, generates every child-facing string from fixed templates, dedupes requirements, and assembles the final `ScenePlan`. The agent never produces text a child sees or hears, and the pipeline runs against fixtures and a fake process runner by default.

The four activity categories are:

1. **See & Speak** (`see-and-speak`): expressive vocabulary. The runtime shows a 3D entity and asks an open-ended question; the child answers by speech.
2. **Spatial Placement & Grouping** (`spatial-placement`): the child grabs subjects and places them relative to a reference.
3. **Listen & Identify** (`sound-association`): modes `touch-to-hear` and `hear-and-find`.
4. **3D Word Building** (`word-building`).

Speech recognition and microphone integration are out of scope. This feature delivers planning contracts, validation, agent instructions, a pure answer-matching helper, and tests.

Pipeline, in order:

1. **Prompt**: the `StorybookAnalysis` is embedded as escaped JSON inside a `<story_analysis>` block.
2. **Invoke**: `scene-architect` runs as a subprocess (no shell), reusing the generalized `invokeAgent`.
3. **Parse stream / final text**: reused unchanged from `storybook-intelligence` (`parseStream`, `parseFinalText`).
4. **Validate intent**: schema checks, grounding checks, dangling-reference checks, See & Speak checks, and generation-prompt checks.
5. **Compile**: resolve placements, derive footprints and Target_Regions, derive interaction types (rejecting conflicts), normalize word-building words, compile See & Speak prompts and card order, generate child-facing strings from templates, dedupe asset/sound requirements, copy sentence text from the analysis.
6. **Assemble**: produce `ScenePlan` + `PlanMetrics`, or a `PlanError`; never throw.

### Key Design Decisions

| Decision | Choice | Rationale |
|---|---|---|
| Coordinate ownership | The Agent never emits a coordinate. It emits an anchor name or `{relation, referenceSlug}`. Only the Compiler computes a `Vector3Like`. | Keeps geometry deterministic and testable without depending on model output. |
| Prompt ownership | Two classes. (1) **Child-facing strings** (all activity prompts, hint, guided-repetition, nonverbal prompts) are built only from fixed templates parameterized by entity label, target word, structured hint fields, and activity id; agent free text never reaches them. (2) **Generation prompts** for Meshy assets and future ElevenLabs sound effects are written by the Agent, never shown to children, and validated strictly: plain text, 3-200 chars (sound) / 3-400 chars (asset), no URLs, no angle brackets or markup, no control characters, no instructions addressed to the user or model. | The agent is best placed to describe an asset or sound; children never see these strings, so strict validation is sufficient. Everything a child sees or hears stays deterministic. |
| See & Speak evaluates identification, not pronunciation | `matchesSpokenAnswer` normalizes and does whole-word matching against accepted answers; no phonetic scoring. It lives in `packages/xr-behaviors`, pure, no dependencies. | Predictable, testable, and consistent with the product rule of positive feedback only. Speech capture is a later milestone. |
| Structured hints, no free text | Hints are `{type:'phonetic'}` or `{type:'semantic', category, soundId?}`; nonverbal alternative is `{mode:'word-cards', distractorWords}`. The Compiler turns them into prompts. | Prevents leaking the answer or injecting unvetted text. |
| Activity optionality | Zero or more Activities per sentence, zero or more per category. | Not every sentence needs an activity. |
| Invalid relation handling | Reject with `PLACEMENT_UNRESOLVABLE`; never substitute a relation or drop the activity. | Strict intent/compiler contract. |
| Interaction conflict handling | Reject with `INTERACTION_CONFLICT`; never pick one type. | A silent pick would make one activity impossible. |
| Interaction mapping | Spatial-placement subjects `grab`; `touch-to-hear` and `hear-and-find` targets `poke`; See & Speak adds no requirement (`none`, speech). | Poke and grab remain for the other activities. |
| Where code lives | Types in `packages/shared/src/scene-plan.ts`. Stage config, validator, compiler, prompt builder, and `planScene` in `packages/generation-engine/src/planning/`. `matchesSpokenAnswer` in `packages/xr-behaviors/src/`. | Matches package responsibilities in the structure steering doc. |
| Validation approach | Hand-written validator, no new dependency. | Consistent with `storybook-intelligence`. |
| Invoker generalization | `invokeAgent(prompt, options, runner, agentName = 'storybook-analyst')`; `AGENT_ARGS` stays exported and unchanged. | Additive; `analyzeStory` is unchanged. |
| SceneEntity additive change | Widen `interactionType` to `'poke' \| 'grab' \| 'none'`; add optional `fitHeight?: number`. `buildTestScene` adds no interaction component for `'none'`. | Lets `toSceneGraph` represent visible, non-interactive entities. |
| Stage representation | Stage_Config is a plain data object passed explicitly to the Compiler. | The Compiler stays a pure function of `(intent, analysis, stageConfig)`. |
| Retry/timeout/abort | Reused unchanged from the `storybook-intelligence` invoker. | Already verified behavior. |

## Architecture

```mermaid
flowchart TD
    A[StorybookAnalysis] --> B[Prompt Builder - pure]
    B -->|prompt string, scene-architect| C[Cli_Invoker]
    C -->|args array, shell false| D[Process_Runner]
    D -->|stdout bytes| E[Stream_Parser]
    E -->|Run_Finished_Event| F[Final Text Parser]
    F -->|ScenePlanIntent| G[Intent Validator]
    A --> G
    G -->|valid intent| H[Compiler]
    A --> H
    I[Stage_Config] --> H
    J[Asset_Manifest] -. toSceneGraph only .-> K
    H --> L[ScenePlan + PlanMetrics]
    H -->|toSceneGraph per sentence| K[SceneGraph]
    M[matchesSpokenAnswer - xr-behaviors] -. validator independent-prompt check; future runtime .-> G
    C -. PlanError .-> N[Result error]
    E -. PlanError .-> N
    F -. PlanError .-> N
    G -. PlanError .-> N
    H -. PlanError .-> N
```

## Components and Interfaces

### Shared contracts (`packages/shared/src/scene-plan.ts`)

```typescript
export const SCENE_PLAN_SCHEMA_VERSION = 'scene-plan.v1' as const;
export const SCENE_PLAN_AGENT_OUTPUT_SCHEMA_VERSION = 'scene-plan.agent.v1' as const;

export const SCENE_PLAN_LIMITS = {
  maxActivitiesPerSentence: 6,
  maxSubjectsPerPlacement: 6,
  soundDurationSeconds: { min: 0.5, max: 10 },
  wordBuildingLetters: { min: 2, max: 10 },
  acceptedAnswers: { minCount: 1, maxCount: 8, maxWords: 3, maxChars: 32 },
  distractorWords: { min: 1, max: 3 },
  soundPromptChars: { min: 3, max: 200 },
  assetPromptChars: { min: 3, max: 400 },
  defaultAspectRatio: 0.6,
} as const;

export type StageAnchorName = 'left' | 'center' | 'right' | 'front-left' | 'front-center' | 'front-right';

export interface StageConfig {
  surfaceHeightMeters: number;       // default 0.9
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
}

export interface SoundAssociationActivity {
  category: 'sound-association';
  mode: 'touch-to-hear' | 'hear-and-find';
  entitySlug: string;
  soundId: string;
  grounding: Grounding;
  relatedWord?: string;
}

export interface WordBuildingActivity {
  category: 'word-building';
  word: string;
  entitySlug: string;
  grounding: Grounding;
  relatedWord?: string;
}

export type ActivityIntent =
  | SeeAndSpeakActivity | SpatialPlacementActivity | SoundAssociationActivity | WordBuildingActivity;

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
```

```typescript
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

export type CompiledActivity =
  | CompiledSeeAndSpeak
  | (Omit<SpatialPlacementActivity, 'relatedWord'> & { id: string; targetRegion: TargetRegion; prompt: string })
  | (Omit<SoundAssociationActivity, 'relatedWord'> & { id: string; prompt: string })
  | (Omit<WordBuildingActivity, 'word' | 'relatedWord'> & { id: string; letterSequence: LetterSequence; prompt: string });

export interface TargetRegion {
  minX: number; maxX: number;
  minY: number; maxY: number;
  minZ: number; maxZ: number;
  toleranceMeters: number;
}

export interface CompiledEntity {
  slug: string;
  label: string;                // copied from the analysis entity; used by toSceneGraph
  heightMeters: number;
  position: Vector3Like;
  footprint: { widthMeters: number; depthMeters: number };
  interactionType: 'poke' | 'grab' | 'none';
}

export interface SceneConfiguration {
  sentenceId: string;
  text: string;                 // copied verbatim from StorybookAnalysis
  visibleEntitySlugs: string[];
  entities: CompiledEntity[];
  activities: CompiledActivity[];
}

export interface AssetRequirement {
  assetId: string;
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
}

export type AssetManifest = Record<string, { url: string; forwardYawOffsetDegrees?: number }>;
```

### Validation issue codes and Plan_Error codes

```typescript
export type PlanValidationIssueCode =
  | ValidationIssueCode
  | 'PLACEMENT_UNRESOLVABLE'
  | 'ACTIVITY_GROUNDING_INVALID'
  | 'INTERACTION_CONFLICT'
  | 'ACTIVITY_CATEGORY_MISMATCH'
  | 'ASSET_CONFLICT';

export type PlanErrorCode =
  | AnalysisErrorCode
  | 'PLACEMENT_UNRESOLVABLE'
  | 'ACTIVITY_GROUNDING_INVALID'
  | 'INTERACTION_CONFLICT';

export type PlanError = Omit<AnalysisError, 'code'> & { code: PlanErrorCode };
export type PlanMetrics = AnalysisMetrics;
```

`SCHEMA_INVALID`, `DANGLING_REFERENCE`, and the other existing codes are reused. `ACTIVITY_CATEGORY_MISMATCH` surfaces as `SCHEMA_INVALID`. All See & Speak shape, answer, hint, nonverbal, and generation-prompt violations surface as `SCHEMA_INVALID`; an undeclared `soundId` or unknown slug surfaces as `DANGLING_REFERENCE`; a non-visible target surfaces as `ACTIVITY_GROUNDING_INVALID`.

### Stage configuration (`packages/generation-engine/src/planning/stageConfig.ts`)

`DEFAULT_STAGE_CONFIG: StageConfig`, a pure constant matching Requirement 2.1 (surface `0.9`, facing `-z`, six anchors, reach box reused from `apps/xr-runtime/src/testScene/testScene.ts`, `footprintAspectRatio: 0.6`).

### Placement resolution (`packages/generation-engine/src/planning/placement.ts`)

- `resolveAnchor(anchor, stageConfig): Vector3Like`
- `deriveFootprint(heightMeters, stageConfig): Footprint`
- `resolveRelative(relation, referencePosition, referenceFootprint, subjectFootprint, stageConfig)`: returns a position and `TargetRegion`, or `{ rejected: true }`.
- `footprintsOverlap(a, b): boolean`
- `withinReachBox(position, footprint, stageConfig): boolean`

### Intent validator (`packages/generation-engine/src/planning/validator.ts`)

`validateScenePlanIntent(intent, analysis, stageConfig): { ok: true } | { ok: false; issues: ValidationIssue[] }`. Checks:

- **Shape**: known fields only, correct enums; each `ActivityIntent` matches exactly its declared `category` (`ACTIVITY_CATEGORY_MISMATCH`).
- **Referential integrity**: every `entitySlug`/`referenceSlug`/`subjectSlugs` entry exists in `analysis.entities`; every `soundId` exists in `intent.sounds` (`DANGLING_REFERENCE`).
- **Grounding**: `sentence` grounding checks against the sentence's entities, vocabulary, and actions; `related` requires a cross-referenced word/entity elsewhere in the analysis (`ACTIVITY_GROUNDING_INVALID`).
- **Relation/affordance checks** (Requirement 3.1-3.5): `PLACEMENT_UNRESOLVABLE`.
- **See & Speak** (Requirement 5): accepted-answer count/format/uniqueness/normalization; target word included and linked to the entity's vocabulary; no accepted answer equal to another entity's label, slug, or linked vocabulary word; hint structure (enum category, `soundId` declared and linked to the same entity); nonverbal distractors (1-3, in analysis vocabulary, distinct from target word, accepted answers, and each other); target visible in the sentence; no unknown fields.
- **Independent-recall leak check** (Requirement 6.2): the validator renders the independent-recall template for the target and rejects any intent for which `matchesSpokenAnswer(prompt, acceptedAnswers)` is true.
- **Sound duration bound** (Requirement 9.3) and **word-building** length/character checks (Requirement 10.2, 10.3).
- **Generation prompts** (Requirement 9.4): `validateGenerationPrompt(text, kind: 'sound' | 'asset')` returns ok only when the text is plain text within the length bound (3-200 / 3-400), contains no `://`, `www.`, `<`, `>`, or Unicode control characters (including newlines), and does not match the fixed deny list of user/model-directed phrases (for example `ignore previous`, `you must`, `please`, `instructions`, `system prompt`).

### Interaction type derivation (`packages/generation-engine/src/planning/interaction.ts`)

`deriveInteractionTypes(sentence)` returns a map or a conflict. Requirements: spatial-placement subjects require `grab`; `touch-to-hear`/`hear-and-find` targets require `poke`; `see-and-speak` and `word-building` require nothing. An entity with both `grab` and `poke` requirements is a conflict; otherwise grab, else poke, else `none`.

### Word-building normalization (`packages/generation-engine/src/planning/wordBuilding.ts`)

`normalizeWord(word)` uppercases and rejects any character outside `A`-`Z` (`'char'`) or length outside `[2, 10]` (`'length'`). `toLetterSequence(letters)` returns `LetterSequence`.

### Answer matcher (`packages/xr-behaviors/src/matchesSpokenAnswer.ts`)

```typescript
export function normalizeSpoken(text: string): string[]; // tokens
export function matchesSpokenAnswer(transcript: string, acceptedAnswers: readonly string[]): boolean;
```

Pure, deterministic, no dependencies. Normalization: lowercase; replace every character other than letters, digits, apostrophe, hyphen, and whitespace with a space; collapse whitespace; drop leading articles `a`, `an`, `the`. Each accepted answer goes through the same normalization. The result is true iff some normalized answer's token sequence appears contiguously in the normalized transcript tokens (an empty normalized answer never matches). No phonetic scoring. It evaluates word identification, not pronunciation quality.

### Prompt templates (`packages/generation-engine/src/planning/prompts.ts`)

Pure functions for every child-facing string. Parameters are entity labels, the target word, structured hint fields, and activity ids only.

- `independentRecallPrompt(kind)` → `"What is this?"` / `"Who is this?"` (kind `character`)
- `hintPrompt(hint, word)` → phonetic: `"It starts with the letter ${word[0].toUpperCase()}."`; semantic: `"It's a kind of ${category}."` plus `" Listen to the sound it makes."` when `soundId` is present
- `guidedRepetitionPrompt(word, label, kind)` → `"This is a ${word}. Can you say ${word}?"` (`an` before a, e, i, o, u); `"This is ${label}. Can you say ${label}?"` for characters
- `nonverbalPrompt()` → `"Can you tap the word that matches?"`
- `cardWordOrder(activityId, words)`: seeded Fisher-Yates shuffle; the seed is a 32-bit FNV-1a hash of `activityId` feeding mulberry32. The output is a permutation of `words`, identical for identical inputs.
- `placementPrompt(subjectLabels, relation, referenceLabel)` → `"Can you put the ${subjectLabels.join(' and ')} ${RELATION_PHRASE[relation]} the ${referenceLabel}?"`
- `touchToHearPrompt(label)` → `"Touch the ${label} to hear its sound."`
- `hearAndFindPrompt()` → `"Listen! Can you find what made that sound?"`
- `wordBuildingPrompt(label)` → `"Can you spell ${label}?"`

There is no template for sound or asset generation prompts; those are Agent-written and validated.

### Compiler (`packages/generation-engine/src/planning/compiler.ts`)

`compileScenePlan(intent, analysis, stageConfig)` per sentence: resolves base + override placements, builds `CompiledEntity[]`, rejects on reach-box/overlap failure, derives interaction types and rejects conflicts, compiles each `ActivityIntent` (Target_Regions, normalized words, See & Speak prompts and card order, template prompts), and copies `sentenceId`/`text` from `analysis`. Then it dedupes `assets`/`sounds` by id, unioning referencing slugs/sentence ids. Agent-written generation prompts pass through unchanged after validation.

Compiler decisions:

- **Order of checks**: validation issues, then `INTERACTION_CONFLICT` for any sentence (needs no geometry), then `PLACEMENT_UNRESOLVABLE` per sentence in analysis order.
- **Elevation**: `elevationMeters` is the entity's height above the stage surface. Anchor placements put the base at `surface + elevation`; relative placements never sit lower than that.
- **Overlap**: `footprintsOverlap` is horizontal only, so pairs directly related by `on`, `inside`, `above`, `under` or `below` are exempt from the overlap check.
- **Asset ids**: one `assetId` may be requested by several entities if the source and height are identical (deduped, entity slugs unioned); a different source or height is rejected by the validator with `ASSET_CONFLICT` (surfaces as `INTEGRITY_VIOLATION`). Sound ids are unique per intent; sentences reference them through `sound-association` activities and semantic hint `soundId`s.
- **Unreferenced requirements**: an asset whose entities are never visible, and a sound no activity references, are not emitted (no credits spent on unused assets).
- **Spatial target region**: for several subjects, the region is the bounding box of each subject's region; it spans the reference's x/z position.
- **Activity ids**: `{sentenceId}-a{n}`, with `n` the 1-based index in the sentence's activity list.

`toSceneGraph(plan, sentenceId, manifest)` returns `{ graph, warnings }`. It maps each `CompiledEntity` plus its resolved asset into a `SceneEntity`, carrying `label`, `assetUrl`, `interactionType` (including `'none'`), and `fitHeight` (the entity's `heightMeters`); `rotation.y` is the manifest's `forwardYawOffsetDegrees` in radians. It never throws: an entity with no asset requirement or no manifest entry is omitted and reported in `warnings` (`MISSING_ASSET_REQUIREMENT`, `MISSING_MANIFEST_ENTRY`), and an unknown sentence id gives an empty graph with an `UNKNOWN_SENTENCE` warning.

### Agent configuration (`.kiro/agents/scene-architect.json`)

Same shape as `storybook-analyst.json`: `tools: []`, `includeMcpJson: false`, `includePowers: false`, the same six `deny` rules. The `prompt` describes:

- INPUT: a `<story_analysis>` block with escaped JSON, marked as data, with the embedded-instruction-ignoring rule.
- OUTPUT: schema `scene-plan.agent.v1`. Use only input entities; anchors or relation+reference, never coordinates; at most `maxActivitiesPerSentence` activities per sentence; zero is valid; honest `grounding`/`relatedWord`.
- See & Speak rules: the word comes from vocabulary linked to the entity; give a short list of spoken variants (1-8, 1-3 words each, lowercase) that includes the word and never names another story entity; hints and the nonverbal alternative are structured data only; never write any child-facing prompt text.
- Generation prompts: write concise plain-text prompts for assets (3-400 chars) and sounds (3-200 chars); no URLs, markup, or instructions.
- Never populate sentence text (no such field exists).

### Invoker generalization (`packages/generation-engine/src/analysis/cli/invoker.ts`)

```typescript
export function invokeAgent(
  prompt: string,
  options: InvokerOptions,
  runner: ProcessRunner,
  agentName: string = 'storybook-analyst',
): Promise<InvokeResult>
```

`AGENT_ARGS` stays exported and unchanged. `invokeAgent` builds `args` as the same literal flag sequence with `agentName` substituted for the hardcoded agent name, followed by the prompt, so the default call yields byte-identical `args`.

### Scene planning prompt builder (`packages/generation-engine/src/planning/prompt.ts`)

`buildScenePlanPrompt(analysis)` mirrors `analysis/prompt.ts` escaping (`<`, `>`, `&`) around a `<story_analysis>` block.

### Planning service (`packages/generation-engine/src/planning/service.ts`)

```typescript
export interface PlanSceneOptions extends InvokerOptions {
  retryOnTimeout?: boolean;
  runner?: ProcessRunner;
  maxLineBytes?: number;
  stageConfig?: StageConfig;
}

export type PlanSceneResult =
  | { ok: true; plan: ScenePlan; metrics: PlanMetrics }
  | { ok: false; error: PlanError; metrics: PlanMetrics };

export async function planScene(analysis: StorybookAnalysis, options?: PlanSceneOptions): Promise<PlanSceneResult>
```

Mirrors `analyzeStory`: build prompt, invoke `scene-architect`, parse stream and final text, require `success`, reject truncation, validate, compile, map failures to `PlanError`. Never throws for a specified failure.

## Data Models

### Stage anchors (default)

| Anchor | x (m) | z (m) |
|---|---|---|
| `left` | `-2 × spacing` | `-0.65` |
| `center` | `0` | `-0.65` |
| `right` | `2 × spacing` | `-0.65` |
| `front-left` | `-1 × spacing` | `-0.45` |
| `front-center` | `0` | `-0.45` |
| `front-right` | `1 × spacing` | `-0.45` |

The default `anchorSpacingMeters` is `0.25`. Back row z `-0.65`, front row z `-0.45`: the earlier values (`-0.8` to `-1.2`) lay outside the reach box (`z` in `[-0.8, -0.3]`), so no entity could ever be placed at them.

### Target_Region derivation per relation

| Relation | Region basis |
|---|---|
| `near`, `beside` | Box centered at an offset position beside the reference footprint, width = subject footprint + tolerance |
| `in-front-of`, `behind` | Box offset along ±z from the reference footprint edge |
| `above` | Box starting at reference top + tolerance, extending upward by subject height |
| `below` | Box ending at reference bottom − tolerance, requires reference `elevationMeters ≥ subject.heightMeters` exactly (no tolerance added). The subject keeps a `tolerance` gap under the reference when there is room; for elevations in `[heightMeters, heightMeters + tolerance)` it sits flush on the stage surface, so the Compiler never rejects an intent the validator accepted for this rule. |
| `inside` | Box matching the reference footprint and height (requires `container`) |
| `on` | Box at reference top surface (requires `surface`) |
| `under` | Box at stage surface below reference, height ≤ clearance/elevation (requires `surface`) |
| `give-to` | Box near the reference character's reach (requires `kind === 'character'`) |

### Error `details` by code

| Code | `details` fields |
|---|---|
| `PLACEMENT_UNRESOLVABLE` | `sentenceId`, `entitySlug` or `entitySlugs`, `relation?`, `reason` |
| `ACTIVITY_GROUNDING_INVALID` | `sentenceId`, `activityId`, `grounding`, `reason` |
| `INTERACTION_CONFLICT` | `sentenceId`, `entitySlug`, `activityIds` |

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system-essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

Prework reflection consolidated: footprint derivation (2.3) folds into Property 2; the unaffordanced-relations case (3.6) is an example test; asset and sound dedup (9.1, 9.2) are one property; word length (10.2) and character validity (10.3) stay separate because they need different generators; the card-order and recall-prompt checks are separate from the template property because they test different functions; the invoker-argument check (11.1) is separate from the prompt-tag unit test.

### Property 1: Anchor resolution is deterministic and configuration-only

*For any* `StageConfig` and any `StageAnchorName`, resolving that anchor twice with the same `StageConfig` returns the same `Vector3Like`, depending only on the `StageConfig`.

**Validates: Requirements 2.2**

### Property 2: Reach-box and footprint-overlap rejection is exact

*For any* generated set of entity heights and resolved positions for a sentence, `compileScenePlan` rejects with `PLACEMENT_UNRESOLVABLE` if and only if at least one position-plus-footprint falls outside the reach box or at least two footprints overlap.

**Validates: Requirements 2.3, 2.4, 2.5**

### Property 3: Affordance-gated relations are rejected exactly when the affordance is missing

*For any* generated reference entity and any relation among `inside`, `on`, `under`, `give-to`, removing the single required affordance or property causes `validateScenePlanIntent` to report `PLACEMENT_UNRESOLVABLE`, and restoring it allows validation to succeed.

**Validates: Requirements 3.1, 3.2, 3.5**

### Property 4: Clearance and elevation boundaries for `under` and `below` are enforced at the configured threshold

*For any* generated subject `heightMeters` and reference `clearanceMeters`/`elevationMeters`, validation reports `PLACEMENT_UNRESOLVABLE` for `under` if and only if the clearance is less than the subject height, and for `below` if and only if the elevation is less than the subject height.

**Validates: Requirements 3.3, 3.4**

### Property 5: Every spatial-placement activity compiles a Target_Region derived from its relation and reference

*For any* valid `SpatialPlacementActivity`, `compileScenePlan` produces a `targetRegion` that is non-empty, contains the reference's resolved position, and is a deterministic function of the relation and the reference's footprint.

**Validates: Requirements 3.7**

### Property 6: Activity fields matching a different category than declared are always rejected

*For any* valid `ActivityIntent`, substituting the field set of a different category while keeping the declared `category` causes validation to report `ACTIVITY_CATEGORY_MISMATCH`.

**Validates: Requirements 4.5, 5.7**

### Property 7: Grounding violations are detected for both grounding kinds

*For any* valid `ActivityIntent` with `grounding: 'sentence'`, replacing its referenced word/entity with one absent from that sentence's vocabulary/entities/actions yields `ACTIVITY_GROUNDING_INVALID`; *for any* valid `ActivityIntent` with `grounding: 'related'`, removing its cross-sentence reference yields `ACTIVITY_GROUNDING_INVALID`.

**Validates: Requirements 7.1, 7.2, 5.6**

### Property 8: Dangling entity references are always detected

*For any* valid `ScenePlanIntent`, replacing any one entity-slug-valued field (`entitySlug`, `referenceSlug`, an entry of `subjectSlugs`) or any `soundId` with a value absent from the analysis or declared sounds yields `DANGLING_REFERENCE`.

**Validates: Requirements 7.3, 7.4, 5.4**

### Property 9: See & Speak accepted answers are validated exactly

*For any* generated `acceptedAnswers` list, validation accepts it if and only if it has 1-8 entries, every entry is 1-3 words of letters/apostrophes/hyphens/spaces, at most 32 characters, lowercase, and unique, the list includes the target word, and no entry equals another story entity's label, slug, or linked vocabulary word.

**Validates: Requirements 5.1, 5.2, 5.3**

### Property 10: See & Speak hint and nonverbal alternative are validated exactly

*For any* generated `hint` and `nonverbalAlternative`, validation accepts them if and only if the hint is `{type:'phonetic'}` or `{type:'semantic', category}` with a category in the fixed enum and an optional `soundId` declared for the same entity, and the nonverbal alternative has mode `word-cards` with 1-3 `distractorWords` that are in the analysis vocabulary and distinct from the target word, every accepted answer, and each other.

**Validates: Requirements 5.4, 5.5, 5.7**

### Property 11: Interaction type derivation follows the grab/poke/none precedence with no false conflict

*For any* generated set of Activities for one entity in one sentence that does not require both `'grab'` and `'poke'`, `deriveInteractionTypes` assigns exactly one of `'grab'`, `'poke'`, `'none'` by precedence (spatial subject → `'grab'`; else sound target → `'poke'`; else `'none'`), and a `see-and-speak` Activity alone yields `'none'`.

**Validates: Requirements 6.6, 8.1, 8.2, 8.3**

### Property 12: Conflicting interaction requirements are always rejected, never resolved by substitution

*For any* generated entity with at least one Activity requiring `'grab'` and one requiring `'poke'` in the same sentence, `compileScenePlan` rejects with `INTERACTION_CONFLICT` identifying the sentence id, entity slug, and conflicting activity ids, and produces no `ScenePlan`.

**Validates: Requirements 8.4**

### Property 13: Asset and sound requirements are deduped by id with a complete reference union

*For any* generated `ScenePlanIntent` in which two or more entities or sentences request the same `assetId` (respectively `soundId`), `compileScenePlan` emits exactly one requirement for that id whose `entitySlugs`/`sentenceIds` equal the duplicate-free union of all referencing entities/sentences.

**Validates: Requirements 9.1, 9.2**

### Property 14: Sound duration outside the configured bound is always rejected, inside is always accepted

*For any* generated `durationSeconds`, validation reports `SCHEMA_INVALID` if and only if the value is outside `[0.5, 10]`.

**Validates: Requirements 9.3**

### Property 15: Generation prompts are bounded plain text

*For any* generated string used as an asset or sound Generation_Prompt, `validateGenerationPrompt` accepts it if and only if its length is within 3-400 (asset) or 3-200 (sound), and it contains no URL, no `<` or `>`, no control character, and no deny-listed instruction phrase; an accepted prompt is passed through to the compiled requirement unchanged.

**Validates: Requirements 9.4**

### Property 16: Every child-facing string comes from a fixed template, never from agent-supplied free text

*For any* generated `ScenePlanIntent`, including one whose agent-controlled free-text fields (generation prompts, `relatedWord`, unknown extra fields) contain adversarial text, every child-facing string in the compiled `ScenePlan` (activity, hint, guided-repetition, and nonverbal prompts) matches one of the Compiler's fixed template patterns and contains no text from those agent-controlled fields other than template parameters (label, target word, hint category, hint letter).

**Validates: Requirements 6.3, 6.4, 6.5, 9.5**

### Property 17: Independent-recall prompt never reveals the target or accepted answers

*For any* valid `see-and-speak` Activity, the compiled independent-recall prompt is exactly `"What is this?"` (or `"Who is this?"` for characters), and no accepted answer occurs as a whole-word sequence in it; *for any* accepted answers that do occur in that prompt (for example `["what"]`), validation rejects the intent.

**Validates: Requirements 6.1, 6.2**

### Property 18: Word-card order is a deterministic permutation seeded by activity id

*For any* activity id, target word, and distractor words, the compiled `cardWords` is a permutation of `[word, ...distractors]` (same multiset, no additions or losses), and compiling twice with the same activity id yields the identical order.

**Validates: Requirements 6.5**

### Property 19: Compiled sentence text always equals the source analysis text

*For any* `StorybookAnalysis` and valid `ScenePlanIntent`, every `SceneConfiguration.text` equals the `text` of the corresponding analysis sentence exactly, regardless of sentence-text-shaped content elsewhere in the intent.

**Validates: Requirements 9.6**

### Property 20: Word normalization preserves the A-Z letter multiset including repeats

*For any* word of letters in any case, `normalizeWord` either rejects it or returns an uppercase string whose letter multiset equals that of the case-folded original.

**Validates: Requirements 10.1**

### Property 21: Letter-sequence length outside the configured bound is always rejected

*For any* generated word whose normalized A-Z length is outside `[2, 10]`, validation reports `SCHEMA_INVALID`; for any length inside, no length-related issue is reported.

**Validates: Requirements 10.2**

### Property 22: Any character outside A-Z causes rejection

*For any* generated word containing at least one character whose uppercase form is not in `A`-`Z`, `normalizeWord` returns `{ ok: false, reason: 'char' }` and validation reports `SCHEMA_INVALID`.

**Validates: Requirements 10.3**

### Property 23: Compiled slot count always equals the normalized letter sequence length

*For any* valid `word-building` Activity, `letterSequence.slotCount` equals `letterSequence.letters.length`, and the compiled plan contains no letter-position or letter-geometry field.

**Validates: Requirements 10.4**

### Property 24: Any accepted answer embedded in surrounding words matches

*For any* non-empty accepted-answer list, any accepted answer, and any surrounding words with arbitrary case and punctuation placed before and after it, `matchesSpokenAnswer` returns true.

**Validates: Requirements 6.7, 6.8**

### Property 25: A transcript containing no accepted answer as a whole word never matches

*For any* transcript whose normalized tokens contain none of the accepted answers' token sequences as a contiguous run (including transcripts where an answer appears only as a substring of a longer word), `matchesSpokenAnswer` returns false.

**Validates: Requirements 6.7**

### Property 26: Articles and punctuation never change the matcher result

*For any* transcript and accepted-answer list, prepending `a`/`an`/`the` to the transcript or inserting punctuation between its words yields the same `matchesSpokenAnswer` result as the original.

**Validates: Requirements 6.7**

### Property 27: Failure modes always map to a structured, non-thrown `PlanError`

*For any* injected failure (spawn error, timeout, abort, non-zero exit, stdout overflow, malformed JSON, schema invalid, dangling reference, grounding invalid, placement unresolvable, interaction conflict) or any intent that passes validation and compilation, `planScene` resolves with `{ ok: false, error, metrics }` carrying the matching `PlanErrorCode`, or `{ ok: true, plan, metrics }`.

**Validates: Requirements 11.2, 11.3, 11.4, 11.6**

### Property 28: Invoker argument-array integrity is preserved under agent-name generalization

*For any* call to `invokeAgent` without an explicit `agentName`, the argument array equals `[...AGENT_ARGS, prompt]`; *for any* call with an explicit `agentName`, only the element at the position of `storybook-analyst` differs.

**Validates: Requirements 11.1**

## Error Handling

All failures resolve to a `PlanError` (`code`, `message`, `details`), reusing `AnalysisErrorCode` values for every stage shared with `storybook-intelligence`. The validator maps its issues to a `PlanErrorCode` using the existing `classifyIssue`/`issuesToError` logic for the schema/integrity/dangling-reference family, and reports `PLACEMENT_UNRESOLVABLE` and `ACTIVITY_GROUNDING_INVALID` directly. `ACTIVITY_CATEGORY_MISMATCH`, See & Speak shape violations, and invalid generation prompts surface as `SCHEMA_INVALID`. `INTERACTION_CONFLICT` is raised by the Compiler after validation passes, because it depends on the fully assembled Activity set for an entity. `planScene` never throws for a specified failure; an unspecified internal defect propagates as a rejected promise.

## Testing Strategy

**Unit tests** cover: `DEFAULT_STAGE_CONFIG` values; the four `ActivityIntent` shapes round-tripping through the validator; the "no forced activity/category" example; compiled See & Speak prompts for the kitten fixture (all template strings, "an apple" article, "Who is this?" for a character, hint variants with and without `soundId`); the `scene-architect.json` prompt-contract test (parses the file; asserts `tools: []`, six deny rules, `includeMcpJson`/`includePowers` false, prompt contains `scene-plan.agent.v1` and `<story_analysis>`); the prompt builder escaping; `toSceneGraph` output shape against the fixtures and the existing GLB manifest; `matchesSpokenAnswer` examples (articles, punctuation, multi-word answers, substring non-match); and a mocked-stream integration test for `planScene`.

**Property tests** (fast-check, Vitest) cover the 28 properties above. Each property is one property-based test with at least 100 iterations, tagged `// Feature: scene-interaction-planner, Property N: <title>`. Properties 1-23 test pure Compiler/Validator/placement/interaction/word-building functions, Properties 24-26 test `matchesSpokenAnswer` in `packages/xr-behaviors`, and Properties 27-28 test `planScene`/`invokeAgent` with a fake `ProcessRunner`. No test invokes the real `kiro-cli`. Speech recognition and word-card rendering are not tested because they are out of scope.
