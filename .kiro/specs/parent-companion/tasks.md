# Implementation Plan: Parent Companion (Spec 8)

## Overview

Six grouped tasks: the API server and security, PageReader and visual-context grounding, Crew phase/job-runner/EventNormalizer integration, the Companion UI in two parts, and a validation-and-release checkpoint that pauses for a real-page, real-spend run. At most two tasks run in parallel (waves below).

## Tasks

- [x] 1. API server, security, Vite wiring and job/approval endpoints
  - [x] 1.1 Create `services/backend/src/server/` (route table from design.md), esbuild bundle to `.generation/bin/server.mjs`, `npm run api` script; mount existing `experiences`, `speech-token` and `conversation` handlers unchanged
    - _Requirements: 9.1_
  - [x] 1.2 Add Pairing_Token generation and printing (LAN URL + QR code), Bearer auth middleware, Origin/Host allowlist, body-size and rate limits, and per-job Approval_Nonce checks on `/approve`
    - _Requirements: 9.3, 9.4, 9.5_
  - [x] 1.3 Add signed short-lived preview URLs for `<img>`, `<audio>`, `<model-viewer>` asset references
    - _Requirements: 9.6_
  - [x] 1.4 Add Vite proxy config for `apps/companion` (new, HTTPS, host 0.0.0.0, port 5174) and `apps/xr-runtime`; remove the three `ssrLoadModule` middleware plugins from `apps/xr-runtime/vite.config.ts`
    - _Requirements: 9.2_
  - [x] 1.5 Implement the Job state file, lifecycle (`created…ready|failed|cancelled`), detached child process runner, restart reattachment, cancel, retry, reconcile and direct-fallback endpoints
    - _Requirements: 7.1, 7.2, 7.3, 7.4, 5.7, 5.9_
  - [x]* 1.6 Write unit tests for the auth middleware (token required/rejected, Origin/Host allowlist, Approval_Nonce) and the Job lifecycle (cancel leaves cache untouched; direct-fallback skips completed requirement keys)
    - _Requirements: 9.4, 9.5, 7.4, 5.7_

- [x] 2. PageReader, visual context grounding and story/upload endpoints
  - [x] 2.1 Define `PageReader` interface and `GeminiPageReader` adapter (`services/backend/src/pagereader/`) per design.md; confirm the exact `generateContent` request/response shape against current Gemini docs before writing the adapter
    - _Requirements: 2.1, 2.2, 2.3_
  - [x] 2.2 Add the deterministic PageReader output validator (sentence count cap, length caps, banned-content screen) and `GET /api/page-reader/status`
    - _Requirements: 2.4, 2.5, 2.6_
  - [x] 2.3 Add `POST/DELETE /api/stories/:book/:page/image` (magic-byte check, size cap, EXIF strip, store under `.generation/<book>/pages/<page>/source.*`, delete control) and `POST /api/stories/:book/:page/text`
    - _Requirements: 1.2, 1.3, 1.5, 9.8_
  - [x] 2.4 Add `VisualContext`/`Appearance` shared types, `PUT /api/stories/:book/:page/context`, and extend the analyst's `<illustration_context>` input, the analysis validator, the prompt validator and the Color & Paint grounding check per design.md
    - _Requirements: 4.1, 4.2, 4.3, 4.4, 4.6_
  - [x]* 2.5 Write the farm-fixture regression test (requirement keys and cache entries unchanged with no `visualContext.json`)
    - _Requirements: 4.5_
  - [x]* 2.6 Write property tests for prompt-word validation and Color & Paint grounding
    - **Property 1: Prompt words must come from the story or a confirmed appearance**
    - **Property 2: Illustration colour grounding requires confirmation**
    - **Validates: Requirements 4.3, 4.4**
  - [x]* 2.7 Write unit tests for upload validation and the PageReader output validator (mocked provider response, no real API call)
    - _Requirements: 1.3, 2.4_

- [x] 3. Crew phases, job runner integration and live events
  - [x] 3.1 Add the `phase: 'plan' | 'generate'` parameter to `conductorSeed`, split Plan_Phase (analysis, planning, discovery and persona rounds, narration plan, no spend) from Generate_Phase (assets, sounds, narration/greeting audio, packaging) and compute the `CostReport`
    - _Requirements: 5.1, 5.2, 5.4_
  - [x] 3.2 Add discovery-round conductor seed/submit tools in `mcpServer.ts` following the `persona_seed`/`submit_personas` pattern, with exact-seed transcript verification
    - _Requirements: 5.3_
  - [x] 3.3 Wire the Job runner to Plan_Phase/Generate_Phase, the approval endpoint writing run.json budgets only after a valid Approval_Nonce, and the mode label (crew/direct) on job snapshots
    - _Requirements: 5.5, 5.6, 5.8_
  - [x] 3.4 Implement the `EventNormalizer` (goal matching, ledger/transcript/job-state tailing, event schema in `packages/shared`) and `GET /api/jobs/:id/events` SSE with `Last-Event-ID` resume, `GET /api/jobs/:id` snapshot
    - _Requirements: 6.1, 6.2, 6.3, 6.7_
  - [x]* 3.5 Write unit tests for the EventNormalizer against fixed sample ledger/transcript fixtures (expected event sequence)
    - _Requirements: 6.1, 6.2_

- [x] 4. Companion app, part A: shell, Input, Review, Customize, cost and approval
  - [x] 4.1 Scaffold `apps/companion` (Vite + React + TypeScript), routing, `JobContext`, Read2Reality design-system tokens and base layout
    - _Requirements: 1.6_
  - [x] 4.2 Build the Input screen (Scan a Page, Upload an Image, Enter Text) with image preview/retake/replace, client-side downsize-to-1600px and metadata strip, and the pre-upload disclosure text
    - _Requirements: 1.1, 1.2, 10.3_
  - [x] 4.3 Build the Review and Customize screens: source image beside editable sentences (edit/add/delete/reorder), editable visual descriptions with confirmed toggle, feature toggles (narration, word discovery/fun facts, activities, conversations default off), voice shortlist with `preview_url` playback, live estimate updates
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 10.4_
  - [x] 4.4 Build the Cost_Report and approval UI (editable Meshy/ElevenLabs caps, Approve/Cancel, retry and reconcile actions, mode label)
    - _Requirements: 5.5, 5.8, 5.9_

- [x] 5. Companion app, part B: live visualization, Ready screen, headset lobby
  - [x] 5.1 Implement the `SseClient` hook and the SVG agent-constellation visualization (Conductor centre; analyst/architect/asset/sound/persona nodes; delegation-edge animation on real events; stage-order labels; per-agent status, task counts, artifact callouts; cost/cache/progress; Direct-mode badge)
    - _Requirements: 6.4, 6.5, 6.6_
  - [x] 5.2 Build the Ready screen (summary counts, model/audio/persona previews via signed URLs, book/page id, Lobby URL, QR code, adb reverse instruction, Make another)
    - _Requirements: 8.1, 8.2, 8.3_
  - [x] 5.3 Implement the xr-runtime Lobby route (`/?lobby=1` and bare `/`) polling `GET /api/experiences`, newest-ready highlight, "Open your story" to the existing `?book=&page=` flow, manual Enter XR unchanged
    - _Requirements: 8.4, 8.5_

- [x] 6. Checkpoint, validation and release
  - [x] 6.1 Checkpoint — run typecheck and build across `apps/companion`, `apps/xr-runtime` and `services/backend`; ensure all unit/property tests pass; ask the user if questions arise
  - [x] 6.2 Stopped for the user's end-to-end run with a real page (`GEMINI_API_KEY` in `.env`; paid Crew generation approved inside the app). Validated by the user on a Quest 3S plus phone with book `story-b817`, page-1; see `docs/hackathon/spec8-live-validation.md`.
  - [x] 6.3 After the confirmation (received): update README (external processing disclosure, parental review note, Spec 8 section), update the Kiro usage log, write a spec8-style validation doc, run the full regression suite once, commit and push
    - _Requirements: 10.1, 10.2, 10.5_

## Notes

- Tasks marked with `*` were optional test tasks; they were implemented.
- Task 6.2 was a hard stop: task 6.3 ran only after the user confirmed the live, paid run (done on a Quest 3S plus phone).
- The Crew goal-matching heuristic (design.md EventNormalizer) was flagged as unverified in the design; it has only been exercised by the live run, not by additional fixtures. The Gemini adapter needed no change after the live run.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "2.1"] },
    { "id": 1, "tasks": ["1.2", "2.2"] },
    { "id": 2, "tasks": ["1.3", "1.4", "2.3"] },
    { "id": 3, "tasks": ["1.5", "2.4"] },
    { "id": 4, "tasks": ["1.6", "2.5", "2.6", "2.7"] },
    { "id": 5, "tasks": ["3.1"] },
    { "id": 6, "tasks": ["3.2"] },
    { "id": 7, "tasks": ["3.3"] },
    { "id": 8, "tasks": ["3.4"] },
    { "id": 9, "tasks": ["3.5", "4.1"] },
    { "id": 10, "tasks": ["4.2"] },
    { "id": 11, "tasks": ["4.3"] },
    { "id": 12, "tasks": ["4.4", "5.1"] },
    { "id": 13, "tasks": ["5.2"] },
    { "id": 14, "tasks": ["5.3"] },
    { "id": 15, "tasks": ["6.1"] },
    { "id": 16, "tasks": ["6.2"] },
    { "id": 17, "tasks": ["6.3"] }
  ]
}
```
