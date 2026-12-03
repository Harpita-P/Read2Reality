# Design Document: Parent Companion (Spec 8)

## Overview

The Companion turns one scanned/uploaded/typed page into a Quest 3S experience through Input → Review → Customize → Generate (live Crew visualization) → Ready → Launch. A new loopback Api_Server owns credentials, uploads, jobs, SSE events and approvals; it mounts the existing `experiences`, `speech-token` and `conversation` handlers unchanged and adds page-reader, stories/uploads, jobs/events, plan/approval, voices and quest/lobby routes. Generation defaults to Crew, run as two phases (Plan: no spend; Generate: after parent approval), with Direct mode as an explicit, ledger-compatible fallback. No Supabase, auth, cloud DB or mobile WebAR.

## Architecture

```mermaid
flowchart LR
    subgraph Phone
      Companion[apps/companion\nVite HTTPS :5174]
    end
    subgraph Backend[services/backend]
      Api[Api_Server\n127.0.0.1 http]
      PageReader[PageReader / Gemini_Adapter]
      JobRunner[Job runner\ndetached child]
      Normalizer[EventNormalizer]
      Gen[existing generation/*\ncli, crew.ts, direct.ts, pipeline.ts]
    end
    subgraph Disk[Gitignored state]
      GenDir[.generation/book/page]
      Ledger[Crew work-ledger ~/.kiro/crew]
      Exp[experiences/book/page]
    end
    subgraph Quest[Quest 3S]
      Lobby[xr-runtime Lobby\n:5173]
    end

    Companion -- Bearer Pairing_Token, HTTPS --> Api
    Api --> PageReader
    Api --> JobRunner
    JobRunner --> Gen
    Gen --> GenDir
    Gen --> Ledger
    Gen --> Exp
    Normalizer -. tails .-> Ledger
    Normalizer -. tails .-> GenDir
    Api --> Normalizer
    Api -- SSE /api/jobs/:id/events --> Companion
    Lobby -- GET /api/experiences --> Api
    Lobby --> Exp
```

Both Vite dev servers (`apps/companion` 5174, `apps/xr-runtime` 5173) proxy `/api` to the Api_Server so URLs stay `/api/...` everywhere. `xr-runtime/vite.config.ts` drops its three `ssrLoadModule` middleware plugins (`experienceServing`, `speechTokenServing`, `conversationServing`) in favor of the proxy; the Api_Server mounts the same handlers it already imports from `@wonderpages/backend/serving`, so behavior and URLs are unchanged.

## Components and Interfaces

### Api_Server (`services/backend/src/server/`)

Bundled with esbuild like the generation CLI (`services/backend/src/generation/cli.ts` → `.generation/bin/`), output to `.generation/bin/server.mjs`, started by `npm run api`. Framework-free (matches the existing handler style in `services/backend/src/serving/`), binds `127.0.0.1`.

Route table:

| Route | Method | Auth | Purpose |
|---|---|---|---|
| `/api/experiences`, `/api/experiences/:book/:page` | GET | none (existing) | unchanged, mounted from `serving/experienceServer.ts` |
| `/api/speech/token` | POST | token | unchanged, from `serving/speechToken.ts` |
| `/api/conversation/turn`, `/api/conversation/audio/...` | POST/GET | token on POST | unchanged, from `conversation/` |
| `/api/page-reader/status` | GET | none | reports `GEMINI_API_KEY` configured, no provider call |
| `/api/stories/:book/:page/image` | POST | token | upload image (magic-byte check, ≤8MB, strip EXIF), stores `source.*`, calls PageReader, validates output |
| `/api/stories/:book/:page/image` | DELETE | token | delete-upload control |
| `/api/stories/:book/:page/text` | POST | token | text input + optional visual descriptions, bypasses PageReader, calls `recordStory` |
| `/api/stories/:book/:page/context` | PUT | token | writes `visualContext.json` |
| `/api/jobs` | POST | token | create Job, start Plan_Phase |
| `/api/jobs/:id` | GET | none (token-gated by signed query for previews) | snapshot |
| `/api/jobs/:id/events` | GET | token (query param, since EventSource can't set headers) | SSE, `Last-Event-ID` resume |
| `/api/jobs/:id/approve` | POST | token + Approval_Nonce | writes run.json budgets/approvals, starts Generate_Phase |
| `/api/jobs/:id/cancel` | POST | token | stops child, marks cancelled |
| `/api/jobs/:id/retry` | POST | token | retries one failed requirement key |
| `/api/jobs/:id/reconcile` | POST | token | parent decision on an `ambiguous` ledger entry |
| `/api/jobs/:id/direct-fallback` | POST | token | switches a stalled/failed Crew job to Direct, same ledger |
| `/api/voices` | GET | token | wraps existing `listVoices` |
| `/api/quest/lobby-info` | GET | none | LAN URL, adb reverse instruction, for the Ready screen |

Auth model: a random Pairing_Token is generated at startup (crypto-random, printed once with the LAN URL and a QR code) and required as `Authorization: Bearer <token>` on every non-GET route and on `/api/jobs/:id/events`; the SSE route also accepts `?token=` since `EventSource` cannot set headers. Mutation routes additionally check `Origin`/`Host` against an allowlist (the printed LAN origin and `localhost`), apply a body-size cap and a per-IP rate limit, and require a per-job `Approval_Nonce` (minted with the Job, returned only in the Cost_Report response) on `/approve`. Asset preview URLs embedded in Ready-screen HTML (`<img>`, `<audio src>`, `<model-viewer src>`) are short-lived signed URLs (HMAC over path + expiry using a server-only secret) since those tags cannot send bearer headers.

### PageReader (`services/backend/src/pagereader/`)

```ts
interface PageReader {
  read(image: { bytes: Buffer; mimeType: string }): Promise<PageReaderResult>;
}
interface PageReaderResult {
  sentences: Array<{ text: string; blockIndex?: number }>;
  visuals: Array<{ subject: string; kind: 'character' | 'object' | 'environment'; attributes: string[]; setting?: string; confidence: number }>;
  warnings: string[];
}
```

`GeminiPageReader` implements this against Google's Gemini API, model id `gemini-3.8-flash` (overridable via `PAGE_READER_MODEL` in run config or env), using `generateContent` with inline image data, `responseMimeType: 'application/json'` and a `responseSchema` matching `PageReaderResult`. The key `GEMINI_API_KEY` is read once via the existing `env.ts` `requireSecret`/`scrub` (same pattern as the Meshy/ElevenLabs keys) and never serialized into a response or log line. **Assumption to verify before implementation**: the exact Gemini `generateContent` request/response shape and the real availability of a `gemini-3.8-flash` model id — confirm against current Google AI docs; no paid call is made to verify this during spec work.

A deterministic validator (co-located, no LLM) enforces: non-empty `sentences`, ≤12 sentences, per-field length caps, and a banned-content screen, mirroring the existing analysis-validator pattern in `packages/generation-engine`.

### Visual_Context and grounding

`visualContext.json` (new, per page, alongside existing page files in `.generation/<book>/pages/<page>/`) holds `{ entities: Array<{ subject: string; kind; attributes: string[]; setting?: string; confirmed: boolean }> }`, parent-editable, never auto-regenerated from a later PageReader call without parent action.

Pipeline changes:
- **Analyst** (`storybook-analyst`): receives `<illustration_context>{...}</illustration_context>` appended to its existing delimited input. May set `entity.appearance = { text, source: 'illustration' | 'parent', confirmed }` only on entities already named by the story text; the analysis validator rejects any new entity, event or vocabulary word sourced only from that block.
- **Architect/compiler**: the existing prompt-word validator (in the scene-architect's deterministic compiler) is extended so a prompt word passes if it is in the story-text vocabulary *or* in the entity's `appearance.text` vocabulary.
- **Color & Paint**: the existing grounding-source check gains `illustration` as an allowed source only when `appearance.confirmed === true`; otherwise it keeps rejecting illustration-sourced colour as before.
- **Requirement keys**: unchanged hashing of prompt text means an appearance-influenced prompt naturally gets a new key; the farm fixture ships no `visualContext.json`, so its keys and cache are unaffected (regression test, not a property — see Requirement 4.5).
- **Persona designer / discovery planner**: may read `appearance` for flavour text only; no validator changes required there beyond passing the field through.

### Crew phases and job runner

`conductorSeed(paths, bookId, pageId, phase)` gains a `phase: 'plan' | 'generate'` parameter (extends the existing signature in `services/backend/src/generation/crew.ts`). Plan_Phase seeds analysis, planning, discovery rounds (new conductor seed/submit tool pair in `mcpServer.ts`, following the existing `persona_seed`/`submit_personas` pattern, verified by exact-seed transcript checks like the other rounds) and persona rounds, plus the existing deterministic `plan-narration`/`plan-discoveries` CLI steps, and ends by computing a Cost_Report from the ledger (new asset count × 30 credits, cache-hit count, sound/narration/greeting counts, ~3 minutes per Meshy asset pair) with run.json approvals left `false`. Generate_Phase is the existing `generateExperience({ mode: 'crew' | 'direct', ... })` path, started only after `/approve` writes the budgets.

The Job runner (`services/backend/src/server/jobs.ts`) wraps `runConductor`/`generateExperience` in a detached `child_process` (`spawn(..., { detached: true })`) so a Job survives an Api_Server restart; a small state file per Job (`.generation/<book>/pages/<page>/job.json`: id, phase, status, pid, startedAt) lets the Api_Server reattach on boot by checking the pid and re-tailing logs. Job states: `created → reading → review → planning → awaiting-approval → generating → packaging → ready | failed | cancelled`. Cancel sends SIGTERM to the child and marks `cancelled` without touching the generation ledger or cache (paid entries stay reusable). "Continue in Direct mode" re-invokes `generateExperience({ mode: 'direct' })` against the same ledger, so already-completed requirement keys are skipped rather than re-paid for.

### EventNormalizer

Tails three sources per Job: the Crew work-ledger goal directory (`~/.kiro/crew/work-ledger/<goal>/conductor.json`, `items/*.json`, `items/*.jsonl`), the worker session transcripts (`~/.kiro/crew/sessions/*.jsonl`, reading only agent identity and completion markers, never prompt text), and the existing generation ledger/results (`.generation/<book>/ledger.json`, `results/*.json`) plus the Job state file. The goal is matched by the goal text embedded by `conductorSeed` (which already includes book/page) or by start-time/slot proximity when text matching is ambiguous — this matching heuristic is the main open risk (see Risks).

Normalized event type (added to `packages/shared`, e.g. `packages/shared/src/jobs.ts`):

```ts
type JobEvent =
  | { type: 'stage-changed'; stage: string; at: string }
  | { type: 'agent-started' | 'agent-finished'; agent: AgentName; at: string }
  | { type: 'item-created' | 'item-status'; itemId: string; status: string; at: string }
  | { type: 'requirement-status'; key: string; status: string; cached: boolean; reused: boolean; at: string }
  | { type: 'artifact-ready'; kind: 'model' | 'sound' | 'narration' | 'persona'; url: string; at: string }
  | { type: 'cost-update'; spentCredits: number; capCredits: number; at: string }
  | { type: 'error'; message: string; at: string }
  | { type: 'job-state'; status: JobStatus; at: string };
```

Served at `GET /api/jobs/:id/events` as SSE with each event's ledger/transcript line offset as its `id:` field, so `Last-Event-ID` resumes a reconnect without re-emitting.

### Companion UI

React + Vite (TypeScript), routes: `/` (Input), `/review`, `/customize`, `/generate/:jobId`, `/ready/:jobId`. A small design system (Read2Reality brand tokens: colors, type scale, spacing) in `apps/companion/src/ui/`, mobile-first flex/grid layouts, no heavy UI framework. State: a single `JobContext` (React context + `useReducer`) holding the current Job id and cached snapshot; an `SseClient` hook subscribes to `/api/jobs/:id/events` and reduces events into UI state (agent nodes, cost, artifacts). The agent constellation (Requirement 6.4) is an SVG scene (nodes positioned with a small static layout, edges drawn as SVG paths) animated with CSS classes toggled on event receipt — no graph/animation library.

### Lobby (xr-runtime)

`apps/xr-runtime` gains a `Lobby` route (`/?lobby=1`, and `/` with no `book`/`page` params) that polls `GET /api/experiences` every few seconds and renders the newest entry with a large "Open your story" button that navigates to the existing `?book=&page=` flow; it does not call `enterXR()` itself.

## Data Models

Additions to `packages/shared`:

```ts
interface VisualContextEntity { subject: string; kind: 'character' | 'object' | 'environment'; attributes: string[]; setting?: string; confirmed: boolean }
interface VisualContext { entities: VisualContextEntity[] }
interface Appearance { text: string; source: 'illustration' | 'parent'; confirmed: boolean }
// AnalysisEntity (existing) gains: appearance?: Appearance

interface PageReaderResult { sentences: { text: string; blockIndex?: number }[]; visuals: PageReaderVisual[]; warnings: string[] }
interface PageReaderVisual { subject: string; kind: 'character' | 'object' | 'environment'; attributes: string[]; setting?: string; confidence: number }

interface CostReport { newAssets: number; cachedAssets: number; sounds: number; narrationLines: number; greetings: number; estimatedMinutes: number; estimatedCredits: number }

type JobStatus = 'created' | 'reading' | 'review' | 'planning' | 'awaiting-approval' | 'generating' | 'packaging' | 'ready' | 'failed' | 'cancelled';
interface JobState { id: string; bookId: string; pageId: string; mode: 'crew' | 'direct'; phase: 'plan' | 'generate'; status: JobStatus; pid?: number; approvalNonce?: string; costReport?: CostReport; startedAt: string; updatedAt: string }
```

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system — essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

### Property 1: Prompt words must come from the story or a confirmed appearance

For all story-text vocabularies, appearance-text vocabularies and candidate asset-prompt word lists, the prompt validator accepts the prompt if and only if every word in the prompt appears in the story-text vocabulary or the appearance-text vocabulary.

**Validates: Requirements 4.3**

### Property 2: Illustration colour grounding requires confirmation

For all entities with an `appearance`, the Color and Paint compiler allows `illustration` as a colour-grounding source for that entity if and only if `appearance.confirmed` is `true`.

**Validates: Requirements 4.4**

## Error Handling

- PageReader/provider failures return a scrubbed `GenerationError`-style `{ code, message }` (matching the existing `services/backend/src/generation/paths.ts` `GenerationError` convention) and keep the uploaded image so the parent can retry or fall back to text input (Requirement 2.6).
- Upload validation failures (bad MIME, oversized, bad magic bytes) return 400 with a specific reason; nothing is written to disk until validation passes (Requirement 1.3).
- Auth failures (missing/wrong Pairing_Token, Origin/Host mismatch, missing Approval_Nonce) return 401/403 and are logged server-side only, token value scrubbed (Requirement 9.4, 9.5).
- Crew stalls/timeouts surface as a `job-state: failed` event with a reason and the "Continue in Direct mode" affordance; the same generation ledger is reused so paid requirement keys are not regenerated (Requirement 5.7).
- `ambiguous` ledger entries are surfaced as a `reconcile` prompt and are never auto-retried (Requirement 5.9).
- SSE disconnects are resumed via `Last-Event-ID`; if the EventNormalizer cannot match a Crew goal to the Job within a timeout, the Job still progresses from ledger/state-file events alone and the UI shows Direct-mode-style artifact updates without agent animation (documented risk below).

## Testing Strategy

**Unit and integration tests** (no PBT infra beyond the two properties above, per project convention of keeping PBT selective):
- Upload validation: magic-byte detection, size cap, EXIF stripping (unit).
- PageReader validator: sentence-count cap, empty-input rejection, banned-content screen (unit, mocked provider response — no real Gemini call).
- Farm-fixture regression: requirement keys and cache entries identical with no `visualContext.json` present, compared against the committed baseline (integration, Requirement 4.5).
- Auth middleware: token required/rejected, Origin/Host allowlist, Approval_Nonce required on `/approve` (unit).
- EventNormalizer: given fixed sample ledger/transcript fixtures, emits the expected event sequence (unit, not PBT — transcript shape is fixed infrastructure data, not a varying input space worth 100 iterations).
- Job lifecycle: create → cancel leaves cache untouched; create → simulated Crew failure → direct-fallback does not re-request already-completed requirement keys (integration, mocked child process).

**Property tests** (fast-check or equivalent, ≥100 iterations, tagged with the property text):
- **Feature: parent-companion, Property 1: Prompt words must come from the story or a confirmed appearance** — generate random story/appearance word sets and prompt word lists drawn from a mix of in-vocabulary and out-of-vocabulary words; assert acceptance iff full word coverage.
- **Feature: parent-companion, Property 2: Illustration colour grounding requires confirmation** — generate random entities with random `confirmed` booleans and colour values; assert grounding allowed iff `confirmed === true`.

## Addendum: implementation notes and live-validation changes (2026-12-02)
### Differences between this design and the implementation
- **Routes.** `GET /api/jobs/:id` and `GET /api/voices` require the token (not "none"); `GET /api/jobs` lists jobs. The Lobby info route is `GET /api/quest/info` (`/api/quest/lobby-info` is an alias). Direct fallback is `POST /api/jobs/:id/fallback-direct` (`/direct-fallback` is an alias). Added: `GET /api/session` (token check), `GET /api/previews/sign` and `GET /api/previews/:token`, `GET /api/stories/:book/:page`, `POST /api/page-reader/read`, `POST /api/jobs/:id/voices`, and a plan route in `jobs/pipeline.ts`. Retry applies to the whole job (resuming from the ledger), not to one requirement key. Reconcile accepts `mark-failed`, `adopt-preview` and `adopt-refine`; the UI offers only `mark-failed`.
- **Events.** `JobEvent` (in `packages/shared/src/jobs.ts`) is richer than sketched: `agent-finished` carries `outcome`; `item-status` is `bound|reported|closed`; `requirement-status` carries `kind`, `label` and `role`; `artifact-ready` carries a label and a logical path; `cost-update` carries `meshyCredits`, `sounds`, `narrationCharacters` and `conversationCharacters`; `error` has a `code`; `job-state` has `phase` and `mode`. SSE accepts `?token=` only on the events route.
- **Cost report.** The implemented `cost-report.v1` has per-requirement rows (`key`, `kind`, `role`, `label`, `status`, `estCredits`, `estChars`), `totals`, `estimatedMinutes`, `alreadySpent` and `suggestedCaps`, not the flat `CostReport` interface above.
- **Gemini request.** The adapter sends `generationConfig.responseFormat.text` (`mimeType`, `schema`) and `thinkingConfig.thinkingLevel: low`, with the key in the `x-goog-api-key` header, no sampling parameters, and a 30 s timeout with one retry.
- **Companion routes.** `/pair`, `/` (Start), `/review`, `/generate` and `/ready`; the job id travels in `?job=` and in `localStorage`, not in the path.
- **Customize.** The activities toggle is persisted but has no generation effect.
### Live-validation changes
- **Concurrency cap.** `runConfig` exposes the effective cap `min(max, budget.maxConcurrency)`. The plan, generate and default conductor seeds use `min(2, maxConcurrency)`; with 1 they instruct strictly sequential dispatch. `direct.ts` already used the cap.
- **Retry and resume.** `JobManager.retry` for a generate-phase job calls `resume(job)` (`generation/resume.ts`), which re-prices the live ledger read-only and returns `approval` (fresh nonce, `awaiting-approval`), `start` (nothing paid left) or `reconcile`. A resumed in-flight Meshy entry is priced for its remaining phase. `assertGenerateApprovals` throws `APPROVAL_REQUIRED` before Crew workers spawn. Cancelled generate jobs are resumable; cancelled plan jobs are final.
- **Pairing and job restore.** The companion stores the token and job ids in `localStorage`, validates through `GET /api/session` (which also returns a server-session id), and tolerates a single 401. `ResumeCard` lists resumable jobs; dismissing only hides a job on that device.
- **GLB optimization.** `generation/optimizeGlb.ts` (dedup/prune, 2048 px JPEG textures, meshopt simplifier, 30 MB target) runs on downloads over 50 MB. `recover` (`generation/recover.ts`) re-downloads finished Meshy tasks whose GLB was rejected and optimizes them, with no submission and no credits; `package` rebuilds the experience package deterministically.
- **Conversation authorization.** Runtime access is `conversation.enabled` + `enabledPages` + remaining `maxConversationTtsCharacters` (and turn caps). `approved` and `approvals.conversation` gate only greeting and fallback pregeneration and are revoked after each run. Refusals return clear messages and are logged as code and status only. CLI: `conversation --book <id> --page <id> (--enable | --disable)`.

## Addendum: no approval screen, Crew only
- The approval screen is gone. After the plan phase `JobManager` calls `grantApprovals` (`jobs/pipeline.ts`), which re-prices from the ledger, enforces `AUTO_APPROVAL_CEILING` (`packages/shared/src/jobs.ts`; over it the job fails with `COST_CEILING_EXCEEDED` and nothing is spent), writes `run.json` budgets (already spent + estimate x 1.5) and approvals, then starts the generate phase. Retry and legacy `awaiting-approval` jobs go through the same path. The cost report remains informational. The `approve` route and CLI command stay for development only.
- Kiro Crew is the only user-facing mode. `mode: "direct"` and `fallback-direct` are refused unless `WONDERPAGES_ALLOW_DIRECT=1`; a Crew failure fails the job (retryable), it never switches to Direct.
