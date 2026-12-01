# Implementation Plan: Live Speech Reading

## Overview

Implementation-first, five grouped tasks: backend token route, pure tracker, recognizer with mic and privacy rules, panel layers with progression, then validation and docs.

## Tasks

- [x] 1. Backend speech token route
  - [x] 1.1 Add `createSpeechTokenHandler` in `services/backend/src/serving/speechToken.ts`, export it from the serving index, and mount `POST /api/speech/token` in `apps/xr-runtime/vite.config.ts` with the lazy `ssrLoadModule` pattern
    - Use `requireSecret` and `scrub`, POST only, `Cache-Control: no-store`, confirm the REST path against the ElevenLabs API reference
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5_
  - [x]* 1.2 Write unit tests for the handler (405, key scrubbed from errors, no-store) with a mocked fetch
    - _Requirements: 1.3, 1.4_

- [x] 2. Reading tracker
  - [x] 2.1 Implement `createReadingTracker` in `packages/xr-behaviors/src/reading/readingTracker.ts` and export it
    - Normalization, expected words with spans, stable-prefix judging, per-segment consumed count, matched/mismatch/complete events
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7, 3.8, 3.9, 3.10, 3.11_
  - [x]* 2.2 Write unit tests and property tests for the tracker
    - **Property 1: No advance without a match**
    - **Property 2: Replay is idempotent**
    - **Validates: Requirements 3.3, 3.4, 3.5, 3.6, 3.7, 3.8, 3.10**

- [x] 3. Recognizer, mic button and privacy rules
  - [x] 3.1 Add `@elevenlabs/client` to `apps/xr-runtime`, implement `SpeechRecognizer` and `ScribeRecognizer` in `apps/xr-runtime/src/speech/`, and add the mic `PillButton` with the streaming indicator
    - Capture starts only on button press; stop on disable, teardown, XR session end and page hide; no keyterms; no audio persisted
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 4.3, 5.1, 5.2, 5.3, 5.4_

- [x] 4. Panel reading layers, progression and wiring
  - [x] 4.1 Add `setReadingMarks` and `setStatus` to `SentencePanel` with green and red layers under the yellow interaction layer
    - _Requirements: 4.1, 4.2, 4.4_
  - [x] 4.2 Implement `readingProgression.ts` and wire it in `startExperience.ts`
    - Tracker per sentence, epoch guard, 1.2 s completion then `director.next()`, completion state after the last sentence, neutral unavailable message, Back/Next/Restart preserved
    - _Requirements: 6.1, 6.2, 6.3, 6.4, 6.5, 6.6_

- [x] 5. Validation, docs and release
  - [x] 5.1 Run typecheck and build for the touched packages, then stop and ask the user to validate live on the Quest 3S (mic permission, green/red feedback, auto-advance, mic off stops streaming)
    - _Requirements: 2.2, 3.3, 5.3, 6.1_
  - [x] 5.2 Add the README Spec 6 section (setup, privacy and parental consent note on ElevenLabs retention and zero-retention settings), update `docs/hackathon/` usage log, run the full regression suite, then commit and push
    - _Requirements: 5.5_

## Notes

- Tasks marked with `*` are optional and can be skipped for faster MVP.
- Task 3.1 runs after 1.1 and 2.1 only when its dependencies are ready; 4.2 needs 2.1 and 3.1.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "2.1"] },
    { "id": 1, "tasks": ["1.2", "2.2"] },
    { "id": 2, "tasks": ["3.1", "4.1"] },
    { "id": 3, "tasks": ["4.2"] },
    { "id": 4, "tasks": ["5.1"] },
    { "id": 5, "tasks": ["5.2"] }
  ]
}
```
