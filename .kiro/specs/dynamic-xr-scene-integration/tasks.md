# Implementation Plan: dynamic-xr-scene-integration

## Overview

Render Spec 4 Experience_Packages in the IWSDK runtime on Quest 3S: a same-origin serving route, a validated package client, head-anchored placement, a `SentenceStage`, a reusable `SceneDirector`, a `SoundPlayer`, temporary test controls, and a live validation on the farm package. Existing `GlbLoader`, `EntityRegistry`, `InteractionSystem`, `ChallengeSystem`, `PerformanceSystem` and `toSceneGraph` are reused. Tests are proportionate: five properties plus essential unit and integration tests. Headset validation is the main acceptance gate.

## Tasks

- [ ] 1. Shared contract and pure experience helpers
  - [ ] 1.1 Add optional `instanceCount` and `footprint` to `SceneEntity` in `packages/shared/src/index.ts`; populate them in `toSceneGraph`; update the existing `toSceneGraph` tests
    - Fields are additive; existing callers and tests keep passing
    - _Requirements: 3.1, 3.2_
  - [ ] 1.2 Create `packages/xr-behaviors/src/experience/` with `isSafeId`, `isSafeFileRef` and `validateExperiencePackage`; export from the package index; add the `@wonderpages/generation-engine` dependency only if the stage config is needed here
    - Checks: schema versions, ids, safe file references (`assets/<name>`, `sounds/<name>`, or `procedural:`), finite numbers, `instanceCount` 1 to 6, unique sentence ids, entity has an asset requirement and manifest entry; bounded issue list
    - _Requirements: 1.4, 1.5, 2.3, 2.4_
  - [ ]* 1.3 Write property test and unit tests for the validator
    - **Property 1: Package validation accepts valid packages and rejects unsafe references**
    - **Validates: Requirements 1.4, 1.5, 2.3, 2.6**
    - Unit cases: traversal strings, percent-encoded separators, NUL, drive letters, a valid package built from `farm-scene-plan.json` fixture data (not the gitignored package)

- [ ] 2. Backend experience serving
  - [ ] 2.1 Implement `createExperienceHandler` in `services/backend/src/serving/experienceServer.ts`
    - Routes: list, resolved package, files with manifest allowlist, `realpath` containment, `Range` 206, `ETag`, `Cache-Control: no-cache`, GET and HEAD only, JSON errors without paths; add the `@wonderpages/xr-behaviors` dependency
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 1.8, 1.9, 1.11_
  - [ ] 2.2 Mount the handler as a Vite dev middleware in `apps/xr-runtime/vite.config.ts` under `/api/experiences` and add the `exports["./serving"]` entry to `services/backend/package.json`
    - Root folder is the repository root; same HTTPS origin; other URLs call `next()`
    - _Requirements: 1.10, 2.7_
  - [ ]* 2.3 Write unit tests for the handler using temp folders
    - List, resolved URLs, 206 range, 400 for unsafe ids and names, 404 for missing and for a symlink escape, 405 for POST, no filesystem path in error bodies
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 1.8, 1.9_

- [ ] 3. Runtime package client and selection
  - [ ] 3.1 Create `apps/xr-runtime/src/experience/ExperienceClient.ts` and `readSelection`
    - `list` and `load` against the same origin, re-validate with `validateExperiencePackage`, structured error codes, DOM picker when `book` or `page` is missing and `experience=1` is set, DOM error element outside the headset
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.7, 7.8_
  - [ ]* 3.2 Write unit tests with a fake `fetch`
    - Valid package, 404, invalid package, network failure, `readSelection` parsing
    - _Requirements: 2.1, 2.4_

- [ ] 4. Placement and stage primitives
  - [ ] 4.1 Add `layoutInstances`, `computeStagePose` and `ComfortZone` to `packages/xr-behaviors/src/experience/placement.ts`
    - Row layout from `footprint.widthMeters / n`, minimum pitch, compress to fit, clamp into the zone; head yaw projected on the floor; surface height `clamp(headY - 0.45, 0.55, 1.0)`; zone defaults come from `DEFAULT_STAGE_CONFIG.reachBox`
    - _Requirements: 3.2, 4.2, 4.3_
  - [ ]* 4.2 Write property test for placement
    - **Property 2: Placement stays inside the comfort zone**
    - **Validates: Requirements 3.2, 4.2, 4.3**
  - [ ] 4.3 Create `apps/xr-runtime/src/stage/`: `StageRoot`, `addStageLighting` (extracted from `addTestSceneLighting`), `proceduralFactory`, `StageMotion` tween and system; move `fitToHeight` from `testScene/` to `stage/` and update imports
    - First check the installed `@iwsdk/core` declarations for a parent option on `createTransformEntity`; record the result and the chosen fallback in a code comment
    - Reduced motion option; passthrough stays transparent (no background)
    - _Requirements: 3.3, 3.5, 4.1, 4.2, 4.4, 4.5, 4.6, 4.9_

- [ ] 5. Sentence stage and resource lifecycle
  - [ ] 5.1 Implement `SentenceStage` (`prepare`, `show`, `hide`, `discard`) in `apps/xr-runtime/src/stage/SentenceStage.ts`
    - Sequential loading with a yield between loads, clones for repeated instances, `fitToHeight`, manifest yaw, `EntityIdTag` per instance, `PokeInteractable` or `OneHandGrabbable` per `interactionType`, per-slug registry leases, `entity.destroy()` plus `loader.dispose`, warning above 12 instances, omit entities whose load fails
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.6, 3.7, 3.8, 4.7, 4.8, 7.4, 7.5, 2.5_
  - [ ]* 5.2 Write unit tests and the loader accounting property
    - **Property 4: Loader reference counts balance to zero**
    - **Validates: Requirements 7.1, 7.2, 7.3**
    - Unit: shared slug across sentences keeps the registry active, failed load omits one entity, sequential fetch counter, procedural entity makes no fetch

- [ ] 6. SceneDirector
  - [ ] 6.1 Implement `SceneDirector` in `apps/xr-runtime/src/director/SceneDirector.ts`
    - `load`, `goTo`, `next`, `previous`, `restart`, `getState`, `getSentence`, `on`, `dispose`; request tokens with latest-wins, prepare-before-hide, window retention and background prefetch, loading indicator after 300 ms, injected stage and `toSceneGraph`
    - _Requirements: 5.1, 5.2, 5.3, 5.4, 5.5, 5.6, 5.7, 5.8, 5.9, 7.1, 7.2, 7.3, 7.6_
  - [ ]* 6.2 Write the director property test and event-order unit tests with a fake stage
    - **Property 3: Director index and entity invariants**
    - **Validates: Requirements 4.7, 5.2, 5.4, 5.5, 5.6, 5.7**

- [ ] 7. Audio
  - [ ] 7.1 Implement `SoundPlayer` in `apps/xr-runtime/src/audio/SoundPlayer.ts`
    - `unlock`, `load`, `play`, `stop`, `setGain`, `on`, `dispose`; one voice, 50 ms fade, default gain 0.6, `blocked` and `unavailable` results, lazy decode and buffer cache; injectable `AudioContext` and `fetch`
    - _Requirements: 6.1, 6.2, 6.3, 6.4, 6.5, 6.6, 6.7, 6.8_
  - [ ]* 7.2 Write the audio property test and unit tests
    - **Property 5: Audio plays at most one sound and clamps gain**
    - **Validates: Requirements 6.2, 6.3, 6.4**
    - Unit: suspended context returns `blocked`, decode failure marks only that sound `unavailable`

- [ ] 8. Wiring, test controls and child-safe states
  - [ ] 8.1 Create `startExperience` and branch `index.ts`
    - With `book` and `page`: build stage, lighting, `SentenceStage`, `SceneDirector`, `SoundPlayer` (unlocked in the XR session-start handler), motion system; register the existing systems unchanged; otherwise keep `startTestScene`; extend `window.__wonderpages` with `director`, `next`, `previous`, `restart`, `goTo`, `playSound`, `recenter`; log the instance count in the `PerformanceSystem` warning
    - _Requirements: 2.1, 2.7, 3.8, 4.2, 4.9, 6.5, 7.9_
  - [ ] 8.2 Create `TestControls` (four poke buttons under `Stage_Root`) and `StatusPanel` (loading dots, neutral message)
    - Buttons call the director and the sound player for the current sentence's first sound; no technical text in the headset
    - _Requirements: 5.10, 7.6, 7.7, 7.8_
  - [ ]* 8.3 Write an integration test with a fake world and fake GLB fetcher
    - Load an in-memory package that is not the farm page, navigate all sentences, check instance ids, interactables per type, and teardown; follow the `testScene.integration.test.ts` pattern
    - _Requirements: 3.1, 3.2, 3.6, 3.8, 5.7, 7.3_

- [ ] 9. Checkpoint - Ensure all tests pass
  - Run the full Vitest suite, `tsc --build`, the test typechecks of every touched package, and the xr-runtime production build. Confirm the test scene (no `book` parameter) still starts. Ensure all tests pass, ask the user if questions arise.

- [ ] 10. Live Quest validation
  - Start `npm --workspace=apps/xr-runtime run dev`, connect the Quest with `adb reverse tcp:5173 tcp:5173`, and open `https://localhost:5173/?book=farm-fixture&page=page-1&controls=1`; do not modify the package files
  - Checklist, each recorded as pass or fail with a short note:
    - Passthrough visible; stage appears in front of the child at a reachable height; recenter works
    - Sentence 1: hen and nest models, three instances each, scale and spacing look right, hens are grabbable and nests are not
    - Sentence 2: rooster, bat and barn, touch works on each; sentence 3: bat and barn only, no interaction fires
    - Previous, next, restart and rapid repeated presses end on the right sentence with no leftover objects
    - Bat and barn are not reloaded between sentences 2 and 3 (console fetch log)
    - Rooster sound plays after the XR entry gesture, replays on demand, never overlaps, volume is comfortable
    - Lighting, colors and model orientation are correct; record any model facing the wrong way as a generation-side defect
    - Frame rate stays above 36 fps in all scenes; record load times per sentence and any `PerformanceSystem` warning
    - Forced failure (open a URL with a page id that does not exist) shows page text outside and a neutral message inside, with no error shown to the child
  - Write results to `docs/hackathon/spec5-live-validation.md` (no credentials, no absolute user paths); fix defects found, within the scope of this spec
  - _Requirements: 8.1, 8.2, 8.3, 8.4, 8.5, 8.6, 8.7, 7.6, 7.7, 7.8, 4.1, 4.2_

- [ ] 11. Documentation and Kiro usage log
  - Update `README.md`: how to open a package (`?book=&page=`), the serving route, the director API, the test controls and the validation steps
  - Update `docs/hackathon/kiro-usage-log.md` (IDE spec authoring, spec task execution, property-based tests, manual Quest verification) and mention Spec 5 in the steering `structure.md` package responsibilities if they changed
  - _Requirements: 8.7_

## Notes

- Tasks marked with `*` are optional and can be skipped for a faster MVP.
- Development sub-agents run at most 2 at a time; each wave below holds at most 2 tasks.
- Task 10 is manual and needs a physical Quest 3S; it makes no paid generation calls and does not modify files in `experiences/`.
- Property tests use fast-check with at least 100 runs and the tag `Feature: dynamic-xr-scene-integration, Property N: ...`.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "1.2"] },
    { "id": 1, "tasks": ["1.3", "2.1"] },
    { "id": 2, "tasks": ["2.2", "4.1"] },
    { "id": 3, "tasks": ["2.3", "4.3"] },
    { "id": 4, "tasks": ["3.1", "4.2"] },
    { "id": 5, "tasks": ["3.2", "5.1"] },
    { "id": 6, "tasks": ["5.2", "6.1"] },
    { "id": 7, "tasks": ["6.2", "7.1"] },
    { "id": 8, "tasks": ["7.2", "8.1"] },
    { "id": 9, "tasks": ["8.2"] },
    { "id": 10, "tasks": ["8.3"] },
    { "id": 11, "tasks": ["9"] },
    { "id": 12, "tasks": ["10"] },
    { "id": 13, "tasks": ["11"] }
  ]
}
```
