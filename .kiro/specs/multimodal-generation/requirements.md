# Requirements Document

## Introduction

This spec adds application-triggered multimodal generation to WonderPages XR. A validated `ScenePlan` (from the existing `analyzeStory` and `planScene` services) already lists every 3D asset and sound a page needs, with generation prompts. This feature turns those requirements into a cached, validated experience package that the XR runtime can load, and uses Kiro Crew to coordinate the work.

Four specialized Kiro custom agents take part: the existing `storybook-analyst` and `scene-architect`, and two new ones, `asset-generator` (3D models through the Meshy MCP server) and `sound-designer` (sound effects through ElevenLabs). All existing inference, validation and compilation stays in the TypeScript services; the new agents and Crew add tool execution and orchestration, not a second copy of the planning logic.

Kiro Crew v0.14.0 is installed and has been shown to run headless with JSON results, transcript extraction, and Conductor dispatch of two workers. Two capabilities are NOT yet verified and must not be assumed: unattended Conductor authorization (dispatch without a manual dashboard approval), and running our own custom agents as Crew workers. The design therefore starts with an investigation and keeps a direct (non-Crew) execution path that produces the same package.

### Out of Scope

- XR activity handlers (placement snapping, sound playback UI, spelling, See & Speak), OCR, speech recognition, the companion app and Supabase.
- Changes to the Storybook Analyst or Scene Architect contracts, validators or compilers.
- New property-based test generators.
- Publishing generated assets publicly (redistribution rights must be checked first).

## Glossary

- **Page_Run**: One end-to-end generation of an experience package for one scanned page (one `ScenePlan`).
- **Requirement_Key**: A stable identifier for one asset or sound requirement, derived from the book id plus a hash of the requirement's generation inputs (source/prompt and height for assets; prompt and duration for sounds).
- **Generation_Ledger**: The local, file-based record of every requirement's status, attempts, provider task ids, costs and resulting artifact. The authoritative source for caching and duplicate prevention.
- **Crew_Adapter**: TypeScript code that starts Kiro Crew runs headless through the local gateway, without a shell, and parses their structured results.
- **Direct_Mode**: Running the same steps without Crew (TypeScript services and `kiro-cli` agent invocations only).
- **Crew_Mode**: Running the steps as Crew work items dispatched by the Conductor.
- **Budget**: Explicit per-Page_Run limits on Meshy credits, ElevenLabs usage and Kiro credits.
- **Experience_Package**: A folder containing the compiled `ScenePlan`, an asset manifest, a sound manifest, the GLB and audio files, and a run report.
- **Artifact_Validator**: Pure checks that a downloaded GLB or audio file is safe and usable before it enters the cache.

## Requirements

### Requirement 1: Crew Integration Investigation

**User Story:** As a developer, I want to know which Crew capabilities actually work before building on them, so that the pipeline does not depend on unverified behaviour.

#### Acceptance Criteria

1. BEFORE any Crew-dependent code is written, THE team SHALL record, in the design document, verified answers for: how a headless run is started and its result read through the local gateway; how worker artifacts are handed back; whether our custom agents can run as Crew workers; whether a Conductor dispatch can be approved for a run without the dashboard and without blanket tool approval; how credit budgets and timeouts are set; and how work-ledger items and dependencies are created and read.
2. WHERE a capability cannot be verified, THE design SHALL record it as unsupported and SHALL route that step through Direct_Mode.
3. THE investigation SHALL use credit-free commands where possible, and SHALL make any inference call only with explicit user approval.

### Requirement 2: Generation Contracts

**User Story:** As a developer, I want typed contracts for requirements, ledger entries, manifests and packages, so that every component agrees on the data.

#### Acceptance Criteria

1. THE shared package SHALL define types only (no runtime dependencies) for Requirement_Key, Generation_Ledger entries, the asset manifest (extending the existing `AssetManifest` with file hash, size and provider task ids), a sound manifest, Budget, and Experience_Package.
2. THE asset manifest SHALL remain assignable to the existing `AssetManifest` used by `toSceneGraph`.

### Requirement 3: Asset Generator

**User Story:** As a developer, I want every asset requirement in a ScenePlan turned into a validated GLB, so that the runtime can render the page.

#### Acceptance Criteria

1. THE Asset Generator SHALL take its inputs only from a validated `ScenePlan`'s `assetRequirements`; it SHALL NOT invent or rewrite generation prompts.
2. FOR each `generate` asset requirement, THE Asset Generator SHALL create a Meshy preview, refine it with texture, wait for completion and download the GLB, using the Meshy MCP server.
3. `procedural` asset requirements SHALL NOT be sent to Meshy.
4. THE Asset Generator SHALL generate each Requirement_Key at most once per book; repeated entity instances and sentences SHALL reuse that one asset.
5. THE Asset Generator SHALL record each provider task id in the Generation_Ledger as soon as the task is submitted, and on resume SHALL poll the recorded task instead of submitting a new one.
6. IF the estimated Meshy cost of the remaining requirements exceeds the Budget, OR the Meshy balance (checked with the free balance tool) is lower than the estimate, THEN THE run SHALL stop before submitting and report the shortfall.
7. Paid Meshy MCP tools SHALL be called only by the TypeScript generation step, after its ledger and Budget checks; the `asset-generator` agent SHALL be allowed only to run that step for its requirement, with no other tools and no blanket approval.

### Requirement 4: Sound Designer

**User Story:** As a developer, I want the page's sound requirement turned into a validated audio file, so that Listen & Identify can play it.

#### Acceptance Criteria

1. THE Sound Designer SHALL take its inputs only from a validated `ScenePlan`'s `soundRequirements`, using each requirement's prompt and duration unchanged.
2. THE Sound Designer SHALL generate each sound with the ElevenLabs sound-effects API, at most once per Requirement_Key.
3. THE ElevenLabs API key SHALL be read from the gitignored `.env` (or an exported variable) by code outside any agent prompt, and SHALL NOT appear in prompts, transcripts, logs, ledgers or committed files.
4. IF a page has more sound requirements than the planning guideline allows (one per page), THEN THE run SHALL report a warning and generate only within the Budget.

### Requirement 5: Artifact Validation

**User Story:** As a developer, I want downloaded files checked before use, so that a broken or unsafe file never reaches the headset.

#### Acceptance Criteria

1. THE Artifact_Validator SHALL accept a GLB only if it is a glTF 2.0 binary with a consistent declared length, has at least one mesh, embeds its buffers and images (no external URIs), declares no required extensions, and is within a configured size limit.
2. THE Artifact_Validator SHALL accept audio only if its format is a supported container (MP3 or WAV, checked by file header), it is within a size limit, and its duration (when it can be read from the header) is within the requirement's duration plus a tolerance.
3. A file that fails validation SHALL be recorded as a failed attempt and SHALL NOT be cached.

### Requirement 6: Cache, Ledger and Bounded Retry

**User Story:** As a developer, I want generation to be resumable and never wasteful, so that a failure does not repeat paid work.

#### Acceptance Criteria

1. THE Generation_Ledger SHALL record, per Requirement_Key: status (`pending`, `reserved`, `submitting`, `submitted`, `succeeded`, `failed`, `ambiguous`, `skipped`), attempts, budget reservation, provider task ids, cost, timestamps, and for successes the cached file path and SHA-256 hash.
2. A requirement whose Requirement_Key is already `succeeded` with a cached file whose hash matches SHALL be reused without any provider call.
3. A retry SHALL run only for requirements in `failed` status, and only while attempts are below an explicit maximum (default 2 attempts in total).
4. THE ledger and cache SHALL live in a gitignored folder.
5. EVERY ledger change SHALL be made under an exclusive lock with an atomic write, so concurrent workers cannot lose updates or double-reserve budget.
6. A paid call SHALL be made only after its estimated cost is reserved in the ledger within the Budget, and SHALL be preceded by writing the `submitting` status.
7. IF a submission's outcome is unknown (interrupted between `submitting` and a recorded provider task id), THEN THE entry SHALL become `ambiguous` and SHALL NOT be retried automatically; it is resolved only by an explicit reconciliation step.

### Requirement 7: Crew Orchestration Adapter

**User Story:** As a developer, I want Crew to coordinate the page's work, so that independent generation steps run as tracked workers with dependencies.

#### Acceptance Criteria

1. THE Crew_Adapter SHALL start runs through the local gateway as a subprocess without a shell, with arguments as an array, and SHALL parse the run's structured JSON result.
2. THE Crew_Adapter SHALL map outcomes to structured errors, including a distinct error when a run stops because approval is required (observed exit code 3), and SHALL never throw for a specified failure.
3. THE Crew_Adapter SHALL apply a timeout and a Kiro credit Budget to every run, and SHALL run at most two agents concurrently.
4. IN Crew_Mode, the page's work SHALL be represented as Conductor work items with dependencies: analysis, then planning, then one item per unique asset or sound requirement, then packaging.
5. Worker results SHALL be accepted only after the TypeScript layer validates them (ledger entry, artifact validation); a worker's own claim of success SHALL NOT be trusted alone.
6. THE default configuration SHALL NOT grant unrestricted tool approval.

### Requirement 8: Experience Package

**User Story:** As an XR developer, I want one folder per page with everything the runtime needs, so that I can load a generated page without extra steps.

#### Acceptance Criteria

1. THE pipeline SHALL produce an Experience_Package containing the compiled `ScenePlan`, the asset manifest, the sound manifest, the referenced GLB and audio files, and a run report (mode, durations, Kiro credits, Meshy credits, ElevenLabs usage, per-requirement status).
2. EVERY asset id and sound id referenced by the `ScenePlan` SHALL either resolve to a validated file in the package or be listed in the report as missing with a reason.
3. `toSceneGraph` SHALL produce a SceneGraph for every sentence of the packaged plan without missing-manifest warnings when all requirements succeeded.

### Requirement 9: Live Validation

**User Story:** As the team, I want real evidence that generation works, so that the hackathon submission reflects actual results.

#### Acceptance Criteria

1. WITH explicit user approval, THE team SHALL run Direct_Mode generation from the existing live `farm-scene-plan.json`, and SHALL record the assets, sound, provider task ids, Meshy credits, ElevenLabs usage and durations.
2. WITH explicit user approval, THE team SHALL then run the complete four-agent workflow in Crew_Mode (or the largest part of it that Requirement 1 verified), and SHALL record worker results, transcripts' key evidence and credits.
3. THE recorded evidence SHALL contain no credentials, absolute user paths or session identifiers.
4. No paid generation call SHALL be made without explicit approval of that call or batch.
