# Implementation Plan: Interactive Vocabulary Activities

## Overview

Five grouped tasks: planning contracts and farm migration, pure activity logic, runtime framework with two controllers, the other two controllers, then validation and release. Tasks 1 and 2 can run in parallel; later tasks are sequential.

## Tasks

- [x] 1. Planning contracts and farm repackaging
  - [x] 1.1 Add `color-and-paint` to the shared types, the validator, the compiler (`CompiledColorAndPaint`, pluralized prompt), `interaction.ts` and `.kiro/agents/scene-architect.json`; retire `see-and-speak` for new outputs while the compiler still compiles legacy plans; enforce at most three `word-building` activities per page
    - Grounding rules for `story-text`, `illustration`, `appearance-recall`; palette, distinct colors and 2 to 4 distractors
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 1.8, 1.9, 1.10_
  - [x]* 1.2 Write essential unit tests for validator grounding accept and reject cases and legacy compile
    - _Requirements: 1.2, 1.3, 1.6, 1.9_
  - [x] 1.3 Update `farm-intent.json` (bat Color & Paint grounded in "little black bats"), add the `recompile-plan` CLI subcommand in `services/backend/src/generation/cli.ts`, recompile, then repackage `farm-fixture/page-1` with `status` and `direct` using cached assets only
    - Confirm no new Requirement_Keys and byte-identical entity prompts; record the commands in the README Spec 7 section
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.5, 2.6_

- [x] 2. Pure activity logic
  - [x] 2.1 Add `ActivityResult` to `packages/shared` and implement `sequencer.ts`, `results.ts`, `relations.ts`, `letterSlots.ts`, `palette.ts` under `packages/xr-behaviors/src/activities/` with exports
    - Order, progress, attempts, skips, restart, localStorage save and load with corrupt-data discard
    - _Requirements: 3.3, 3.4, 3.7, 4.2, 4.4, 5.5, 8.1, 8.2, 8.4, 8.5_
  - [x]* 2.2 Write essential unit tests for the sequencer and results store
    - _Requirements: 3.3, 8.2, 8.5_
  - [x]* 2.3 Write property tests
    - **Property 1: Letter blocks always complete the word**
    - **Property 2: Grouping is one subject per reference**
    - **Validates: Requirements 4.2, 4.4, 5.3, 5.5, 5.6**

- [x] 3. Runtime activity framework, Spatial and Listen controllers
  - [x] 3.1 Add `ActivityRunner`, `ActivityPanel`, reading-complete and page-complete panels, the "Activities" nav pill, `director.suspend()/resume()`, results capture and `window.__wonderpages.activities`, and wire them in `startExperience.ts`
    - Reading-complete "Start Activities" after the last sentence, Back, Skip/Next, Restart, "Activity N of M", positive page-complete screen
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.8, 8.3, 8.4_
  - [x] 3.2 Implement `SpatialController` (grab, relation judging from world bounds, snap, lock, multi-instance grouping) and `ListenController` (question, options, one Listen button, poke choice, green correct, no per-model buttons)
    - _Requirements: 4.1, 4.2, 4.3, 4.4, 4.5, 4.6, 6.1, 6.2, 6.3, 6.4, 6.5_

- [x] 4. Word Building and Color & Paint controllers
  - [x] 4.1 Implement `LetterBlock` (rounded box with canvas-texture letters) and `WordController` (reference model, scrambled blocks, slots, snap, bounce back, next word)
    - _Requirements: 5.1, 5.2, 5.3, 5.4, 5.5, 5.6_
  - [x] 4.2 Implement `ColorMaterials` and `ColorController` (neutral cloned materials, floating palette, fingertip indicator, tint fade, correct reveal, retry, restore on exit)
    - _Requirements: 7.1, 7.2, 7.3, 7.4, 7.5, 7.6, 7.7, 7.8_

- [ ] 5. Validation and release
  - [x] 5.1 Run typecheck and build for all touched packages, then stop and ask the user to validate all four activities on the Quest 3S (farm: hens on nests, NEST/BARN/BAT, rooster crow, black bats)
    - _Requirements: 3.1, 4.3, 5.3, 6.3, 7.6_
  - [-] 5.2 Add the README Spec 7 section, update the `docs/hackathon/` usage log, run the full regression suite once, then commit and push

## Notes

- Tasks marked with `*` are optional.
- Do not generate new assets or sounds; the farm repackaging must make no provider call.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "2.1"] },
    { "id": 1, "tasks": ["1.2", "1.3", "2.2", "2.3"] },
    { "id": 2, "tasks": ["3.1"] },
    { "id": 3, "tasks": ["3.2"] },
    { "id": 4, "tasks": ["4.1"] },
    { "id": 5, "tasks": ["4.2"] },
    { "id": 6, "tasks": ["5.1"] },
    { "id": 7, "tasks": ["5.2"] }
  ]
}
```
