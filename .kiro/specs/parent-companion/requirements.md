# Requirements Document

## Introduction

Spec 8 adds the Read2Reality Parent Companion: a responsive, mobile-first React web app (`apps/companion`) in which a parent turns one page or passage (several sentences) into a Quest 3S experience. Flow: Input, Review, Customize, Generate (live Crew visualization), Ready, Launch. A new loopback Node API process owns credentials, uploads, jobs and approvals. Generation defaults to Kiro Crew in two phases (Plan without provider spend, then Generate after explicit parent approval). Direct mode is an explicit fallback. Existing packages, the farm fixture and all xr-runtime URLs keep working.

Out of scope: Supabase, auth accounts, a cloud database, a storybook library, mobile WebAR, adb auto-launch, wireless WebXR, and Spec 9 (vocabulary tracking and flashcards).

## Glossary

- **Companion**: The `apps/companion` React web app.
- **Api_Server**: The separate Node process (`services/backend/src/server/`, `npm run api`) bound to 127.0.0.1.
- **Pairing_Token**: A random secret printed at Api_Server start and sent by the Companion as a Bearer header.
- **PageReader**: The provider-independent backend interface that turns one page image into sentences and visuals.
- **Gemini_Adapter**: The default PageReader implementation using model id `gemini-3.8-flash` (override with `PAGE_READER_MODEL`).
- **Visual_Context**: Per-page `visualContext.json` holding parent-editable illustration notes (subject, kind, attributes, setting, confirmed).
- **Appearance**: Optional entity field `{ text, source: illustration|parent, confirmed }` attached to entities the story text already names.
- **Job**: One detached generation run for one book and page, with a persisted state file.
- **Plan_Phase**: A Crew run of analysis, planning, discoveries, personas and the narration plan, ending in a cost report, with run.json approvals false.
- **Generate_Phase**: A Crew run (after approval) of Meshy assets, ElevenLabs sounds, narration, greetings and packaging.
- **EventNormalizer**: The backend component that turns real Crew, ledger and job data into typed events.
- **Lobby**: The xr-runtime headset screen (`/?lobby=1` or `/` with no params) that lists ready experiences.
- **Approval_Nonce**: A per-job random value required to approve spending.
- **Cost_Report**: New Meshy assets (30 credits each), cache hits (free), sound, narration, greeting and conversation counts, and estimated time.

## Requirements

### Requirement 1: Input

**User Story:** As a parent, I want to give a page by camera, image upload or text, so that I can start from whatever I have.

#### Acceptance Criteria

1. THE Companion SHALL offer three input options: Scan a Page (`<input type=file accept=image/* capture=environment>`), Upload an Image, and Enter Text.
2. WHEN the parent selects an image, THE Companion SHALL show a preview with retake and replace controls, downsize the image to at most 1600 px on the long side and strip metadata before upload.
3. WHEN the parent confirms an image, THE Api_Server SHALL accept only JPEG, PNG or WebP verified by magic bytes, at most 8 MB, store it under `.generation/<book>/pages/<page>/source.*` without EXIF, and return an error otherwise.
4. WHEN an image is stored, THE Api_Server SHALL call the PageReader once and return sentences, visuals and warnings.
5. WHEN the parent enters text, THE Companion SHALL send the text and optional visual descriptions for characters, objects and environments to the Api_Server, and THE Api_Server SHALL NOT call the PageReader.
6. THE Companion SHALL converge all three input options into the same Review screen.

### Requirement 2: PageReader

**User Story:** As a parent, I want accurate text and illustration notes read from my photo, so that I edit rather than retype.

#### Acceptance Criteria

1. THE PageReader SHALL return `sentences[]` in reading order preserving punctuation and character names (optional `blockIndex`), `visuals[]` (`subject`, `kind` of character|object|environment, `attributes`, `setting`, `confidence`) and `warnings[]`.
2. THE Gemini_Adapter SHALL call `generateContent` once per image with inline image data, `responseMimeType: application/json` and a `responseSchema`, using the key `GEMINI_API_KEY` read through `env.ts` `requireSecret` and `scrub`.
3. THE Api_Server SHALL keep the key out of browser responses, logs and error messages.
4. WHEN the PageReader returns, THE Api_Server SHALL reject empty sentence lists, more than 12 sentences, over-length sentences or items, and banned content, returning a descriptive error.
5. WHEN `GET /api/page-reader/status` is requested, THE Api_Server SHALL report whether the key is configured without calling the provider.
6. IF the provider call fails or returns invalid JSON, THEN THE Api_Server SHALL return a scrubbed error and keep the uploaded image so the parent can retry or switch to text input.

### Requirement 3: Review and customize

**User Story:** As a parent, I want to correct the extracted content and choose features, so that the experience matches my child's needs.

#### Acceptance Criteria

1. THE Companion SHALL show the source image beside the editable extracted text, and the parent SHALL be able to edit, add, delete and reorder sentences; the original reader output SHALL stay available as the source of truth.
2. THE Companion SHALL show editable visual descriptions (subject, attributes) with a "confirmed" toggle for colours.
3. THE Companion SHALL provide feature toggles for narration, word discovery and fun facts, activities, and character conversations (default off), plus a voice shortlist with preview.
4. WHERE ElevenLabs returns a `preview_url`, THE Companion SHALL play voice previews from it without any text-to-speech spend.
5. WHEN a toggle or sentence changes, THE Companion SHALL update the estimates shown.
6. WHEN the parent saves, THE Api_Server SHALL write the story text (`recordStory`) and `visualContext.json`.

### Requirement 4: Visual context grounding

**User Story:** As a parent, I want illustration details to shape the 3D models without inventing story content, so that models look like my book.

#### Acceptance Criteria

1. THE Analyst input SHALL include illustration notes only inside a delimited `<illustration_context>` block, and THE storybook-analyst SHALL add `appearance` only to entities that the story text already names.
2. THE analysis validator SHALL reject entities, events or vocabulary that appear only in the illustration context.
3. THE prompt validator SHALL accept asset prompt words that come from the story text or from the entity's `appearance`.
4. WHERE an entity's `appearance.confirmed` is true, THE Color and Paint compiler SHALL allow `illustration` grounding for that entity's colour; otherwise THE compiler SHALL keep rejecting it.
5. WHEN no `visualContext.json` exists, THE pipeline SHALL produce the same requirement keys and cache entries as before (farm-fixture unchanged).
6. THE persona designer and discovery planning MAY read `appearance` for flavour only.

### Requirement 5: Crew-default generation in two phases

**User Story:** As a parent, I want planning to cost nothing in provider credits and spending to need my approval, so that I stay in control.

#### Acceptance Criteria

1. WHEN the parent starts generation, THE Api_Server SHALL create a Job and run the Plan_Phase as a Crew run with run.json approvals false and no Meshy, ElevenLabs or Gemini call.
2. THE conductor seed SHALL accept `phase: 'plan' | 'generate'`.
3. THE Crew pipeline SHALL run discovery planning as conductor rounds with seed and submit tools and exact-seed transcript verification, using the existing storybook-analyst and scene-architect in discovery mode and no new agent.
4. WHEN the Plan_Phase ends, THE Api_Server SHALL produce a Cost_Report and move the Job to awaiting-approval.
5. THE Companion SHALL show the Cost_Report with per-run Meshy and ElevenLabs caps the parent can lower, and explicit Approve and Cancel actions.
6. WHEN the parent approves with a valid Approval_Nonce, THE Api_Server SHALL write run.json budgets and approvals and start the Generate_Phase; agents SHALL NOT write run.json.
7. IF a Crew run stalls or fails, THEN THE Companion SHALL offer "Continue in Direct mode", which SHALL use the same ledger and not pay twice for completed requirements.
8. THE Companion SHALL label the generation mode (Crew or Direct) on every Job view.
9. THE Companion SHALL offer retry for failed items and a reconcile decision for uncertain items, and THE Api_Server SHALL NOT auto-retry an `ambiguous` ledger entry.

### Requirement 6: Live Crew visualization from real data

**User Story:** As a parent, I want to watch the agents work, so that I trust what is happening and what it costs.

#### Acceptance Criteria

1. THE EventNormalizer SHALL derive events only from real sources: the Crew work-ledger goal directory, worker session transcripts (agent identity and completion only), the generation ledger and results, and the Job state file.
2. THE EventNormalizer SHALL emit stage-changed, agent-started, agent-finished, item-created, item-status, requirement-status (with cached and reused flags), artifact-ready (kind and safe URL), cost-update, error and job-state events.
3. THE Api_Server SHALL serve `GET /api/jobs/:id/events` as Server-Sent Events with `Last-Event-ID` resume and `GET /api/jobs/:id` as a snapshot.
4. THE Companion SHALL show the Conductor in the centre and the Storybook Analyst, Scene Architect, Asset Generator, Sound Designer and Character Persona Designer as nodes, animate a delegation edge only when a real delegation or item event occurs, and label stage edges as stage order.
5. THE Companion SHALL show per-agent status, task counts and artifacts as they land, cost, cache status and overall progress.
6. WHILE a Job runs in Direct mode, THE Companion SHALL show the same artifacts without Crew agent activity and display a "Direct mode" badge.
7. THE EventNormalizer SHALL NOT send raw prompt text or session ids to the client.

### Requirement 7: Job lifecycle and resumability

**User Story:** As a parent, I want generation to survive a page refresh or a closed tab, so that I do not lose paid work.

#### Acceptance Criteria

1. THE Job SHALL move through created, reading, review, planning, awaiting-approval, generating, packaging, and end in ready, failed or cancelled, persisted in a state file.
2. THE Api_Server SHALL run each Crew or Direct phase as a detached child process that survives Api_Server restarts.
3. WHEN the Api_Server starts, THE Api_Server SHALL reload Job state files and reattach to running children.
4. WHEN the parent cancels, THE Api_Server SHALL stop the child process and mark the Job cancelled without deleting paid cache entries.

### Requirement 8: Ready and launch

**User Story:** As a parent, I want to preview the result and open it on the headset, so that my child can start reading.

#### Acceptance Criteria

1. WHEN packaging completes, THE Companion SHALL show an "Experience ready" state with counts of sentences, characters, objects, vocabulary words, activities, discoveries and narration.
2. THE Companion SHALL provide model previews, audio play buttons and persona cards using short-lived signed asset URLs.
3. THE Companion SHALL show the book and page id, the Lobby URL, a QR code, the adb reverse instruction and a "Make another" action.
4. THE Lobby SHALL poll the experience list, show the newest ready experience with a large "Open your story" button that opens the existing `?book=&page=` flow, and leave the Enter XR tap manual.
5. WHEN a new package is written, THE Lobby SHALL list it without restarting any server.

### Requirement 9: API server, security and Vite wiring

**User Story:** As a developer, I want a small authenticated API with credentials kept server-side, so that a phone on the LAN cannot spend credits by accident.

#### Acceptance Criteria

1. THE Api_Server SHALL bind to 127.0.0.1 over http and mount the existing experiences, speech-token and conversation handlers under their current `/api/...` URLs.
2. THE companion dev server (HTTPS, host 0.0.0.0, port 5174) and the xr-runtime dev server (5173) SHALL proxy `/api` to the Api_Server, and THE xr-runtime `vite.config.ts` SHALL no longer mount backend handlers through `ssrLoadModule`.
3. WHEN the Api_Server starts, THE Api_Server SHALL print the Companion LAN URL, a QR code and a one-time Pairing_Token.
4. THE Api_Server SHALL require the Pairing_Token on every non-GET route, job events and approval endpoints, and SHALL reject missing or wrong tokens with 401.
5. THE Api_Server SHALL check `Origin` and `Host` against an allowlist on mutation routes, reject cross-origin requests, enforce body-size and rate limits, and require a per-job Approval_Nonce for approval.
6. THE Api_Server SHALL serve asset previews for `<img>`, `<audio>` and `<model-viewer>` through short-lived signed URLs.
7. THE Api_Server SHALL write run.json only from the approval endpoint after an explicit parent action.
8. THE Api_Server SHALL provide a delete-upload endpoint that removes the stored source image.

### Requirement 10: Compatibility, privacy and safety

**User Story:** As a parent, I want to know where my data goes and keep existing content working, so that I can use the app with confidence.

#### Acceptance Criteria

1. THE existing farm-fixture and all existing experience packages SHALL load without regeneration, and xr-runtime URLs and APIs SHALL stay unchanged.
2. THE Companion SHALL NOT contain hardcoded story or farm content.
3. THE Companion SHALL disclose before upload that page images go to the vision provider and that text and page context go to Kiro inference.
4. THE Companion SHALL keep character conversations off until the parent enables them.
5. THE README SHALL document the external processing and the need for parental review of generated content.
6. THE Api_Server SHALL treat text read from images as untrusted data and pass it to agents only inside the existing delimited prompts.

## Addendum: changes made during live validation (2026-12-02)
The live run on a Quest 3S plus phone (`story-b817`, page-1) added these requirements. The numbered requirements above are unchanged.
### Requirement 11: Live-validation fixes
1. WHEN `run.json` `budget.maxConcurrency` is 1, THE Crew conductor seeds SHALL tell the conductor to dispatch strictly one item at a time; with 2 they allow two (`min(2, maxConcurrency)`). THE time estimate SHALL scale with the cap.
2. WHEN a generate-phase job is retried or resumed after approvals were revoked, THE Api_Server SHALL re-price only the remaining work (a resumed in-flight Meshy entry counts only its remaining phase, with no double-counted reservations), return the job to `awaiting-approval` with a fresh Approval_Nonce, and start Crew only after approval. A defensive `APPROVAL_REQUIRED` guard SHALL prevent spawning Crew workers that could only skip. Cancelled generate-phase jobs SHALL be resumable. Greeting, fallback and narration requirements SHALL be queued by what was planned, not by approval state.
3. THE Companion SHALL keep the pairing token and job ids in `localStorage`, validate the token through `GET /api/session`, and not clear the pairing on a single stray 401. THE home screen SHALL show a "Resume your experience" card for interrupted, cancelled, failed or in-progress jobs, and `/generate?job=<id>` SHALL restore a job.
4. WHEN a downloaded GLB exceeds 50 MB, THE generation step SHALL optimize it locally before rejecting it (dedup and prune, textures downscaled to 2048 px JPEG, meshopt-simplifier triangle reduction with no required extensions) toward a 30 MB target. A recoverable failed entry (INVALID_GLB with a recorded refine task) SHALL be re-downloaded and optimized by the `recover` command without a new submission or credits. THE `package` command SHALL be a deterministic packaging-only step, and a packaging-only retry SHALL NOT run Crew.
5. Runtime conversation authorization SHALL be separate from generation-time approval: `conversation.enabled`, the page in `enabledPages` and the remaining TTS allowance authorize runtime answers and survive `--revoke-approvals-after`; `conversation.approved` and `approvals.conversation` gate only pregenerating greetings and fallbacks. THE runtime SHALL show a clear refusal message, and the server SHALL log refusals as code and status only, never question text.
### Known limitations of the validated build
- The Customize "activities" toggle is stored with the job but does not change what is generated.
- Reconcile in the Companion offers only "mark as not made" (the API also accepts `adopt-preview` and `adopt-refine` with a task id).
- The Review screen does not show the source image after a page refresh.
- Visual-context grounding (Requirement 4) does not stop the conversation model from adding colours that are not in the story (documented prompt-grounding follow-up).
- Wireless launch is not supported; the pairing token is printed in the terminal.
