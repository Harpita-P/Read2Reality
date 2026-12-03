# Implementation Plan: Vocabulary Tracking and Parent Flashcards

## Overview

Five grouped tasks: shared contracts and capture, backend storage and Quest reporter, companion dashboard, flashcards, then validation with a headset stop. Specification only until the user starts a task. No AI calls, no repackaging, never read `.env`.

## Tasks

- [x] 1. Shared contracts, capture and status derivation
  - [x] 1.1 Add `AttemptOutcome`, `TrackedSkill`, `WordSkillStatus` and optional `ActivityResult` fields in `packages/shared`; thread `correct` through `sequencer.recordAttempt`, the results store and `ActivityRunner`, building outcomes per controller rules (including the Spelling completion marker)
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 1.8, 6.2_
  - [x] 1.2 Implement pure `deriveProgress(plan, outcomes)` in `packages/xr-behaviors` using the default word-identity rules
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 2.7_
  - [x]* 1.3 Write property test for status derivation and example tests for the results threading
    - **Property 1: Status follows the first attempt of the latest session**
    - **Validates: Requirements 2.2, 2.3, 2.4, 2.5, 2.6, 2.7**

- [x] 2. Backend storage, routes and Quest reporter
  - [x] 2.1 Add `services/backend/src/progress/` with the jsonl store (mutex, dedupe by id, caps), `POST` (open, strict validation against the stored plan, rate and size limits) and Bearer `GET`/`DELETE` routes, registered in the existing server
    - _Requirements: 3.3, 3.4, 3.5, 3.6, 7.1, 7.2, 7.3_
  - [x] 2.2 Add the Quest `reporter.ts` (localStorage queue, debounced flush, 30 s retry, silent failure) and call it from `ActivityRunner`
    - _Requirements: 3.1, 3.2, 6.4_
  - [x]* 2.3 Write property test for ingestion idempotence and examples for invalid batches
    - **Property 2: Ingestion is idempotent**
    - **Validates: Requirements 3.1, 3.4, 3.5**

- [x] 3. Companion Vocabulary Progress dashboard
  - [x] 3.1 Add the `/progress` route and screen with word rows, skills, status labels, the non-clinical disclaimer, Delete progress, and entry points on the home screen and the Ready screen
    - _Requirements: 4.1, 4.2, 4.3, 4.4, 4.5, 4.6, 7.3, 7.4_

- [x] 4. Skill-specific flashcards
  - [x] 4.1 Add a pure `buildFlashcard` and a flashcard view on `/progress` for `needs-practice` pairs, reusing signed-URL `<model-viewer>` (tap to load), narration or sound effect audio, colour swatch and relation text, with Reveal
    - _Requirements: 5.1, 5.2, 5.3, 5.4, 5.5_
  - [x]* 4.2 Write example tests for `buildFlashcard` per skill, including the no-sound-effect case
    - _Requirements: 5.2, 5.4_

- [x] 5. Validation, headset stop and release
  - [x] 5.1 Run typecheck and build for all packages and apps; fix errors
    - _Requirements: 6.1, 6.3_
  - [x] 5.2 STOP and ask the user to play Spelling (HEN, SEED, FENCE) and Listen (calf-moo) on `story-b817/page-1` on the Quest 3S, then confirm the dashboard and flashcards on the phone, including after a backend restart
    - _Requirements: 3.3, 4.3, 5.1_
  - [x] 5.3 After user confirmation: add the README Spec 9 section with the non-clinical note and privacy notes, update `docs/hackathon/kiro-usage-log.md`, run the full regression suite once, then commit and push
    - _Requirements: 4.5, 7.2_

## Notes

- Tasks marked with `*` are optional.
- Task 5.3 runs only after the user confirms at 5.2.
- Color Recognition and Spatial Understanding are not testable live on `story-b817/page-1` (no such activities); they rely on unit tests and fixtures.
- Open questions in design.md use their recommended defaults unless the user changes them before implementation.
- Never read `.env`; no AI calls, accounts, cloud database or charts.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1"] },
    { "id": 1, "tasks": ["1.2", "2.1"] },
    { "id": 2, "tasks": ["1.3", "2.2"] },
    { "id": 3, "tasks": ["2.3", "3.1"] },
    { "id": 4, "tasks": ["4.1"] },
    { "id": 5, "tasks": ["4.2", "5.1"] },
    { "id": 6, "tasks": ["5.2"] },
    { "id": 7, "tasks": ["5.3"] }
  ]
}
```
