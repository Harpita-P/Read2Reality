# Design Document

## Overview

Spec 5 renders a Spec 4 Experience_Package in the existing IWSDK runtime, one sentence at a time:

1. The backend `Experience_Server` lists packages, returns a resolved package, and serves its GLB and audio files from the gitignored `experiences/` folder.
2. The runtime `Package_Client` fetches and validates the package. `toSceneGraph` (unchanged logic) turns each sentence into a `SceneGraph`.
3. The `SceneDirector` owns the current sentence index. For each sentence it asks a `SentenceStage` to prepare entities (load GLBs, build entities under a `Stage_Root`), then swaps them in with a short scale animation and removes the old ones.
4. A `SoundPlayer` plays sounds from the sound manifest on request.
5. Temporary Test_Controls (poke buttons and `window.__wonderpages`) drive the director until Spec 6 does.

All content comes from the package. The farm page is the live validation example only.

## Key Decisions

| Decision | Choice | Rationale |
|---|---|---|
| Serving approach | A framework-free `createExperienceHandler({ root })` in `services/backend/src/serving/` (node `IncomingMessage`/`ServerResponse`, no new dependency), mounted as a Vite dev middleware in `apps/xr-runtime/vite.config.ts` under `/api/experiences`. | The runtime page is HTTPS with a self-signed cert (required for WebXR). A separate plain-HTTP server on another port would be blocked as mixed content in Quest Browser, and a second HTTPS server would need a second cert exception on the headset. The Vite middleware is same-origin and works through the existing `adb reverse tcp:5173` flow. The handler lives in the backend because `structure.md` assigns asset serving and caching there, and the planned Express/Hono service can mount the same handler later. Hono or Express would add a dependency for four routes. The Vite middleware is dev-only, which matches the current state (no deployed backend). |
| Server-side file allowlist | A file is served only if its name appears in the package's asset or sound manifest, after id and name validation and a `realpath` containment check. | A regex alone does not stop symlinks or unlisted files. The manifest is the contract. |
| Shared validation | `isSafeId`, `isSafeFileRef` and `validateExperiencePackage` are pure functions in `packages/xr-behaviors/src/experience/`, used by both the server and the runtime. | One implementation of the trust-boundary rules. `xr-behaviors` is where validated pure runtime helpers live. The backend gains a dependency on it. |
| Instance data in the scene graph | Add optional `instanceCount` and `footprint` to `SceneEntity` in `packages/shared`, and set them in `toSceneGraph`. | `toSceneGraph` currently drops both, but the plan uses them for the row layout. Optional fields are additive and shared types stay the single source of truth. |
| Stage-local coordinates | All planned positions live under a `Stage_Root` group. The group is moved to the child's head pose; entities are never edited per head pose. | Spec 7 compares placement against `targetRegion`, which is stage-local. Keeping entities stage-local keeps those checks valid. |
| Resource policy | `SceneDirector` retains assets for the current sentence and its neighbors (window of 1); it prepares the next sentence before it removes the old one. | The GLBs are 11-37 MB each. Holding all of a long page could exhaust GPU memory on Quest 3S, while releasing everything on every change forces reloads of shared assets (bat and barn in sentences 2 and 3). `GlbLoader` evicts at refcount zero, so make-before-break ordering keeps shared assets cached. |
| Instance identity | `EntityIdTag.value` is unique per instance (`resolve(slug)` for the first, `resolve("slug#2")` and so on for the rest). The director state maps instance id to slug. | `InteractionSystem` de-duplicates contacts by entity id, so three hens with one id would fire at most one event. Spec 7 matches by slug through the director state. |
| Registry lifecycle | A per-slug lease count in `SentenceStage` decides when to call `registry.deactivate`. | With make-before-break, sentence 3's `bat` is created before sentence 2's `bat` is removed. A plain `deactivate` on removal would deactivate the slug the new sentence uses. |
| Audio | Web Audio (`AudioContext`, decoded buffers, one `GainNode`) created and resumed in the XR session-start handler. | The XR entry click is a user gesture; Quest Browser blocks audio without one. Decoded buffers make replay instant and allow a fast fade-out for the no-overlap rule. Files are small (about 33 KB). |
| Motion | Entrance scale 0 to 1 over 400 ms ease-out, exit 200 ms, no idle animation. `?reducedMotion=1` disables both. | Gentle and predictable for neurodivergent children, and cheap on the render loop. |
| Test scene | The existing `testScene/` stays and remains the default when no `book` parameter is given. | Preserves Specs 1-3 behavior and tests. Only `fitToHeight` and the lighting helper are moved to shared locations. |

## Architecture

```mermaid
flowchart TD
  subgraph Backend[services/backend]
    H[Experience_Server handler] --> FS[(experiences/ - gitignored)]
  end
  subgraph Vite[Vite dev server, HTTPS :5173]
    M[/api/experiences middleware/] --> H
  end
  subgraph Runtime[apps/xr-runtime]
    PC[Package_Client + Package_Validator] -->|fetch same origin| M
    PC --> D[SceneDirector]
    D -->|toSceneGraph per sentence| SS[SentenceStage]
    SS --> GL[GlbLoader cache]
    SS --> ER[EntityRegistry]
    SS --> SR[Stage_Root: head-anchored, stage-local]
    SS --> IS[InteractionSystem / ChallengeSystem]
    D --> SP[Sound_Player]
    TC[Test_Controls] --> D
    S6[Spec 6 speech progression] -.future.-> D
  end
```

Sentence transition (make-before-break):

```mermaid
sequenceDiagram
  participant C as Caller
  participant D as SceneDirector
  participant S as SentenceStage
  C->>D: goTo(i)
  D->>D: bump request token, emit sentence-will-change
  D->>S: prepare(i) (load assets one at a time)
  alt superseded by a newer request
    D->>S: discard(prepared i)
  else still latest
    D->>S: show(prepared i), animate in
    D->>S: remove(previous), animate out
    D->>D: release assets outside window, emit sentence-ready
  end
```

## Components and Interfaces

### Experience_Server (`services/backend/src/serving/experienceServer.ts`)

```ts
export interface ExperienceHandlerOptions { root: string; basePath?: string } // default '/api/experiences'
export function createExperienceHandler(o: ExperienceHandlerOptions):
  (req: IncomingMessage, res: ServerResponse, next?: () => void) => Promise<void>;
```

Routes (GET and HEAD only; anything else gets 405):

| Route | Result |
|---|---|
| `/api/experiences` | `[{ bookId, pageId }]` for packages that pass `validateExperiencePackage` |
| `/api/experiences/:bookId/:pageId` | Resolved_Package JSON: `assets[id].url` becomes `<basePath>/<bookId>/<pageId>/files/assets/<name>`; `procedural:` URLs unchanged |
| `/api/experiences/:bookId/:pageId/files/(assets\|sounds)/:name` | The file; `Content-Type` from extension (`model/gltf-binary`, `audio/mpeg`, `audio/wav`), `Accept-Ranges: bytes`, `ETag` from the manifest sha256, `Cache-Control: no-cache` (revalidate, so a regenerated file is never stale), `Range` support (206) |

Order of checks per request: method, id format (`isSafeId`), decode once and reject a name with a separator, `..`, NUL or a leading `/` or drive letter, manifest allowlist, `realpath` containment inside `<root>/experiences/<book>/<page>/`. Errors are `{ error: { code, message } }` with no filesystem path. The Vite plugin wraps the handler in `configureServer` and calls `next()` for other URLs. `services/backend/package.json` gains an `exports["./serving"]` entry so the Vite config imports only the handler, not the generation module.

### Package_Validator (`packages/xr-behaviors/src/experience/`)

```ts
export function isSafeId(s: string): boolean;                       // /^[a-z0-9][a-z0-9-]{0,63}$/
export function isSafeFileRef(ref: string, dir: 'assets'|'sounds'): boolean; // `${dir}/<name>`, name /^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/, no '..'
export type PackageIssue = { code: PackageIssueCode; path: string; message: string };
export function validateExperiencePackage(input: unknown):
  { ok: true; pkg: ExperiencePackage } | { ok: false; issues: PackageIssue[] };
```

Checks: both schema versions; ids; finite positions, heights greater than 0, `instanceCount` 1 to 6; unique sentence ids; every entity slug has an asset requirement and a manifest entry (or a procedural URL); manifest URLs are safe refs or `procedural:`; every sound requirement has a manifest entry or is reported as a warning (a missing sound is not fatal). Returns issues in bounded number.

### Package_Client and selection (`apps/xr-runtime/src/experience/`)

```ts
export type PackageErrorCode = 'NETWORK' | 'NOT_FOUND' | 'INVALID_PACKAGE' | 'UNSUPPORTED_SCHEMA';
export interface ExperienceClient {
  list(): Promise<{ bookId: string; pageId: string }[]>;
  load(bookId: string, pageId: string): Promise<{ ok: true; pkg: ExperiencePackage } | { ok: false; error: { code: PackageErrorCode; message: string } }>;
}
export function readSelection(search: string): { bookId?: string; pageId?: string; sentence?: number; reducedMotion: boolean; controls: boolean };
```

`load` re-validates the server response with `validateExperiencePackage` (defense in depth, the server is not trusted blindly). URLs are resolved against the page origin. Without `book` and `page`, a small DOM `<select>` list is shown before XR entry; selecting reloads the page with the parameters. Errors are written to a DOM element outside the headset and to the console.

### Placement (`packages/xr-behaviors/src/experience/placement.ts`, pure)

```ts
export interface ComfortZone { minX; maxX; minZ; maxZ; maxHeight: number; minPitchMeters: number }
export function layoutInstances(e: { position: Vector3Like; footprint: { widthMeters: number; depthMeters: number }; instanceCount: number }, zone: ComfortZone): Vector3Like[];
export function computeStagePose(head: { position: Vector3Like; yawRadians: number }, cfg: StagePoseConfig): { origin: Vector3Like; yawRadians: number; surfaceOffsetY: number };
```

Placement strategy:

1. **Stage-local zone.** The zone is the plan's `StageConfig.reachBox` (default x in [-0.7, 0.7], z in [-0.8, -0.3], height at most 1.4 m, imported from generation-engine's `DEFAULT_STAGE_CONFIG` so there is one definition).
2. **Row layout.** For `n` instances, the row is centered on the planned position and spread along x. The planned `footprint.widthMeters` is the width of the whole row, so the pitch is `footprint.widthMeters / n`. The pitch is never below `minPitchMeters` (so instances do not overlap) unless that would push an end instance out of the zone, in which case the pitch shrinks to fit. Each instance is then clamped into the zone. A single instance keeps the planned position (clamped).
3. **Head anchoring.** `Stage_Root` is placed at the head's horizontal position, rotated by the head's yaw projected onto the floor plane (pitch and roll ignored), so the stage is in front of the child wherever they face at session start. The plan's surface height (0.9 m) is replaced by `clamp(headY - 0.45, 0.55, 1.0)` so a short child still reaches it. Recentering recomputes this pose from the current head and leaves entities untouched.
4. **No layout change for activities.** Only instance positions inside a row are adjusted. The planned entity position and `targetRegion` remain the authoritative stage-local coordinates for Spec 7.

### Stage primitives (`apps/xr-runtime/src/stage/`)

- `StageRoot`: a `Group` added to `world.scene`, updated by `recenter(headPose)`. Parent entities with `world.createTransformEntity(object, { parent })` if IWSDK 1.1.0 supports it; otherwise add the object to the group directly. Task 4.3 verifies this against the installed package and records the result.
- `addStageLighting(scene)`: the hemisphere fill and directional key from `addTestSceneLighting`, extracted and re-exported by the test scene.
- `fitToHeight`: moved from `testScene/` to `stage/` (the test scene imports from the new path).
- `proceduralFactory(url)`: parses `procedural:<shape>?color=<hex>`, builds a `Mesh` for `sphere`, `box`, `cone`, `cylinder`, and a rounded box fallback for any other shape, with a `MeshStandardMaterial`. No network.
- `StageMotion`: a small tween list ticked by a system (same pattern as `TestSceneAnimationSystem`), scale only.

### Sentence_Stage (`apps/xr-runtime/src/stage/SentenceStage.ts`)

```ts
export interface PreparedSentence { sentenceId: string; instances: PreparedInstance[]; warnings: string[]; }
export interface SentenceStage {
  prepare(graph: SceneGraph, signal: AbortSignal): Promise<PreparedSentence>; // loads GLBs sequentially, no ECS yet
  show(p: PreparedSentence, opts: { animate: boolean }): ShownSentence;      // creates entities, tags, interactables
  hide(s: ShownSentence, opts: { animate: boolean }): Promise<void>;         // animate out, then destroy
  discard(p: PreparedSentence): void;                                        // release loader instances of a never-shown sentence
}
```

`prepare` loads each distinct URL once at a time with `await` between loads (`setTimeout(0)` yield), then clones the remaining instances from the cached GLB. It uses `fitToHeight` from the template's bounding box, `layoutInstances` for positions, and the manifest yaw. `show` follows `buildTestScene`: `createTransformEntity`, `EntityIdTag`, `PokeInteractable` or `OneHandGrabbable` per `interactionType`, and no interactable for `none`. It takes per-slug leases from `EntityRegistry`. `hide` destroys entities (not `dispose()`), calls `loader.dispose(instanceId)` for each instance and releases leases. A failed load omits that entity and adds a warning.

### SceneDirector (`apps/xr-runtime/src/director/SceneDirector.ts`)

```ts
export type DirectorStatus = 'idle' | 'loading' | 'ready' | 'ended' | 'error';
export interface DirectorState {
  status: DirectorStatus; index: number; count: number;
  sentenceId?: string; text?: string;
  entities: { slug: string; label: string; instanceIds: string[]; interactionType: 'poke'|'grab'|'none' }[];
}
export type NavResult = { ok: true; index: number } | { ok: false; code: 'OUT_OF_RANGE' | 'NOT_LOADED' | 'SUPERSEDED' | 'DISPOSED' };
export interface SceneDirector {
  load(pkg: ExperiencePackage, startIndex?: number): Promise<NavResult>;
  goTo(index: number): Promise<NavResult>;
  next(): Promise<NavResult>;      // at the last sentence: emits 'end-reached', returns ok at the same index
  previous(): Promise<NavResult>;  // at 0: stays, returns ok at 0
  restart(): Promise<NavResult>;   // goTo(0)
  getState(): DirectorState;
  getSentence(): { activities: CompiledActivity[]; soundIds: string[] } | undefined; // unchanged from the plan
  on<E extends keyof DirectorEvents>(event: E, handler: (p: DirectorEvents[E]) => void): () => void;
  dispose(): Promise<void>;
}
export interface DirectorEvents {
  'state-changed': DirectorState;
  'sentence-will-change': { from: number; to: number };
  'sentence-ready': DirectorState;
  'end-reached': { index: number };
  'error': { code: string; message: string; sentenceId?: string };
}
```

Behavior:

- A monotonically increasing request token. Each `goTo` takes a token; after each `await` it checks the token and, if superseded, discards its prepared sentence and returns `SUPERSEDED`. The final request wins and leaves exactly its sentence's entities.
- Prepare-before-hide: the new sentence is prepared (assets loaded) while the old one stays visible and interactive. A loading indicator (soft pulsing dots at the stage center) shows only when preparing takes more than 300 ms.
- Window retention: after a sentence is ready, the director releases prepared-asset holds for sentences outside `[index-1, index+1]` and then prefetches the next sentence's assets in the background (one load at a time, cancelled by any navigation).
- A sentence with zero renderable entities still becomes current (the child sees the neutral "empty" scene) and emits `error` with the warnings for the console.
- Collaborators (`SentenceStage`, `toSceneGraph`, clock) are injected so tests use a fake stage. The director does not import Three.js or IWSDK.

### Sound_Player (`apps/xr-runtime/src/audio/SoundPlayer.ts`)

```ts
export type PlayResult = 'playing' | 'blocked' | 'unavailable';
export interface SoundPlayer {
  unlock(): Promise<void>;                 // create/resume AudioContext; call from the XR session-start handler and the first interaction
  load(manifest: SoundManifest): void;     // records URLs; decodes lazily on first play and caches buffers
  play(soundId: string): Promise<PlayResult>;
  stop(): void;
  setGain(g: number): void;                // clamps to [0,1], default 0.6
  on(event: 'ended' | 'blocked', h: (soundId: string) => void): () => void;
  dispose(): void;
}
```

One active voice. `play` fades the active voice's gain to 0 in at most 50 ms and stops it before starting the next. If the context is `suspended` after `unlock`, `play` returns `blocked`, emits `blocked`, and the next pointer, poke or grab event calls `unlock()` again. A decode or fetch failure marks only that sound `unavailable`. A fake `AudioContext` is injected in tests.

### Test_Controls and status (`apps/xr-runtime/src/ui/`)

`TestControls` builds four poke buttons (previous, restart, next, sound) as small canvas-labelled boxes at the lower right edge of the Comfort_Zone, under `Stage_Root`. They use `PokeInteractable` and are not grabbable. `window.__wonderpages` gains `director`, `next`, `previous`, `restart`, `goTo`, `playSound`, `recenter` (extending the existing hooks). `StatusPanel` draws the loading dots and a neutral message ("Let's get ready!") as a canvas sprite; technical details go to the console and the DOM error element only.

### Bootstrap (`apps/xr-runtime/src/experience/startExperience.ts`)

`index.ts` branches: if `readSelection` yields a book and page, call `startExperience(world, selection)`; if the URL names no package but the `experience=1` flag is present, show the DOM picker; otherwise run the existing `startTestScene`. `startExperience` creates the stage, lighting, `SentenceStage`, `SceneDirector`, `SoundPlayer` (unlocked in the `sessionstart` handler), Test_Controls and the motion system, registers the existing `InteractionSystem`, `ChallengeSystem` and `PerformanceSystem` unchanged, loads the package and calls `director.load`. It never throws.

## Data Models

```ts
// packages/shared additions (optional, additive)
interface SceneEntity { /* existing fields */ instanceCount?: number; footprint?: { widthMeters: number; depthMeters: number } }
```

- `ExperiencePackage`, `GeneratedAssetManifest`, `SoundManifest`, `ScenePlan`: unchanged from `@wonderpages/shared`.
- `Resolved_Package`: an `ExperiencePackage` whose `assets[id].url` and `sounds[id].url` hold same-origin served URLs.
- `DirectorState`, `NavResult`, `PackageIssue`, `ComfortZone`: as above, defined in `xr-behaviors` (placement, validation) and `xr-runtime` (director).

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system-essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

### Property 1: Package validation accepts valid packages and rejects unsafe references

For any generated valid Experience_Package, validating the JSON-serialized and re-parsed package returns ok with an equivalent package; and for any package in which a book id, page id, manifest file reference or served file name is replaced by a string containing a parent-directory segment, a path separator (`/` or `\`), a percent-encoded separator, a NUL character, a leading drive letter or an absolute path, validation returns not ok and `isSafeId` and `isSafeFileRef` return false.

**Validates: Requirements 1.4, 1.5, 2.3, 2.6**

### Property 2: Placement stays inside the comfort zone

For any planned entity position, footprint, `instanceCount` from 1 to 6 and any comfort zone, `layoutInstances` returns exactly `instanceCount` positions, every position lies inside the zone, the positions are ordered along x, and, when the zone is wide enough, neighboring instances are at least `minPitchMeters` apart; and for any head pose, `computeStagePose` returns the head's horizontal position, the head's yaw, and a surface height within the configured range.

**Validates: Requirements 3.2, 4.2, 4.3**

### Property 3: Director index and entity invariants

For any package of 1 to 8 sentences and any sequence of `goTo`, `next`, `previous` and `restart` calls (including out-of-range indexes and overlapping calls with random stage delays), the current index stays between 0 and the sentence count minus 1, an out-of-range `goTo` returns `OUT_OF_RANGE` and leaves the state unchanged, `next` on the last sentence emits `end-reached`, and once all calls settle exactly the planned entities of the final index exist, with none leaked from superseded requests.

**Validates: Requirements 4.7, 5.2, 5.4, 5.5, 5.6, 5.7**

### Property 4: Loader reference counts balance to zero

For any package and any sequence of sentence navigation, each distinct GLB URL has a loader reference count of at least one only while a retained sentence (current or neighbor) uses it, no URL is fetched again while it is held, and after `dispose` every reference count is zero and the loader cache is empty.

**Validates: Requirements 7.1, 7.2, 7.3**

### Property 5: Audio plays at most one sound and clamps gain

For any sequence of `play`, `stop` and `setGain` calls on the Sound_Player with a fake audio context, the number of active voices never exceeds one, the gain is always within 0 to 1, and a `play` for a decoded sound starts a voice from offset 0.

**Validates: Requirements 6.2, 6.3, 6.4**

## Error Handling

| Situation | Behavior |
|---|---|
| Unsafe id or file name | Server: 400, no file read. Validator: `INVALID_PACKAGE` with the offending path. |
| Missing package or file | Server: 404 `{ error: { code } }` without paths. Client: `NOT_FOUND`; page text outside the headset, neutral message in the headset. |
| Invalid or unsupported package | `INVALID_PACKAGE` or `UNSUPPORTED_SCHEMA`; no entity is created. |
| One GLB fails to load or parse | That entity is omitted with a console warning; the sentence still shows. |
| All entities of a sentence fail | The director still advances; the child sees the neutral scene; `error` event and console details. |
| Navigation superseded | The earlier call returns `SUPERSEDED`; its prepared entities are released. |
| Audio blocked | `play` returns `blocked`; the next interaction retries `unlock()`. |
| Audio decode failure | `unavailable` for that sound only. |
| Head pose not available | The stage uses the plan's default origin (user at origin, facing -z) until a pose arrives. |
| Load slower than 300 ms | Loading dots appear; the previous sentence stays interactive. |

## Testing Strategy

Property-based testing applies to the pure logic: validation, placement, director sequencing, loader reference accounting and the single-voice audio rule. It does not apply to rendering, passthrough, lighting, hand interaction or Quest Browser audio rules; those use example tests with fakes and the physical Quest validation.

- **Property tests (fast-check, at least 100 runs each, one test per property, tagged `Feature: dynamic-xr-scene-integration, Property N: ...`):** the five properties above. `xr-behaviors` tests live in `packages/xr-behaviors/test/`; runtime tests are co-located in `apps/xr-runtime/src/`.
- **Unit tests:** the Experience_Server (list, resolved URLs, 206 range, 400/404/405 cases, symlink escape using a temp folder, never the real farm package), the Package_Client with a fake `fetch`, `proceduralFactory`, `toSceneGraph` with `instanceCount` and `footprint`, `readSelection`, and the `SceneDirector` event order.
- **Integration test:** the existing `testScene.integration.test.ts` pattern with a fake `World` and the fake GLB fetcher: load a small in-memory package, navigate through all sentences, check entity ids, interactables per `interactionType`, and teardown.
- **Regression:** the existing 132+ tests and the three typechecks stay green; the test scene still works.
- **Physical validation:** the Quest checklist in task 10 is the main acceptance gate. IWER emulation (the `iwsdkDev` plugin) is used first for a smoke test of loading and navigation, but it does not verify passthrough, hand tracking quality, audio rules or frame rate.

## Risks

| Risk | Mitigation |
|---|---|
| GLBs are 11-37 MB each; five need roughly 116 MB of download and unknown GPU texture memory. | Sequential loading, window retention, load-time and frame-rate recording in the Quest run. If it is too slow or crashes, record the finding for a generation-side texture reduction follow-up. This spec does not change the files. |
| `createTransformEntity` may not accept a parent in IWSDK 1.1.0. | Task 4.3 checks the installed type declarations; the fallback is adding objects to the `Stage_Root` group, with ECS transform sync verified in the integration test. |
| Meshy models may face an unplanned direction. | The manifest `forwardYawOffsetDegrees` is applied; the Quest run records any model needing a correction as a generation-side defect. |
| Web Speech and other Spec 6 concerns. | Out of scope; the director interface is the only dependency. |
