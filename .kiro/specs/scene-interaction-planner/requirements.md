# Requirements Document

## Introduction

The `scene-interaction-planner` feature (conceptually "Scene & Interaction Planner") turns a validated `StorybookAnalysis` into a validated, deterministically compiled set of per-sentence scene configurations and interaction plans: required 3D assets, required sounds, entity placements, and zero or more activities per sentence drawn from exactly four categories: See & Speak (expressive vocabulary), Spatial Placement & Grouping, Listen & Identify (sound association), and 3D Word Building. A new `scene-architect` Kiro CLI V3 custom agent, invoked the same restrictive way as `storybook-analyst`, proposes an intent; deterministic code validates that intent and owns every coordinate, every child-facing string, and every piece of sentence text.

Ownership rules:

- The Agent proposes which entities get which activities, how entities relate spatially (by relation and anchor names, never coordinates), and concise generation prompts for 3D assets and sound effects. Generation prompts are never shown to children; the Compiler validates them strictly as bounded plain text.
- The Compiler resolves anchors and relations to positions, derives footprints, rejects invalid or conflicting placements, and generates every child-facing string (activity prompts, hint prompts, guided-repetition prompts, nonverbal prompts) from fixed templates.
- Sentence text shown to the child is always copied from the `StorybookAnalysis`.

### Out of Scope

- Speech recognition, microphone integration, and any runtime that listens to or scores a child's answer. For See & Speak, only planning contracts, validation, agent instructions, the pure `matchesSpokenAnswer` helper, and tests are in scope. Speech recognition on Quest Browser remains an unverified, documented fallback concern.
- Runtime rendering of the See & Speak word cards (cards are runtime-procedural, not assets) and recording of `SeeAndSpeakOutcome` values (types only here).
- Character animation, skeletal rigging, animated reenactment, animation timelines, and any `TimelinePlayer` or animation primitive
- Descriptive-attribute comparison activities (for example, "find the red ball")
- IWSDK runtime handlers that execute placement activities, play sounds, or run the spelling interaction
- ElevenLabs or any other sound-generation integration (the Compiler emits sound requirements only)
- Automated Meshy 3D asset generation (the Compiler emits asset requirements only; a manifest mapping asset ids to URLs is supplied externally)
- The companion app and any OCR or page-scan extraction
- Executing live inference against `scene-architect` as part of the default automated test suite

## Glossary

- **Planner**: The combination of the `scene-architect` Agent and the deterministic `planScene` orchestration function that produces a `ScenePlan` from a `StorybookAnalysis`.
- **Agent**: The `scene-architect` Kiro CLI V3 custom agent defined in `.kiro/agents/scene-architect.json`, configured with no tools and the same deny-all permission rules as `storybook-analyst`.
- **Scene_Plan_Intent**: The JSON object returned by the Agent, schema version `scene-plan.agent.v1`, proposing activities, placements (by anchor or relation, never coordinates), asset needs, and sound needs, keyed by sentence id and entity slug.
- **Compiler**: The deterministic module that validates a Scene_Plan_Intent against the source `StorybookAnalysis` and a Stage_Config, resolves every placement to a position, derives footprints and interaction types, generates child-facing strings from templates, dedupes requirements, and produces a `ScenePlan`.
- **Scene_Plan**: The final validated result, schema version `scene-plan.v1`, containing per-sentence Scene_Configurations, Asset_Requirements, and Sound_Requirements.
- **Stage_Config**: The configurable virtual stage description: surface height in local-floor space, user origin and facing, named Stage_Anchors with spacing, and the reach/comfort box.
- **Stage_Anchor**: One of `left`, `center`, `right`, `front-left`, `front-center`, `front-right`, resolved by the Compiler to a position using Stage_Config.
- **Placement**: Either an Anchor_Placement (a Stage_Anchor name) or a Relative_Placement (a Spatial_Relation plus a reference entity slug). Coordinates are never accepted from the Agent.
- **Spatial_Relation**: One of `near`, `beside`, `inside`, `on`, `under`, `above`, `below`, `in-front-of`, `behind`, `give-to`.
- **Affordance**: A declared capability of a reference entity that gates certain Spatial_Relations: `container` (required for `inside`), `surface` (required for `on` and `under`).
- **Entity_Footprint**: The axis-aligned horizontal extent and height the Compiler derives for an entity from its `heightMeters` and a fixed aspect assumption.
- **Activity**: One optional, per-sentence child interaction belonging to exactly one Activity_Category, grounded in either `sentence` or `related` vocabulary/entities.
- **Activity_Category**: One of exactly four values: `see-and-speak`, `spatial-placement`, `sound-association`, `word-building`.
- **See_And_Speak_Activity**: An Activity in which the runtime shows one 3D entity and asks an open-ended question that the child answers by speech.
- **Accepted_Answers**: The list of spoken answer variants (for example `["cat","kitten","kitty"]`) that a See_And_Speak_Activity accepts as identifying its target entity.
- **Hint**: Optional structured data on a See_And_Speak_Activity, either `{type:'phonetic'}` or `{type:'semantic', category, soundId?}`; the Compiler turns it into a hint prompt from a template.
- **Entity_Category**: One of `animal`, `toy`, `food`, `vehicle`, `clothing`, `furniture`, `nature`, `person`, `place`, `object`.
- **Nonverbal_Alternative**: Structured data `{mode:'word-cards', distractorWords}` describing poke-able word cards the future runtime shows for a child who does not answer by speech.
- **Recall_Level**: One of `independent-recall`, `assisted-recall`, `guided-repetition`, `nonverbal`, tracked separately in a `SeeAndSpeakOutcome`.
- **Sound_Mode**: One of `touch-to-hear`, `hear-and-find`, used by `sound-association` (Listen & Identify) Activities.
- **Grounding**: Either `sentence` (the Activity's words/entities come from that sentence's own vocabulary, entities, or actions) or `related` (the Activity reinforces a word or entity from elsewhere in the same `StorybookAnalysis`, explicitly cross-referenced).
- **Scene_Configuration**: The per-sentence record of which entities are visible, any per-sentence Placement overrides, and the Activities for that sentence.
- **Generation_Prompt**: A concise plain-text prompt written by the Agent for a 3D asset (Meshy) or a sound requirement (future ElevenLabs Text-to-Sound Effects). Never shown to children.
- **Child_Facing_String**: Any string the child sees or hears: activity prompts, hint prompts, guided-repetition prompts, nonverbal prompts, and sentence text.
- **Asset_Requirement**: A deduped record `{ assetId, source, entitySlugs, sentenceIds }` describing one 3D asset the Compiler determined is needed.
- **Sound_Requirement**: A deduped record `{ soundId, entitySlug, word, prompt, durationSeconds, sentenceIds }` describing one sound effect the Compiler determined is needed.
- **Asset_Manifest**: An externally supplied mapping from `assetId` to `{ url, forwardYawOffsetDegrees? }`, used only by `toSceneGraph`.
- **Target_Region**: An axis-aligned box with tolerance, derived by the Compiler from a Spatial_Relation and a reference entity's resolved position and Entity_Footprint.
- **Letter_Sequence**: The uppercase-A-Z-only normalized form of a vocabulary word chosen for a `word-building` Activity, together with its slot count.
- **Answer_Matcher**: The pure function `matchesSpokenAnswer(transcript, acceptedAnswers)` in `packages/xr-behaviors`.
- **Plan_Error**: The structured error with a discriminated `code`, a `message`, and `details`, returned by `planScene` instead of throwing.
- **Plan_Metrics**: The structured execution metrics for one `planScene` call, reusing the `AnalysisMetrics` shape.

## Requirements

### Requirement 1: Scene Plan Contracts

**User Story:** As a developer, I want the scene-plan data shapes defined once in `packages/shared`, so that the Compiler, the Agent contract, and future `xr-runtime` consumers use identical types.

#### Acceptance Criteria

1. THE Shared_Package SHALL export TypeScript types for Stage_Config, Stage_Anchor, Placement, Spatial_Relation, Affordance, Activity, Activity_Category, Entity_Category, Hint, Nonverbal_Alternative, Scene_Plan_Intent, Scene_Configuration, Asset_Requirement, Sound_Requirement, Asset_Manifest, Target_Region, and Scene_Plan.
2. THE Shared_Package SHALL export the constants `SCENE_PLAN_SCHEMA_VERSION` (`scene-plan.v1`), `SCENE_PLAN_AGENT_OUTPUT_SCHEMA_VERSION` (`scene-plan.agent.v1`), and `SCENE_PLAN_LIMITS`.
3. THE Shared_Package SHALL declare the Plan_Error `code` as a union that includes every `AnalysisErrorCode` literal plus at least `PLACEMENT_UNRESOLVABLE`, `ACTIVITY_GROUNDING_INVALID`, and `INTERACTION_CONFLICT`.
4. THE Shared_Package SHALL declare Spatial_Relation as exactly the ten literals `near`, `beside`, `inside`, `on`, `under`, `above`, `below`, `in-front-of`, `behind`, `give-to`.
5. THE Shared_Package SHALL declare Activity_Category as exactly the four literals `see-and-speak`, `spatial-placement`, `sound-association`, `word-building`.
6. THE Shared_Package SHALL add no runtime dependency to its `package.json` as a result of these contracts.
7. THE Shared_Package SHALL widen the existing `SceneEntity.interactionType` field to include `'none'` in addition to `'poke'` and `'grab'`, and SHALL add an optional `fitHeight?: number` field to `SceneEntity`.
8. THE Shared_Package SHALL export a `SeeAndSpeakOutcome` type with fields `activityId`, `entitySlug`, `word`, `level` (one of `independent-recall`, `assisted-recall`, `guided-repetition`, `nonverbal`), optional `transcript`, `attempts`, and `completedAt` (ISO string), and SHALL NOT implement any recording logic for it.

### Requirement 2: Stage Configuration and Anchor Resolution

**User Story:** As a developer, I want a single configurable description of the virtual stage, so that every placement in a Scene_Plan resolves to a geometrically consistent, reachable position.

#### Acceptance Criteria

1. THE Stage_Config SHALL define a default surface height of `0.9` meters in local-floor space, a user origin at `(0, 0, 0)` facing `-z`, and a fixed set of named Stage_Anchors (`left`, `center`, `right`, `front-left`, `front-center`, `front-right`) with a configurable spacing value.
2. WHEN the Compiler resolves an Anchor_Placement, THE Compiler SHALL return a position derived only from the Stage_Config's anchor definitions and spacing, with no per-call randomness.
3. THE Compiler SHALL derive each entity's Entity_Footprint from its `heightMeters` and a fixed aspect assumption defined in the Stage_Config.
4. IF a resolved entity position together with its Entity_Footprint falls outside the Stage_Config's reach/comfort box, THEN THE Compiler SHALL reject the Scene_Plan_Intent with a `PLACEMENT_UNRESOLVABLE` Plan_Error identifying the sentence id and entity slug.
5. IF two or more entities' Entity_Footprints overlap within the same sentence's Scene_Configuration, THEN THE Compiler SHALL reject the Scene_Plan_Intent with a `PLACEMENT_UNRESOLVABLE` Plan_Error identifying the sentence id and the overlapping entity slugs.

### Requirement 3: Spatial Relation Validation

**User Story:** As a developer, I want each Spatial_Relation checked against the reference entity's declared Affordances before placement, so that the Compiler never produces a physically nonsensical scene.

#### Acceptance Criteria

1. IF a Relative_Placement specifies relation `inside` and the reference entity does not declare the `container` Affordance, THEN THE Compiler SHALL reject the Scene_Plan_Intent with a `PLACEMENT_UNRESOLVABLE` Plan_Error and SHALL NOT substitute a different relation.
2. IF a Relative_Placement specifies relation `on` or `under` and the reference entity does not declare the `surface` Affordance, THEN THE Compiler SHALL reject the Scene_Plan_Intent with a `PLACEMENT_UNRESOLVABLE` Plan_Error and SHALL NOT substitute a different relation.
3. IF a Relative_Placement specifies relation `under` and the reference entity's declared clearance (an explicit `clearanceMeters` value, or the reference's elevation above the stage surface when no explicit value is declared) is less than the subject entity's `heightMeters`, THEN THE Compiler SHALL reject the Scene_Plan_Intent with a `PLACEMENT_UNRESOLVABLE` Plan_Error.
4. IF a Relative_Placement specifies relation `below` and the reference entity is not elevated above the stage surface by at least the subject entity's `heightMeters`, THEN THE Compiler SHALL reject the Scene_Plan_Intent with a `PLACEMENT_UNRESOLVABLE` Plan_Error.
5. IF a Relative_Placement specifies relation `give-to` and the reference entity's kind is not `character`, THEN THE Compiler SHALL reject the Scene_Plan_Intent with a `PLACEMENT_UNRESOLVABLE` Plan_Error.
6. WHEN a Relative_Placement specifies relation `near`, `beside`, `above`, `in-front-of`, or `behind` and the reference entity exists and is visible in the same sentence, THE Compiler SHALL resolve the Placement without requiring a declared Affordance.
7. THE Compiler SHALL compile a Target_Region for every `spatial-placement` Activity from its Spatial_Relation and the resolved position and Entity_Footprint of its reference entity.

### Requirement 4: Activity Category Boundaries

**User Story:** As a developer, I want each Activity constrained to exactly one of the four defined categories with category-specific fields, so that the Compiler and future runtime handlers share an unambiguous contract.

#### Acceptance Criteria

1. THE Shared_Package SHALL declare a `see-and-speak` Activity with exactly one target entity slug, one target word, Accepted_Answers, an optional structured Hint, and a Nonverbal_Alternative.
2. THE Shared_Package SHALL declare a `spatial-placement` Activity with one or more subject entity slugs, one Spatial_Relation, and one reference entity slug.
3. THE Shared_Package SHALL declare a `sound-association` Activity with exactly one Sound_Mode (`touch-to-hear` or `hear-and-find`), one entity slug, and a reference to one Sound_Requirement.
4. THE Shared_Package SHALL declare a `word-building` Activity with one vocabulary word, its associated entity slug, the derived Letter_Sequence, and the derived slot count, and SHALL NOT declare any letter geometry or letter position field.
5. IF a Scene_Plan_Intent includes an Activity whose fields do not match its declared Activity_Category exactly, THEN THE Compiler SHALL reject the Scene_Plan_Intent with a `SCHEMA_INVALID` Plan_Error.
6. THE Compiler SHALL NOT require any sentence to include an Activity and SHALL NOT require any sentence to include an Activity from every Activity_Category.

### Requirement 5: See & Speak Validation

**User Story:** As a developer, I want the See & Speak contract validated strictly, so that a child's spoken answer can only ever match the intended entity and no free text reaches the child.

#### Acceptance Criteria

1. IF a `see-and-speak` Activity's Accepted_Answers contain fewer than 1 or more than 8 entries, or contain an entry that is not 1 to 3 words of letters, apostrophes, hyphens, and spaces, no longer than 32 characters, normalized lowercase, and unique within the list, THEN THE Compiler SHALL reject the Scene_Plan_Intent with a `SCHEMA_INVALID` Plan_Error.
2. IF a `see-and-speak` Activity's Accepted_Answers do not include its target word, or its target word is not a vocabulary word linked to its target entity in the `StorybookAnalysis`, THEN THE Compiler SHALL reject the Scene_Plan_Intent with a `SCHEMA_INVALID` Plan_Error.
3. IF an Accepted_Answers entry equals the label, slug, or linked vocabulary word of a story entity other than the target entity, THEN THE Compiler SHALL reject the Scene_Plan_Intent with a `SCHEMA_INVALID` Plan_Error.
4. IF a Hint is not `{type:'phonetic'}` or `{type:'semantic', category, soundId?}` with `category` in Entity_Category, or a `soundId` does not reference a declared sound requirement linked to the same target entity, THEN THE Compiler SHALL reject the Scene_Plan_Intent with a `SCHEMA_INVALID` Plan_Error (a `soundId` naming no declared sound SHALL produce a `DANGLING_REFERENCE` Plan_Error).
5. IF a Nonverbal_Alternative does not have mode `word-cards` with 1 to 3 `distractorWords` drawn from the `StorybookAnalysis` vocabulary, each distinct from the target word, from every accepted answer, and from each other, THEN THE Compiler SHALL reject the Scene_Plan_Intent with a `SCHEMA_INVALID` Plan_Error.
6. IF a `see-and-speak` Activity's target entity is not visible in that sentence's Scene_Configuration, THEN THE Compiler SHALL reject the Scene_Plan_Intent with an `ACTIVITY_GROUNDING_INVALID` Plan_Error.
7. IF a `see-and-speak` Activity contains any field outside the declared contract (including any free-text prompt or hint field), THEN THE Compiler SHALL reject the Scene_Plan_Intent with a `SCHEMA_INVALID` Plan_Error.

### Requirement 6: See & Speak Compilation and Answer Matching

**User Story:** As a developer, I want deterministic See & Speak prompts and a pure answer matcher, so that the future runtime can evaluate word identification without model calls.

#### Acceptance Criteria

1. THE Compiler SHALL generate the independent-recall prompt from the fixed template "What is this?" for non-character target entities and "Who is this?" for target entities of kind `character`.
2. IF any accepted answer occurs as a whole-word sequence in the independent-recall prompt, THEN THE Compiler SHALL reject the Scene_Plan_Intent with a `SCHEMA_INVALID` Plan_Error.
3. WHERE a Hint is present, THE Compiler SHALL generate the hint prompt from a fixed template: "It starts with the letter {FIRST_LETTER}." for `phonetic`, "It's a kind of {category}." for `semantic`, with " Listen to the sound it makes." appended when `soundId` is present.
4. THE Compiler SHALL generate the guided-repetition prompt "This is a {word}. Can you say {word}?" ("an" before a vowel letter), or "This is {label}. Can you say {label}?" for target entities of kind `character`.
5. THE Compiler SHALL generate the nonverbal prompt "Can you tap the word that matches?" and a card word list containing the target word and the distractor words in a deterministic shuffled order derived from a seed computed from the activity id.
6. THE Compiler SHALL derive no grab or poke requirement from a `see-and-speak` Activity, so that its target entity has interaction type `'none'` unless another Activity in the same sentence requires `'grab'` or `'poke'`.
7. THE Answer_Matcher SHALL normalize the transcript and each accepted answer by lowercasing, replacing punctuation other than apostrophes and hyphens with spaces, collapsing whitespace, and dropping leading articles `a`, `an`, `the`, and SHALL return true if and only if some normalized accepted answer occurs as a whole-word sequence in the normalized transcript, with no phonetic scoring.
8. THE Answer_Matcher SHALL be a pure, deterministic function in `packages/xr-behaviors` with no runtime dependency.

### Requirement 7: Activity Grounding Validation

**User Story:** As a developer, I want every Activity's words, entities, and relationships traceable to the story, so that no activity is invented outside what the book actually contains.

#### Acceptance Criteria

1. IF an Activity declares `grounding: 'sentence'` and references a word, entity, or relationship not present in that sentence's own vocabulary, entities, or actions, THEN THE Compiler SHALL reject the Scene_Plan_Intent with an `ACTIVITY_GROUNDING_INVALID` Plan_Error.
2. IF an Activity declares `grounding: 'related'` and does not explicitly reference a word or entity that exists elsewhere in the same `StorybookAnalysis`, THEN THE Compiler SHALL reject the Scene_Plan_Intent with an `ACTIVITY_GROUNDING_INVALID` Plan_Error.
3. IF an Activity references an entity slug that is not present in the `StorybookAnalysis`, THEN THE Compiler SHALL reject the Scene_Plan_Intent with a `DANGLING_REFERENCE` Plan_Error.
4. THE Compiler SHALL treat the `StorybookAnalysis` as the sole source of entities, vocabulary, and actions and SHALL reject any Activity or Asset_Requirement introducing an entity not present in it.

### Requirement 8: Interaction Type Derivation and Conflict Rejection

**User Story:** As a developer, I want each entity's per-sentence interaction type derived consistently from its Activities, so that the compiled Scene_Graph matches what the child is asked to do.

#### Acceptance Criteria

1. WHEN an entity is a subject of a `spatial-placement` Activity in a sentence, THE Compiler SHALL derive `interactionType: 'grab'` for that entity in that sentence.
2. WHEN an entity is the target of a `touch-to-hear` or `hear-and-find` Activity in a sentence, and is not derived as `'grab'` by another Activity in the same sentence, THE Compiler SHALL derive `interactionType: 'poke'` for that entity in that sentence.
3. WHEN an entity in a sentence is not the subject or target of any Activity requiring `'grab'` or `'poke'`, THE Compiler SHALL derive `interactionType: 'none'` for that entity in that sentence.
4. IF the same entity in the same sentence is required by one Activity to be `'grab'` and by another Activity to be `'poke'`, THEN THE Compiler SHALL reject the Scene_Plan_Intent with an `INTERACTION_CONFLICT` Plan_Error identifying the sentence id, entity slug, and the conflicting Activities, and SHALL NOT substitute either interaction type.

### Requirement 9: Sound and Asset Requirements, Generation Prompts, and Child-Facing Strings

**User Story:** As a developer, I want requirements deduped, generation prompts strictly validated, and every child-facing string templated, so that nothing regenerates needlessly and nothing unvetted reaches a child.

#### Acceptance Criteria

1. WHEN two or more entities or sentences require the same `assetId`, THE Compiler SHALL emit exactly one Asset_Requirement for that `assetId` listing every referencing entity slug and sentence id.
2. WHEN two or more entities or sentences require the same `soundId`, THE Compiler SHALL emit exactly one Sound_Requirement for that `soundId` listing every referencing sentence id.
3. THE Compiler SHALL bound every Sound_Requirement's `durationSeconds` to the closed interval `[0.5, 10]` and SHALL reject a Scene_Plan_Intent proposing a value outside that interval with a `SCHEMA_INVALID` Plan_Error.
4. IF an Agent-written Generation_Prompt is not plain text of 3 to 200 characters (sound) or 3 to 400 characters (asset), or contains a URL, an angle bracket, a control character, or an instruction addressed to the user or model, THEN THE Compiler SHALL reject the Scene_Plan_Intent with a `SCHEMA_INVALID` Plan_Error.
5. THE Compiler SHALL generate every Child_Facing_String other than sentence text from fixed templates defined in the Compiler, and SHALL NOT copy any Child_Facing_String from the Agent's output.
6. THE Compiler SHALL set every compiled sentence's `text` field to the exact `text` of the corresponding `StorybookAnalysis` sentence, and SHALL NOT accept sentence text from the Scene_Plan_Intent.

### Requirement 10: Word Building Normalization

**User Story:** As a developer, I want each word-building word normalized once by the Compiler, so that the future runtime spelling interaction receives a consistent, unambiguous letter sequence.

#### Acceptance Criteria

1. WHEN the Compiler compiles a `word-building` Activity, THE Compiler SHALL normalize the chosen vocabulary word to its uppercase A-Z-only Letter_Sequence, preserving every repeated letter and its count.
2. IF a `word-building` Activity's normalized Letter_Sequence has a length outside the closed interval `[2, 10]`, THEN THE Compiler SHALL reject the Scene_Plan_Intent with a `SCHEMA_INVALID` Plan_Error.
3. IF a word normalizes to any character outside `A`-`Z`, THEN THE Compiler SHALL reject the Scene_Plan_Intent with a `SCHEMA_INVALID` Plan_Error.
4. THE Compiler SHALL set the Activity's slot count equal to the Letter_Sequence's length and SHALL NOT compute or emit any letter position, letter geometry, or shuffle order.

### Requirement 11: Agent Invocation and Service Orchestration

**User Story:** As a developer, I want a `planScene` function that mirrors `analyzeStory`'s invocation, parsing, and error-handling behavior, so that the Planner is consistent with the existing analysis pipeline and never consumes credits during automated tests.

#### Acceptance Criteria

1. THE Cli_Invoker SHALL accept the Agent name as a parameter with default value `storybook-analyst`, SHALL continue to export `AGENT_ARGS` unchanged, and WHEN `planScene` invokes the Agent, THE Cli_Invoker SHALL be called with the Agent name `scene-architect` and no other change to its argument-building behavior.
2. WHEN `planScene` is called with a validated `StorybookAnalysis`, THE Planner SHALL build a prompt embedding the `StorybookAnalysis` as an escaped `<story_analysis>` JSON block, invoke the Agent, parse the resulting stream, and require stream status `success` before proceeding.
3. IF the Agent's stream reports `finalTextTruncated: true`, THEN THE Planner SHALL return `{ ok: false, error, metrics }` with a `TEXT_TRUNCATED` Plan_Error and SHALL NOT attempt to compile a partial Scene_Plan_Intent.
4. IF the Process_Runner, Stream_Parser, or final-text parsing step fails for any reason defined in `storybook-intelligence`, THEN THE Planner SHALL return `{ ok: false, error, metrics }` using the corresponding existing `AnalysisErrorCode` and SHALL NOT throw.
5. WHEN `planScene` is called with an injected Process_Runner and `AbortSignal`, THE Planner SHALL honor the same timeout, retry-on-timeout, and abort behavior as `analyzeStory`.
6. THE Planner SHALL return `{ ok: true, plan, metrics }` only when the Scene_Plan_Intent has passed Compiler validation and compilation with no rejection.

## Non-Functional Requirements

### Requirement 12: Credit-Free Automated Testing

**User Story:** As a developer, I want the default automated test suite to run with zero inference credit cost, so that continuous testing is free and repeatable.

#### Acceptance Criteria

1. THE default automated test suite SHALL use a fake Process_Runner and recorded or hand-written fixtures for every `planScene` test and SHALL NOT invoke the real `kiro-cli` executable.
2. WHERE a live smoke test for `scene-architect` is implemented, THE test SHALL be gated behind an explicit environment-variable opt-in and SHALL NOT run as part of the default `vitest --run` invocation.
