# Design Document

## Overview

Spec 7 adds four activity controllers to the Quest runtime, a pure sequencer in `xr-behaviors`, and a Color & Paint category to the planning contracts. The runtime reuses the existing stage, director, loader, interaction system, panel styling and sound player. Device-independent logic stays in `packages/xr-behaviors/src/activities/`. Nothing here prepares mobile AR.

## Architecture

```mermaid
flowchart LR
  Intent[Scene Architect intent] --> V[validator] --> C[compiler] --> Plan[ScenePlan]
  Plan --> Pkg[experience package]
  Pkg --> SD[SceneDirector + SentenceStage]
  Reading[readingProgression] -->|page done / nav button| AR[ActivityRunner]
  AR --> Seq[Activity sequencer - xr-behaviors]
  AR --> Ctl[4 controllers]
  Ctl --> SD
  Ctl --> IS[InteractionSystem]
  AR --> Panel[ActivityPanel + PillButton]
  AR --> Res[results store]
  Res --> W[window.__wonderpages.activities]
  Res --> LS[localStorage]
```

## Components and Interfaces

### Planning (packages/shared, packages/generation-engine)

- `ActivityCategory` adds `'color-and-paint'`. `SeeAndSpeakActivity` stays in the types as legacy.
- New intent type: `ColorAndPaintActivity { category; entitySlug; correctColor; distractorColors (2 to 4); grounding: 'story-text' | 'illustration' | 'appearance-recall'; questionTemplate; relatedWord? }`. `PaletteColor` is a union of the 11 basic colors, exported with a hex map from `xr-behaviors` (colors are runtime data, the names live in shared).
- Compiled form: `{ id, category, entitySlug, correctColor, options: PaletteColor[] (deterministic shuffle), grounding, prompt }`. The compiler fills `prompt` from the template, with the entity label pluralized when `instanceCount > 1` ("What color are the bats?").
- Validator rules:
  - `story-text`: the color word appears as a whole word in the sentence text, and in the same clause as an entity label or word form (the sentence text word window before the entity word, e.g. "little black bats").
  - `illustration`: reads the optional analysis entity `attributes.colors`. If the analysis type carries no such field, the rule rejects the grounding.
  - `appearance-recall`: the template must contain "you saw" or "was", and the correct color word must appear in the entity's asset prompt from `assets[]`.
  - Colors are in the palette, distinct, 2 to 4 distractors.
- `see-and-speak` is removed from `ACTIVITY_CATEGORIES` accepted for agent output (error `ACTIVITY_CATEGORY_RETIRED`). The compiler keeps a legacy `case` that compiles it unchanged. The Runtime Activity_Runner filters `see-and-speak` out.
- Word building: validator limit of 3 `word-building` per page (total over sentences), already compatible with the compiler's `wordBuilding.ts`.
- Scene Architect prompt (`.kiro/agents/scene-architect.json`): delete the See & Speak section, add the Color & Paint section with the three groundings, the "never invent a textual fact" rule, and "choose categories only when the content fits".
- Interaction requirements (`interaction.ts`): color-and-paint needs `poke` for its entity, no conflicts with others since the entity is shown alone in its activity.

### Pure logic (packages/xr-behaviors/src/activities/)

- `sequencer.ts`: `createActivitySequencer(items)` where items are ordered by `CATEGORY_ORDER`. State: current index, per-item attempts, assistance counts. Methods: `current()`, `progress()` → `{ index, total }`, `recordAttempt(correct)`, `skip()`, `back()`, `restart()`, `complete()`. Emits an `ActivityResult` when an item completes or is skipped.
- `results.ts`: `createResultsStore(storage?)`, `record(result)`, `all()`, `save(bookId, pageId)`, `load()`. A parse failure returns an empty session.
- `relations.ts`: `checkRelation(relation, subjectBox, referenceBox)` for `on`, `inside`, `near` (next to, beside), `grouped-with` using axis-aligned boxes, plus `assignToReferences(subjects, references, relation)` for grouping (nearest available reference whose boxes touch, overlap or lie within `toleranceFor`, one subject per reference; directional relations allow 1.5×) and `snapTarget(relation, referenceBox, subjectBox, slotIndex)`.
- `letterSlots.ts`: slot state helpers (`emptySlots`, `placeInSlot`, `removeFromSlot`, `slotStatus`, `isWordComplete`, `hintSlot`, `scrambleLetters`). Any block may take any empty slot and each slot is judged by letter.
- `palette.ts`: `PALETTE_HEX`, `isCorrectColor(choice, answer)`.
- `ActivityResult` lives in `packages/shared/src/activity-result.ts`: `{ activityId, activityType: ActivityCategory, targetWord, attempts, completed, assistance: { skips, hints, replays }, startedAt, endedAt }`.

### Runtime (apps/xr-runtime/src/activities/)

- `ActivityRunner.ts`: built from the `ExperienceHandle`. `start()` hides the Read & Explore stage content (the director's sentence entities are removed with `stage.clear()`; the reading panel is hidden), builds the item list from the compiled plan sentences (one item per compiled activity, skipping `see-and-speak`, ordered by category), and runs one controller at a time. `stop()` disposes the controller and restores the reading view by re-calling `director.goTo(lastSentence)`.
- `ActivityController` interface: `start(item, ctx)`, `dispose()`, and callbacks `onAttempt(correct)`, `onComplete()`. `ctx` carries the stage, loader, asset cache (the same loader instance), InteractionSystem hooks, `SoundPlayer` and the panel's `setFeedback`.
- Controllers load entities through `SentenceStage` in `plan` mode using `createSceneGraphProjector` (the full graph, `interactionMode: 'plan'`); spatial subjects use the compiled `grab` interaction type.
- `ActivityPanel.ts`: a canvas-textured panel like `SentencePanel` with question, "Activity N of M", feedback line, and `PillButton`s Back, Skip, Restart. `ReadingCompletePanel` ("Start Activities") and `PageCompletePanel` are created from the same panel class with different content.
- Nav: `NavControls` gains an "Activities" pill that calls `runner.start()`.
- `SpatialController`: instances come from the stage, with `grab` on subjects. On `onInteractionEnd`, it calls `assignToReferences` with Box3 bounds from `Object3D` world positions. Correct → tween to `snapTarget`, lock the instance (no further grab), feedback. When all subjects are locked, `onComplete()`. Question from `question` in the compiled activity.
- `WordController`: per word, show the model (reference) and `n` slot outlines on a rail. `LetterBlock.ts` builds a `RoundedBoxGeometry` mesh with a `CanvasTexture` letter on each face (one material per face, cached by letter). On release the nearest empty slot within the snap radius takes the block: a correct letter turns the pad green, a wrong one soft red, and a placed block can be picked out again. Every slot correct → lock all, celebrate, next word. Block size adapts to the word length (9.5 cm nominal, 6 cm minimum) and all layout dimensions scale with it.
- `ListenController`: shows options from `optionSlugs`, a prominent Listen `PillButton`, no per-model `ListenButtons`. `poke` on a model chooses. Correct → clone the model's materials to green via emissive/color, feedback.
- `ColorController`: described below.
- `activityBridge.ts`: owns the results store and installs `window.__wonderpages.activities` (extends `hooks.ts`).

### Color & Paint material handling

`ColorMaterials.ts`:
1. On start, traverse the instance meshes. For each mesh, store `original = mesh.material` and replace it with `neutral = original.clone()` with `map = null`, `color = 0xeeeeee`, keeping `normalMap`, `roughness`, `metalness` (shading stays).
2. Applying color: tween `neutral.color` toward the chosen hex over 0.4 s. A wrong color then tweens back to light gray after 0.8 s.
3. Correct color: set `original` back on the mesh, with `original.opacity` faded in over 0.6 s via an overlay clone (cross-fade between the tinted neutral and `original` using `transparent` on the neutral).
4. Dispose restores `mesh.material = original` and disposes the clones. The shared GLB materials are never mutated because the loader's cached scene is cloned per instance, and only the clones change.
5. Cost: one `Material.clone()` per mesh per instance. A farm bat has roughly 1 mesh, so the cost is negligible. The runner clones only for the active entity's instances.

Palette: a procedural painter's palette board with one paint blob per option (poke entities). A procedural paintbrush is parented to the index fingertip space of the hand nearest the poked blob, created on selection and removed on deselect, correct answer or dispose.

### Hiding and restoring Read & Explore

The runner calls `director.suspend()` (a new minimal method that stops reading-driven stage updates; reading wiring unsubscribes) before `stage.clear()`. On `stop()` it calls `director.resume()`, which re-shows the saved sentence index. Reading progression is paused (recognizer stopped) while activities run.

### Grab, snap and the grab-release guard

`InteractionSystem` guards against a release being treated as a touch. The controllers listen to `onInteractionEnd` only, and tween the snap after the guard window closes (next frame). A locked instance is removed from the grabbable set to avoid a second grab fighting the tween.

### Results data flow

`ActivitySequencer` → `ActivityResult` → results store (memory) → `window.__wonderpages.activities` (live array getter) and `localStorage['wonderpages.activities.<bookId>.<pageId>']` (latest page session only, overwritten).

### Farm repackaging procedure

Commands (from the repo root, no approvals granted, so nothing can call a provider):

1. Edit `packages/generation-engine/test/fixtures/live-pipeline/farm-intent.json`: replace the bat `see-and-speak` with `{ "category": "color-and-paint", "entitySlug": "bat", "correctColor": "black", "distractorColors": ["red","blue","green"], "grounding": "story-text", "questionTemplate": "What color {are} the {label}?" }`. Leave the `assets` and `sounds` arrays untouched.
2. `npm run generation -- recompile-plan --book farm-fixture --page page-1 --intent packages/generation-engine/test/fixtures/live-pipeline/farm-intent.json` (a small new CLI subcommand that calls `compileScenePlan(intent, analysis)` with the stored `analysis.json`, writes `intent.json` and `plan.json`, and calls `recordPlan`). It prints the Requirement_Keys and fails if any key is not already `succeeded` in the ledger.
3. `npm run generation -- status --book farm-fixture --page page-1` to check all keys are `succeeded`.
4. `npm run generation -- direct --book farm-fixture --page page-1`. `direct` reads the existing `plan.json`, reuses every succeeded cache entry, and rebuilds `experiences/farm-fixture/page-1`.
5. Verify `git diff` / `status` output: only `scene-plan.json` and `experience.json` change in the package, and the ledger has no new entries.

## Data Models

- `ColorAndPaintActivity` and compiled `CompiledColorAndPaint` (above).
- `ActivityResult` (above). Stored session: `{ bookId, pageId, results: ActivityResult[], savedAt }`.
- `PaletteColor = 'red' | 'blue' | 'green' | 'yellow' | 'orange' | 'purple' | 'black' | 'white' | 'brown' | 'pink' | 'gray'`.

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system-essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

### Property 1: Letter blocks always complete the word

For any word of 2 to 8 letters (with repeated letters allowed) and any permutation of its letters, placing the blocks one by one with `assignLetter` fills every slot exactly once, and any letter that the word does not contain never fills a slot.

**Validates: Requirements 5.3, 5.5, 5.6**

### Property 2: Grouping is one subject per reference

For any set of subject boxes and reference boxes, `assignToReferences` returns an assignment in which no reference receives more than one subject and every assigned pair satisfies the relation.

**Validates: Requirements 4.2, 4.4**

## Error Handling

- Validator errors carry a path and a code; a rejected Color & Paint activity fails the plan and is retried through the existing Scene Architect repair loop.
- Missing optional compiled data (no activities of a category) skips the category. If no category is available, "Start Activities" is hidden.
- An asset that fails to load in a controller shows the neutral status text from `StatusPanel` and the item is skipped with a skip assistance mark.
- A corrupt localStorage entry is discarded.
- Controllers `dispose()` on XR session end, `stop()`, and restart.

## Testing Strategy

PBT applies to the two pure functions above, using fast-check with 100 iterations or more, tagged "Feature: interactive-vocabulary-activities, Property N". Everything else uses essential unit tests only: validator grounding accept/reject examples, compiler legacy tolerance, sequencer order and progress, results round trip. XR interaction, materials and panels are checked by typecheck, build and live validation on the Quest 3S, not by automated tests. The farm migration is checked by the CLI's key check plus `status`. The full regression suite runs once before the milestone commit.

## Risks

- Grab plus snap: tweening an object the hand still holds can jitter. Mitigation: snap on release only, lock after snap, and tween after the grab-release guard.
- Material cloning: clone per mesh of active instances only, and dispose on exit to avoid leaks.
- `story-text` grounding is a lexical check ("black" near "bats"). It cannot prove the adjective modifies the entity in unusual sentences. The validator therefore requires the color within 3 words before the entity label or its plural, and rejects otherwise.
- The `illustration` grounding has no data today, so the validator rejects it until analysis carries color attributes.
