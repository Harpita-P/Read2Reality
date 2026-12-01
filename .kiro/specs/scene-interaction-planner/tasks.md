# Implementation Plan: scene-interaction-planner

## Overview

Build the deterministic Scene & Interaction Planner: shared scene-plan contracts, a configurable virtual stage, a pure `matchesSpokenAnswer` helper in `packages/xr-behaviors`, a hand-written intent validator, a deterministic Compiler (placement resolution, interaction-type derivation, Target_Regions, See & Speak prompts, child-facing templates, requirement dedup, `toSceneGraph`), the `scene-architect` agent configuration, a generalized CLI invoker, a scene-planning prompt builder, and an orchestrating `planScene` service. The four activity categories are See & Speak, Spatial Placement & Grouping, Listen & Identify, and 3D Word Building. Property-based tests are required (not optional) for every correctness property in the design. All automated tests use a fake process runner and hand-written fixtures; no task invokes the real `kiro-cli`. Speech recognition, microphone integration, word-card rendering, outcome recording, character animation/rigging, IWSDK runtime handlers, ElevenLabs/Meshy integration, and the companion app are out of scope.

## Tasks

- [x] 1. Create shared scene-plan contracts
  - In `packages/shared/src/scene-plan.ts` define `SCENE_PLAN_SCHEMA_VERSION`, `SCENE_PLAN_AGENT_OUTPUT_SCHEMA_VERSION`, `SCENE_PLAN_LIMITS`, `StageAnchorName`, `StageConfig`, `SpatialRelation`, `Affordance`, `EntityAffordances`, `Placement`, `Grounding`, `EntityCategory`, `SeeAndSpeakHint`, `NonverbalAlternative`, `SeeAndSpeakActivity`, `SpatialPlacementActivity`, `SoundAssociationActivity`, `WordBuildingActivity`, `ActivityIntent`, `ActivityCategory`, `SentencePlanIntent`, `AssetRequestIntent`, `SoundRequestIntent`, `ScenePlanIntent`, `RecallLevel`, `SeeAndSpeakOutcome`, `LetterSequence`, `CompiledSeeAndSpeak`, `CompiledActivity`, `TargetRegion`, `CompiledEntity`, `SceneConfiguration`, `AssetRequirement`, `SoundRequirement`, `ScenePlan`, `AssetManifest`, `PlanValidationIssueCode`, `PlanErrorCode`, `PlanError`, `PlanMetrics` exactly as specified in the design
  - Re-export everything from `packages/shared/src/index.ts`
  - Confirm `packages/shared/package.json` declares no new runtime dependency
  - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.8_

- [x] 2. Widen `SceneEntity` and add the `xr-runtime` interaction guard
  - [x] 2.1 In `packages/shared/src/index.ts`, widen `SceneEntity.interactionType` to `'poke' | 'grab' | 'none'` and add optional `fitHeight?: number`
    - _Requirements: 1.7_
  - [x] 2.2 In `apps/xr-runtime/src/testScene/buildTestScene.ts`, add a guard so `spec.interactionType === 'none'` adds no `PokeInteractable`/`OneHandGrabbable` component, while `'poke'`/`'grab'` behavior is unchanged
    - _Requirements: 1.7_
  - [x] 2.3 Write unit tests confirming existing `buildTestScene` fixtures (`poke`/`grab`) still add their respective component, and a `'none'` fixture entity adds neither
    - _Requirements: 1.7_

- [x] 3. Checkpoint - Ensure contract and runtime-guard tests pass
  - Run `vitest --run` scoped to `packages/shared` and `apps/xr-runtime`; ensure all pass. Ask the user if questions arise.

- [x] 4. Implement the Stage_Config and placement resolution
  - [x] 4.1 Implement `DEFAULT_STAGE_CONFIG` in `packages/generation-engine/src/planning/stageConfig.ts` per the design's Data Models anchor table
    - _Requirements: 2.1_
  - [x] 4.2 Implement `resolveAnchor`, `deriveFootprint`, `footprintsOverlap`, `withinReachBox`, and `resolveRelative` in `packages/generation-engine/src/planning/placement.ts`, including the per-relation Target_Region derivation from the design
    - _Requirements: 2.2, 2.3, 2.4, 2.5, 3.6, 3.7_
  - [x] 4.3 Write property test for Property 1 - Anchor resolution is deterministic and configuration-only
    - **Property 1: Anchor resolution is deterministic and configuration-only**
    - Tag: `// Feature: scene-interaction-planner, Property 1: Anchor resolution is deterministic and configuration-only`
    - 100+ iterations
    - **Validates: Requirements 2.2**
  - [x] 4.4 Write property test for Property 2 - Reach-box and footprint-overlap rejection is exact
    - **Property 2: Reach-box and footprint-overlap rejection is exact**
    - Tag: `// Feature: scene-interaction-planner, Property 2: Reach-box and footprint-overlap rejection is exact`
    - 100+ iterations
    - **Validates: Requirements 2.3, 2.4, 2.5**
  - [x] 4.5 Write property test for Property 5 - Every spatial-placement activity compiles a Target_Region derived from its relation and reference
    - **Property 5: Every spatial-placement activity compiles a Target_Region derived from its relation and reference**
    - Tag: `// Feature: scene-interaction-planner, Property 5: Every spatial-placement activity compiles a Target_Region derived from its relation and reference`
    - 100+ iterations
    - **Validates: Requirements 3.7**
  - [x] 4.6 Write unit test for the "unaffordanced relations accepted" example (`near`/`beside`/`above`/`in-front-of`/`behind` resolve without any declared Affordance)
    - _Requirements: 3.6_

- [x] 5. Implement `matchesSpokenAnswer` in `packages/xr-behaviors`
  - [x] 5.1 Implement `normalizeSpoken` and `matchesSpokenAnswer` in `packages/xr-behaviors/src/matchesSpokenAnswer.ts` (pure, no dependencies; create the package scaffold and export from its index if absent): lowercase, replace punctuation other than apostrophe/hyphen with spaces, collapse whitespace, drop leading articles `a`/`an`/`the`, whole-word token-sequence matching, no phonetic scoring
    - _Requirements: 6.7, 6.8_
  - [x] 5.2 Write unit tests for examples: `"It's a kitten!"` vs `["kitten","cat"]`, leading article, multi-word answer, substring non-match (`"concatenate"` vs `["cat"]`), empty transcript, empty answers
    - _Requirements: 6.7_
  - [x] 5.3 Write property test for Property 24 - Any accepted answer embedded in surrounding words matches
    - **Property 24: Any accepted answer embedded in surrounding words matches**
    - Tag: `// Feature: scene-interaction-planner, Property 24: Any accepted answer embedded in surrounding words matches`
    - 100+ iterations
    - **Validates: Requirements 6.7, 6.8**
  - [x] 5.4 Write property test for Property 25 - A transcript containing no accepted answer as a whole word never matches
    - **Property 25: A transcript containing no accepted answer as a whole word never matches**
    - Tag: `// Feature: scene-interaction-planner, Property 25: A transcript containing no accepted answer as a whole word never matches`
    - 100+ iterations
    - **Validates: Requirements 6.7**
  - [x] 5.5 Write property test for Property 26 - Articles and punctuation never change the matcher result
    - **Property 26: Articles and punctuation never change the matcher result**
    - Tag: `// Feature: scene-interaction-planner, Property 26: Articles and punctuation never change the matcher result`
    - 100+ iterations
    - **Validates: Requirements 6.7**

- [x] 6. Implement the intent validator
  - [x] 6.1 Implement `validateScenePlanIntent` and `validateGenerationPrompt` in `packages/generation-engine/src/planning/validator.ts`: schema/shape checks, `ActivityIntent` category-field matching, referential integrity (slugs, `soundId`), grounding, relation/affordance/clearance/elevation/give-to-kind checks, See & Speak checks (accepted answers, target word linkage, entity-collision, hint structure, nonverbal distractors, target visibility, unknown fields), independent-recall leak check via `matchesSpokenAnswer`, sound duration bound, word length/character checks, and strict plain-text generation-prompt checks for assets (3-400) and sounds (3-200)
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5, 4.5, 5.1, 5.2, 5.3, 5.4, 5.5, 5.6, 5.7, 6.2, 7.1, 7.2, 7.3, 9.3, 9.4, 10.2, 10.3_
  - [x] 6.2 Write property test for Property 3 - Affordance-gated relations are rejected exactly when the affordance is missing
    - **Property 3: Affordance-gated relations are rejected exactly when the affordance is missing**
    - Tag: `// Feature: scene-interaction-planner, Property 3: Affordance-gated relations are rejected exactly when the affordance is missing`
    - 100+ iterations
    - **Validates: Requirements 3.1, 3.2, 3.5**
  - [x] 6.3 Write property test for Property 4 - Clearance and elevation boundaries for `under` and `below` are enforced at the configured threshold
    - **Property 4: Clearance and elevation boundaries for `under` and `below` are enforced at the configured threshold**
    - Tag: `// Feature: scene-interaction-planner, Property 4: Clearance and elevation boundaries for under and below are enforced at the configured threshold`
    - 100+ iterations
    - **Validates: Requirements 3.3, 3.4**
  - [x] 6.4 Write property test for Property 6 - Activity fields matching a different category than declared are always rejected
    - **Property 6: Activity fields matching a different category than declared are always rejected**
    - Tag: `// Feature: scene-interaction-planner, Property 6: Activity fields matching a different category than declared are always rejected`
    - 100+ iterations
    - **Validates: Requirements 4.5, 5.7**
  - [x] 6.5 Write property test for Property 7 - Grounding violations are detected for both grounding kinds
    - **Property 7: Grounding violations are detected for both grounding kinds**
    - Tag: `// Feature: scene-interaction-planner, Property 7: Grounding violations are detected for both grounding kinds`
    - 100+ iterations
    - **Validates: Requirements 5.6, 7.1, 7.2**
  - [x] 6.6 Write property test for Property 8 - Dangling entity references are always detected
    - **Property 8: Dangling entity references are always detected**
    - Tag: `// Feature: scene-interaction-planner, Property 8: Dangling entity references are always detected`
    - 100+ iterations
    - **Validates: Requirements 5.4, 7.3, 7.4**
  - [x] 6.7 Write property test for Property 9 - See & Speak accepted answers are validated exactly
    - **Property 9: See & Speak accepted answers are validated exactly**
    - Tag: `// Feature: scene-interaction-planner, Property 9: See & Speak accepted answers are validated exactly`
    - 100+ iterations
    - **Validates: Requirements 5.1, 5.2, 5.3**
  - [x] 6.8 Write property test for Property 10 - See & Speak hint and nonverbal alternative are validated exactly
    - **Property 10: See & Speak hint and nonverbal alternative are validated exactly**
    - Tag: `// Feature: scene-interaction-planner, Property 10: See & Speak hint and nonverbal alternative are validated exactly`
    - 100+ iterations
    - **Validates: Requirements 5.4, 5.5, 5.7**
  - [x] 6.9 Write property test for Property 14 - Sound duration outside the configured bound is always rejected, inside is always accepted
    - **Property 14: Sound duration outside the configured bound is always rejected, inside is always accepted**
    - Tag: `// Feature: scene-interaction-planner, Property 14: Sound duration outside the configured bound is always rejected, inside is always accepted`
    - 100+ iterations
    - **Validates: Requirements 9.3**
  - [x] 6.10 Write property test for Property 15 - Generation prompts are bounded plain text
    - **Property 15: Generation prompts are bounded plain text**
    - Tag: `// Feature: scene-interaction-planner, Property 15: Generation prompts are bounded plain text`
    - 100+ iterations
    - **Validates: Requirements 9.4**
  - [x] 6.11 Write unit test for the "no forced activity/category" example (empty `activities` array, and activities from only one category, both validate)
    - _Requirements: 4.6_

- [x] 7. Checkpoint - Ensure placement, matcher, and validator tests pass
  - Run `vitest --run` scoped to `packages/generation-engine/src/planning` and `packages/xr-behaviors`; ensure all pass. Ask the user if questions arise.

- [x] 8. Implement interaction-type derivation and word-building normalization
  - [x] 8.1 Implement `deriveInteractionTypes` in `packages/generation-engine/src/planning/interaction.ts` per the design (spatial subjects `grab`; `touch-to-hear`/`hear-and-find` targets `poke`; `see-and-speak` and `word-building` add no requirement; conflict detection)
    - _Requirements: 6.6, 8.1, 8.2, 8.3, 8.4_
  - [x] 8.2 Write property test for Property 11 - Interaction type derivation follows the grab/poke/none precedence with no false conflict
    - **Property 11: Interaction type derivation follows the grab/poke/none precedence with no false conflict**
    - Tag: `// Feature: scene-interaction-planner, Property 11: Interaction type derivation follows the grab/poke/none precedence with no false conflict`
    - 100+ iterations
    - **Validates: Requirements 6.6, 8.1, 8.2, 8.3**
  - [x] 8.3 Write property test for Property 12 - Conflicting interaction requirements are always rejected, never resolved by substitution
    - **Property 12: Conflicting interaction requirements are always rejected, never resolved by substitution**
    - Tag: `// Feature: scene-interaction-planner, Property 12: Conflicting interaction requirements are always rejected, never resolved by substitution`
    - 100+ iterations
    - **Validates: Requirements 8.4**
  - [x] 8.4 Implement `normalizeWord` and `toLetterSequence` in `packages/generation-engine/src/planning/wordBuilding.ts`
    - _Requirements: 10.1, 10.2, 10.3, 10.4_
  - [x] 8.5 Write property test for Property 20 - Word normalization preserves the A-Z letter multiset including repeats
    - **Property 20: Word normalization preserves the A-Z letter multiset including repeats**
    - Tag: `// Feature: scene-interaction-planner, Property 20: Word normalization preserves the A-Z letter multiset including repeats`
    - 100+ iterations
    - **Validates: Requirements 10.1**
  - [x] 8.6 Write property test for Property 21 - Letter-sequence length outside the configured bound is always rejected
    - **Property 21: Letter-sequence length outside the configured bound is always rejected**
    - Tag: `// Feature: scene-interaction-planner, Property 21: Letter-sequence length outside the configured bound is always rejected`
    - 100+ iterations
    - **Validates: Requirements 10.2**
  - [x] 8.7 Write property test for Property 22 - Any character outside A-Z causes rejection
    - **Property 22: Any character outside A-Z causes rejection**
    - Tag: `// Feature: scene-interaction-planner, Property 22: Any character outside A-Z causes rejection`
    - 100+ iterations
    - **Validates: Requirements 10.3**

- [x] 9. Implement prompt templates and the Compiler
  - [x] 9.1 Implement the child-facing template functions and `cardWordOrder` (FNV-1a seed from activity id, mulberry32, Fisher-Yates) in `packages/generation-engine/src/planning/prompts.ts`: `independentRecallPrompt`, `hintPrompt`, `guidedRepetitionPrompt`, `nonverbalPrompt`, `placementPrompt`, `touchToHearPrompt`, `hearAndFindPrompt`, `wordBuildingPrompt`; implement no template for sound or asset generation prompts
    - _Requirements: 6.1, 6.3, 6.4, 6.5, 9.5_
  - [x] 9.2 Implement `compileScenePlan` and `toSceneGraph` in `packages/generation-engine/src/planning/compiler.ts`: per-sentence placement resolution, `CompiledEntity`/`CompiledActivity` assembly (including `CompiledSeeAndSpeak`), interaction-conflict rejection, sentence-text copy from the analysis, pass-through of validated generation prompts, asset/sound requirement dedup, and `SceneGraph` projection via the `AssetManifest`
    - _Requirements: 2.3, 2.4, 2.5, 3.7, 6.1, 6.3, 6.4, 6.5, 6.6, 8.1, 8.2, 8.3, 8.4, 9.1, 9.2, 9.5, 9.6, 10.4_
  - [x] 9.3 Write property test for Property 13 - Asset and sound requirements are deduped by id with a complete reference union
    - **Property 13: Asset and sound requirements are deduped by id with a complete reference union**
    - Tag: `// Feature: scene-interaction-planner, Property 13: Asset and sound requirements are deduped by id with a complete reference union`
    - 100+ iterations
    - **Validates: Requirements 9.1, 9.2**
  - [x] 9.4 Write property test for Property 16 - Every child-facing string comes from a fixed template, never from agent-supplied free text
    - **Property 16: Every child-facing string comes from a fixed template, never from agent-supplied free text**
    - Tag: `// Feature: scene-interaction-planner, Property 16: Every child-facing string comes from a fixed template, never from agent-supplied free text`
    - 100+ iterations
    - **Validates: Requirements 6.3, 6.4, 6.5, 9.5**
  - [x] 9.5 Write property test for Property 17 - Independent-recall prompt never reveals the target or accepted answers
    - **Property 17: Independent-recall prompt never reveals the target or accepted answers**
    - Tag: `// Feature: scene-interaction-planner, Property 17: Independent-recall prompt never reveals the target or accepted answers`
    - 100+ iterations
    - **Validates: Requirements 6.1, 6.2**
  - [x] 9.6 Write property test for Property 18 - Word-card order is a deterministic permutation seeded by activity id
    - **Property 18: Word-card order is a deterministic permutation seeded by activity id**
    - Tag: `// Feature: scene-interaction-planner, Property 18: Word-card order is a deterministic permutation seeded by activity id`
    - 100+ iterations
    - **Validates: Requirements 6.5**
  - [x] 9.7 Write property test for Property 19 - Compiled sentence text always equals the source analysis text
    - **Property 19: Compiled sentence text always equals the source analysis text**
    - Tag: `// Feature: scene-interaction-planner, Property 19: Compiled sentence text always equals the source analysis text`
    - 100+ iterations
    - **Validates: Requirements 9.6**
  - [x] 9.8 Write property test for Property 23 - Compiled slot count always equals the normalized letter sequence length
    - **Property 23: Compiled slot count always equals the normalized letter sequence length**
    - Tag: `// Feature: scene-interaction-planner, Property 23: Compiled slot count always equals the normalized letter sequence length`
    - 100+ iterations
    - **Validates: Requirements 10.4**
  - [x] 9.9 Write unit tests for compiled See & Speak prompts (independent, hint variants with and without `soundId`, guided repetition with "a"/"an", character "Who is this?" and named-character guided prompt, nonverbal prompt)
    - _Requirements: 6.1, 6.3, 6.4, 6.5_
  - [x] 9.10 Write unit tests for `toSceneGraph` output shape against a fixture `ScenePlan` and `AssetManifest`
    - _Requirements: 1.7_

- [x] 10. Checkpoint - Ensure interaction, word-building, and Compiler tests pass
  - Run `vitest --run` scoped to `packages/generation-engine/src/planning`; ensure all pass. Ask the user if questions arise.

- [x] 11. Build fixtures for the orange-kitten/ball/apple/Lily story
  - [x] 11.1 In `packages/generation-engine/test/fixtures/scene-interaction-planner/`, build a hand-written `StorybookAnalysis` fixture (via `segmentStory` + a hand-written `AgentOutput` passing `validateAgentOutput`) for a short story containing an orange kitten, a ball, an apple, and a character (Lily). The story text MUST contain every word the fixtures use: `kitten`, `cat`, `ball`, `apple`, and a meow sound word; vocabulary links `kitten` and `cat` to the kitten entity
    - _Requirements: 7.4_
  - [x] 11.2 In the same folder, build a `ScenePlanIntent` fixture covering all four categories: See & Speak for the orange kitten (word `kitten`, `acceptedAnswers: ["kitten","cat","kitty"]`, semantic hint `animal` with the meow `soundId`, word-cards nonverbal alternative with distractors `ball` and `apple` from the story vocabulary); place the ball `near` the kitten (grab); Listen & Identify for the meow (`touch-to-hear` and `hear-and-find` on the kitten, with an Agent-written sound Generation_Prompt); word building `CAT` (kitten) and `APPLE` (repeated letter); asset requests with Agent-written asset Generation_Prompts
    - _Requirements: 4.1, 4.2, 4.3, 4.4, 5.1, 5.4, 5.5, 9.4_
  - [x] 11.3 In the same folder, build an `AssetManifest` fixture mapping the kitten's `assetId` to the existing `apps/xr-runtime/public/assets/generated/orange-kitten.glb`
    - _Requirements: 1.7_
  - [x] 11.4 In the same folder, build a mocked JSON Lines stream fixture using the captured envelope shape from `storybook-intelligence` (`runStarted`, `sessionUpdate`, `metadata`, `runFinished` with `status`/`finalText`/`finalTextTruncated`) wrapping the Task 11.2 intent as `finalText`
    - _Requirements: 11.2, 11.3, 11.4_

- [x] 12. Create the `scene-architect` agent configuration
  - [x] 12.1 Create `.kiro/agents/scene-architect.json` with `tools: []`, `includeMcpJson: false`, `includePowers: false`, the same six `deny` permission rules as `storybook-analyst.json`, and a `prompt` describing the `<story_analysis>` input, the `scene-plan.agent.v1` output schema, the See & Speak rules (structured hints and nonverbal alternative, accepted answers, no child-facing text), and the Agent's responsibility to write concise plain-text asset and sound generation prompts within the length bounds
    - _Requirements: 11.2_
  - [x] 12.2 Write a prompt-contract unit test that reads and `JSON.parse`s `.kiro/agents/scene-architect.json`, asserting `tools` is `[]`, `includeMcpJson`/`includePowers` are `false`, all six capabilities have a `deny` rule, and the prompt contains `scene-plan.agent.v1`, `<story_analysis>`, and `see-and-speak`, without invoking the model
    - _Requirements: 11.2_

- [x] 13. Generalize the CLI invoker with backward compatibility
  - [x] 13.1 In `packages/generation-engine/src/analysis/cli/invoker.ts`, add an `agentName: string = 'storybook-analyst'` parameter to `invokeAgent`, build `args` from the literal flag sequence with `agentName` substituted, and keep `AGENT_ARGS` exported and unchanged
    - _Requirements: 11.1_
  - [x] 13.2 Write property test for Property 28 - Invoker argument-array integrity is preserved under agent-name generalization
    - **Property 28: Invoker argument-array integrity is preserved under agent-name generalization**
    - Tag: `// Feature: scene-interaction-planner, Property 28: Invoker argument-array integrity is preserved under agent-name generalization`
    - 100+ iterations
    - **Validates: Requirements 11.1**
  - [x] 13.3 Write a unit test confirming `analyzeStory`'s existing call site is unaffected (default `agentName` produces identical behavior)
    - _Requirements: 11.1_

- [x] 14. Implement the scene-planning prompt builder
  - [x] 14.1 Implement `buildScenePlanPrompt` in `packages/generation-engine/src/planning/prompt.ts`, mirroring `analysis/prompt.ts`'s `<`/`>`/`&` escaping around a `<story_analysis>` block
    - _Requirements: 11.2_
  - [x] 14.2 Write a unit test confirming the built prompt contains the `<story_analysis>` tag and escapes `<`, `>`, and `&`
    - _Requirements: 11.2_

- [ ] 15. Implement the `planScene` service
  - [x] 15.1 Implement `planScene` in `packages/generation-engine/src/planning/service.ts`: build the prompt, invoke `scene-architect` via the generalized `invokeAgent`, parse the stream and final text reusing `parseStream`/`parseFinalText`, require `status === 'success'`, reject `finalTextTruncated`, call `validateScenePlanIntent`, call `compileScenePlan` on success, map every failure to a `PlanError`, and never throw for a specified failure
    - _Requirements: 11.2, 11.3, 11.4, 11.5, 11.6_
  - [x] 15.2 Export `planScene`, `compileScenePlan`, `toSceneGraph`, `validateScenePlanIntent`, `validateGenerationPrompt`, `DEFAULT_STAGE_CONFIG`, and the prompt/placement/interaction/word-building helpers from `packages/generation-engine/src/planning/index.ts`
    - _Requirements: 11.6_
  - [x]* 15.3 Write mocked-stream integration tests for `planScene`'s full success path (using the Task 11.4 fixture stream) and its `TEXT_TRUNCATED`/`RUN_NOT_SUCCESSFUL`/`NO_RUN_FINISHED` failure paths
    - _Requirements: 11.2, 11.3_
  - [ ] 15.4 Write property test for Property 27 - Failure modes always map to a structured, non-thrown `PlanError`
    - **Property 27: Failure modes always map to a structured, non-thrown PlanError**
    - Tag: `// Feature: scene-interaction-planner, Property 27: Failure modes always map to a structured, non-thrown PlanError`
    - 100+ iterations
    - **Validates: Requirements 11.2, 11.3, 11.4, 11.6**
  - [ ] 15.5 Write a unit test confirming `planScene` honors an injected `AbortSignal` and `retryOnTimeout` identically to `analyzeStory`
    - _Requirements: 11.5_

- [x] 16. Checkpoint - Ensure agent config, invoker, prompt builder, and service tests pass
  - Run `vitest --run` scoped to `packages/generation-engine`; ensure all pass. Ask the user if questions arise.

- [x] 17. Update documentation and the Kiro usage log
  - [x] 17.1 Update `README.md` and the steering documents `product.md`, `tech.md`, `structure.md` to describe the four final activity categories (See & Speak, Spatial Placement & Grouping, Listen & Identify, 3D Word Building), the Scene & Interaction Planner architecture, the `scene-architect` agent, and the `matchesSpokenAnswer` helper in `packages/xr-behaviors`; state in `tech.md` that speech recognition on Quest Browser remains the documented fallback concern (cloud speech-to-text) and is out of this milestone; keep the exclusion of animation/rigging/timelines; do not remove or contradict documentation of existing working infrastructure
    - _Requirements: 4.1, 4.2, 4.3, 4.4, 6.7_
  - [x] 17.2 Append an entry to `docs/hackathon/kiro-usage-log.md` describing how Kiro IDE spec-driven development and CLI V3 custom agent configuration were used to build this feature
    - _Requirements: 11.2_

- [x] 18. Final checkpoint - Full verification
  - Run `vitest --run` from the workspace root; every unit, integration, and property-based test must pass with the default (non-live) configuration. Run `tsc --build` for the whole workspace. Confirm the typecheck configuration for `packages/shared`, `packages/generation-engine`, `packages/xr-behaviors`, and `apps/xr-runtime` passes. Build the `apps/xr-runtime` production bundle and confirm it succeeds. Ask the user if any issues arise.

## Notes

- Property-based test sub-tasks are NOT marked optional: per explicit user instruction they are REQUIRED. Only the mocked-stream integration test (15.3) carries the standard `*` marker below.
- Every property test must carry the exact tag comment `// Feature: scene-interaction-planner, Property N: <title>` and run a minimum of 100 fast-check iterations.
- No task invokes the real `kiro-cli`; a live smoke test for `scene-architect` is out of scope per Requirement 12.2.
- Speech recognition, microphone capture, word-card rendering, and `SeeAndSpeakOutcome` recording are future runtime work; only types, validation, compilation, and `matchesSpokenAnswer` are built here.
- `SCENE_PLAN_LIMITS` and `DEFAULT_STAGE_CONFIG` values are a starting proposal and may be tuned without a contract change.
- Tasks 2 and 5 are the only tasks that touch code outside the new `planning/` module; both are additive.

## Deferred (hackathon MVP)

Deferred on 2026-11-30 to prioritize the mixed reality experience. The functionality exists; only these extra tests are missing:
- 15.4 Property 27 property-based test (failure modes map to a structured `PlanError`). Covered for now by example tests in `test/planScene.integration.test.ts`.
- 15.5 `AbortSignal` / `retryOnTimeout` unit test for `planScene`. The service reuses `analyzeStory`'s invoker path and retry rule, but this is not separately tested.
- 11.4 is implemented as a stream built in code from the real captured envelope (`buildStream`), not as a separate `.jsonl` file.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1"] },
    { "id": 1, "tasks": ["2.1"] },
    { "id": 2, "tasks": ["2.2"] },
    { "id": 3, "tasks": ["2.3"] },
    { "id": 4, "tasks": ["3"] },
    { "id": 5, "tasks": ["4.1", "5.1"] },
    { "id": 6, "tasks": ["4.2", "5.2", "5.3", "5.4", "5.5"] },
    { "id": 7, "tasks": ["4.3", "4.4", "4.5", "4.6", "6.1"] },
    { "id": 8, "tasks": ["6.2", "6.3", "6.4", "6.5", "6.6", "6.7", "6.8", "6.9", "6.10", "6.11"] },
    { "id": 9, "tasks": ["7"] },
    { "id": 10, "tasks": ["8.1", "8.4"] },
    { "id": 11, "tasks": ["8.2", "8.3", "8.5", "8.6", "8.7"] },
    { "id": 12, "tasks": ["9.1"] },
    { "id": 13, "tasks": ["9.2"] },
    { "id": 14, "tasks": ["9.3", "9.4", "9.5", "9.6", "9.7", "9.8", "9.9", "9.10"] },
    { "id": 15, "tasks": ["10"] },
    { "id": 16, "tasks": ["11.1"] },
    { "id": 17, "tasks": ["11.2", "11.3"] },
    { "id": 18, "tasks": ["11.4", "12.1"] },
    { "id": 19, "tasks": ["12.2", "13.1"] },
    { "id": 20, "tasks": ["13.2", "13.3", "14.1"] },
    { "id": 21, "tasks": ["14.2", "15.1"] },
    { "id": 22, "tasks": ["15.2"] },
    { "id": 23, "tasks": ["15.3", "15.4", "15.5"] },
    { "id": 24, "tasks": ["16"] },
    { "id": 25, "tasks": ["17.1", "17.2"] },
    { "id": 26, "tasks": ["18"] }
  ]
}
```
