# Requirements Document

## Introduction

Word Discovery (Spec 7B) is a signature feature inside Read & Explore, not a fifth activity. When a child grabs or pokes an eligible object, a floating label offers "Explore". The Discovery_View then shows the word, the original 3D model and three short supplemental facts, each beside its own interactive 3D visual. All content is generated before the headset session by the existing Storybook Analyst and Scene Architect, flows through the existing requirement keys, ledger, cache and approvals, and is rendered with no runtime AI calls. Facts are model-generated and not externally verified; parents should review them.

## Glossary

- **Discovery**: One eligible entity with its word and exactly three Discovery_Facts.
- **Discovery_Fact**: A short supplemental sentence with a visual concept and a qualifier flag. Marked `source: 'supplemental'`, never story content.
- **Discovery_Entity**: A discovery-only visual entity, kept separate from story entities.
- **Discovery_Limit**: The configurable maximum number of Discoveries per page (default range 2 to 3), held as one constant in the planning config.
- **Discovery_Validator**: The deterministic validator that screens Discovery form and phrasing.
- **Storybook_Analyst**: The `storybook-analyst` agent and its validator in `packages/generation-engine`.
- **Scene_Architect**: The `scene-architect` agent, its validator and compiler.
- **Explore_Label**: The floating label near a grabbed or poked object showing the word and an Explore pill.
- **Discovery_View**: The runtime view with title, centre model, three fact cards, visuals and connectors.
- **Discovery_Controller**: The runtime component that enters, runs and exits the Discovery_View.
- **Director**: The runtime `SceneDirector`.
- **Generation_Pipeline**: The backend generation module in `services/backend/src/generation/` (Direct and Crew modes).
- **Enrichment_Command**: The `plan-discoveries --book --page` CLI step.
- **Discovery_Event**: A tracked event of type opened, interacted or exited.
- **Experience_Package**: The generated package loaded by the runtime.

## Requirements

### Requirement 1: Runtime entry

**User Story:** As a child, I want to tap Explore on an object I am holding, so that I can discover more about the word.

#### Acceptance Criteria

1. WHEN the child grabs or pokes an object that has a Discovery, THE Explore_Label SHALL appear near that object showing the vocabulary word and an Explore pill.
2. WHILE the Explore_Label is visible, THE Explore_Label SHALL follow the object.
3. THE Explore_Label SHALL leave existing highlighting and interactions of the object unchanged.
4. WHEN the child presses the Explore pill, THE Discovery_Controller SHALL enter the Discovery_View.

### Requirement 2: Discovery view

**User Story:** As a child, I want to freely explore a word and its facts in 3D, so that I learn about it without pressure.

#### Acceptance Criteria

1. WHEN the Discovery_View opens, THE Discovery_View SHALL show the word as a title and the original 3D model at the centre.
2. THE Discovery_View SHALL show three Discovery_Facts, each on its own rounded fact card beside its own interactive 3D visual, arranged as a curved carousel behind the stationary centre model, with swipe and arrow controls, one foreground fact object and a Back to Story button at the side.
3. WHEN the Discovery_View opens, THE Discovery_View SHALL introduce the model, cards and visuals with a scale-in, fade or sparkle entrance.
4. WHEN the child grabs or touches a visual, THE Discovery_View SHALL highlight the matching fact card.
5. THE Discovery_View SHALL provide a Back to Story button and no scoring, timers or correct/incorrect feedback.
6. THE Discovery_View SHALL scale visuals and size cards to object sizes and text lengths and keep all content within the reach box.
7. IF a Discovery visual asset is unavailable, THEN THE Discovery_View SHALL show the fact without its model, or omit that Discovery, and reading SHALL remain usable.

### Requirement 3: State preservation

**User Story:** As a parent, I want reading to resume exactly where it stopped, so that exploring never loses progress.

#### Acceptance Criteria

1. WHEN the Discovery_View opens, THE Discovery_Controller SHALL preserve the sentence, reading progress and scene, suspend the Director, pause speech judging, stop the microphone and hide the reading entities and controls.
2. WHEN the child presses Back to Story, THE Discovery_Controller SHALL restore the reading scene, controls and previous microphone state without reloading the Experience_Package.
3. WHEN the Discovery_View closes, THE Discovery_Controller SHALL dispose the Discovery entities, UI, audio and interactions.
4. WHERE an Experience_Package contains no discovery data, THE runtime SHALL run Read & Explore without Explore_Labels.

### Requirement 4: Analyst contract

**User Story:** As a developer, I want the analyst to propose short, kid-readable facts, so that Discoveries are generated dynamically for any book.

#### Acceptance Criteria

1. THE Storybook_Analyst SHALL accept an optional `discoveries` list in its output, each entry with a word, an `entityRef` to a story entity and exactly 3 distinct facts.
2. THE Storybook_Analyst SHALL give each fact a text of at most 12 words, a `visualConcept` (name and short visual description suitable for a 3D model), a `qualifier` flag and `source: 'supplemental'`.
3. THE Storybook_Analyst SHALL prefer concrete nouns (animals, natural objects, everyday objects, places) and exclude fictional characters and unsuitable words.
4. THE Discovery_Limit SHALL be a single constant in the planning config passed into the prompts and validators.
5. IF a Discovery has a missing or unknown entity, a fact count other than 3, a duplicate fact, a fact over the word limit, a fact whose token overlap with a story sentence exceeds the configured threshold, or a banned term, THEN THE Discovery_Validator SHALL reject it with an issue naming the path.
6. IF a fact makes a broad generalisation ("All X ...", "X always ...") without a hedge word (some, many, most, usually, often) and its `qualifier` flag is not set, THEN THE Discovery_Validator SHALL reject it.
7. THE documentation SHALL state that facts are model-generated and not externally verified, that parents should review them, and that the Discovery_Validator screens form and phrasing only.

### Requirement 5: Scene Architect contract

**User Story:** As a developer, I want each fact mapped to a visual, so that the runtime knows what to show.

#### Acceptance Criteria

1. THE Scene_Architect SHALL accept an optional `discoveries` list in its intent and compiled plan, each with an `entityRef`, three fact entries each referencing a visual asset, and size and layout hints.
2. THE Scene_Architect SHALL declare each visual as a reused story asset, a procedural shape, or a generated asset, with no fixed catalog.
3. THE compiler SHALL store supplemental visuals as Discovery_Entities separate from story entities and deduplicate identical visuals across Discoveries.
4. THE relevance filter, `toSceneGraph`, scene configurations and activities SHALL exclude Discovery_Entities.
5. WHERE a plan has no `discoveries`, THE compiler SHALL produce output identical to the previous version.
6. WHEN the Enrichment_Command runs, THE Scene_Architect SHALL receive the compiled plan and return only `discoveries` and Discovery_Entities.

### Requirement 6: Generation integration

**User Story:** As a developer, I want discovery assets to use the existing generation machinery, so that cost, caching and approvals stay controlled.

#### Acceptance Criteria

1. THE Generation_Pipeline SHALL derive discovery asset and sound requirements with keys `<bookId>:<kind>:<hash>`, using the same ledger, cache, deduplication, budget and approvals as story requirements.
2. WHEN a discovery requirement has an identical hash to an existing requirement, THE Generation_Pipeline SHALL reuse the cached file.
3. THE Generation_Pipeline SHALL write discovery manifest entries into the Experience_Package.
4. WHERE Crew_Mode is used, THE `requirement_queue` SHALL list discovery requirements so the existing asset-generator and sound-designer workers handle them.
5. THE Generation_Pipeline SHALL complete all discovery generation before the headset session and add no runtime AI call.

### Requirement 7: Enrichment of an existing page

**User Story:** As a parent, I want to add discoveries to an already generated page, so that I do not pay again for story assets.

#### Acceptance Criteria

1. WHEN `plan-discoveries --book --page` runs, THE Enrichment_Command SHALL run the Storybook_Analyst in discovery mode on the stored analysis and story text, then the Scene_Architect in discovery mode on the stored compiled plan.
2. THE Enrichment_Command SHALL leave story entities, prompts, heights and existing requirement keys byte-identical.
3. WHEN planning finishes, THE Enrichment_Command SHALL report new keys, reused keys, procedural visuals, estimated Meshy credits (30 per generated asset: 20 preview plus 10 refine) and the ElevenLabs sound count before any paid step.
4. THE Generation_Pipeline SHALL run paid steps only after the existing run.json approvals and budget allow them.

### Requirement 8: Tracking

**User Story:** As a parent, I want to see which discoveries the child opened, so that I can follow engagement.

#### Acceptance Criteria

1. THE shared package SHALL define a `DiscoveryEvent` type next to `ActivityResult`, covering opened, fact or object interacted, and exited, with ISO 8601 timestamps.
2. WHEN a Discovery event occurs, THE Discovery_Controller SHALL store it using the existing results-store localStorage key pattern and expose it on `window.__wonderpages.discovery`.

### Requirement 9: Live demonstration

**User Story:** As a founder, I want the farm page enriched end to end, so that I can validate the feature on the Quest 3S.

#### Acceptance Criteria

1. WHEN the Enrichment_Command runs on the farm page, THE Generation_Pipeline SHALL produce at least one complete BAT Discovery with 3 facts and 3 visuals.
2. WHEN planning finishes, THE Generation_Pipeline SHALL stop and present the cost report for user approval before generating any asset or sound.
3. THE Generation_Pipeline SHALL leave the five farm models and the rooster sound unchanged.

### Requirement 10: Read Aloud narration (addendum)
**User Story:** As a child, I want to hear each sentence read aloud with the words lighting up, so that I can follow along.
#### Acceptance Criteria
1. WHEN a page has narration, THE Runtime SHALL offer a Read Aloud control that plays the current sentence's narration and highlights each word progressively from the stored alignment.
2. WHILE narration plays, THE Runtime SHALL suspend the microphone and restore it afterwards, and narration and Listen sounds SHALL stop each other.
3. THE Generation_Pipeline SHALL treat narration as a `narration` requirement kind with key `<bookId>:narration:<hash>`, a separate `approvals.narration` flag and a cumulative `maxNarrationCharacters` budget, and SHALL NOT change story, discovery or sound keys.
4. A page without narration SHALL behave exactly as before.
### Requirement 11: Interaction performance (addendum)
1. THE Runtime SHALL ignore touch pointers on grab handles of poke-and-grab objects, write Discovery transforms once per frame, redraw the sentence panel highlight with quads instead of full canvas redraws, skip BVH building for high-poly models, and cache follow bounds.
2. WHERE the URL has `?perf=1`, THE Runtime SHALL log frame statistics once per second, and SHALL cost nothing otherwise.
3. The spelling activity prompt SHALL always read "Can you spell this word?" and SHALL NOT reveal the target word.
## Out of Scope

Skeletal animation or rigging, new agents, runtime AI calls, Spec 8 and 9, mobile AR, Supabase sync and dashboards.

## Addendum: per-page limits and vocabulary expansion
One page carries at most one Talk to the Story character, one sound-effect character, one Word Discovery (three facts and visuals) and five Word Building spellings in total. Story characters and objects in the reading scenes are never capped. Deterministic code enforces the limits (`planning/pageCaps.ts`, `planning/extraWords.ts`, `talkCandidates`, `DISCOVERY_CONFIG.maxPerPage`, `PAGE_EXTRA_LIMITS` in `packages/shared`), so they hold even if an agent over-produces, in Direct and Crew modes alike. Older packages and stored progress load unchanged.
Word Discovery is limited to ONE entity per page; an over-producing analyst or architect is trimmed to the first discovery instead of rejected.
