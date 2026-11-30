# Implementation Plan: xr-runtime-foundation

## Overview

Establish the minimum viable IWSDK ECS application for WonderPages XR. The plan scaffolds the TypeScript monorepo, boots a WebXR AR session on Meta Quest 3S, integrates IWSDK hand-tracking interactions, provides a GLB loader with shared resource caching and reference-counted disposal, assigns stable slug-derived entity IDs, and delivers a single object-identification challenge mechanic. OCR, Meshy, speech, Supabase, the companion app, and agent orchestration are out of scope.

## Tasks

- [x] 1. Scaffold monorepo and `packages/shared` types
  - Create root `package.json` with workspaces pointing to `apps/*`, `packages/*`, and `services/*`
  - Create root `tsconfig.json` with `composite: true` and `paths` for workspace packages
  - Create `apps/xr-runtime/`, `packages/shared/`, `packages/generation-engine/` (stub), `packages/xr-behaviors/` (stub), and `services/backend/` (stub) with minimal `package.json` and `tsconfig.json` per package
  - In `packages/shared/src/index.ts` export `SceneGraph`, `SceneEntity`, `SessionState`, `VocabularyEntry`, `Vector3Like`, and `EulerLike` exactly as defined in the design
  - Create `docs/hackathon/kiro-usage-log.md` with the four sections: IDE, CLI V3, Crew, MCP; add an entry recording this spec authoring session
  - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 7.1, 7.2_

- [x] 2. Bootstrap IWSDK world and XR application shell
  - Install `@iwsdk/core` v1.1.0 and `@iwsdk/vite-plugin-dev` into `apps/xr-runtime`; configure `vite.config.ts` with the `iwsdkDev` plugin (HTTPS + IWER emulation). Note: `iwsdk.config.json` and `virtual:iwsdk-project` do not exist in v1.1.0.
  - Configure XR mode and features via `WorldOptions` passed directly to `World.create()`: `sessionMode: SessionMode.ImmersiveAR`, `referenceSpace: ReferenceSpaceType.LocalFloor`, `xr.features.handTracking: true`, `features.grabbing: true`
  - Write `apps/xr-runtime/src/index.ts`: check `navigator.xr?.isSessionSupported('immersive-ar')`; on false/absent render `<div id="xr-error">` and exit; on true call `World.create(container, worldOptions)` and register `InteractionSystem` (priority 0), `ChallengeSystem` (priority 1), `PerformanceSystem` (priority 2)
  - Set renderer `background` to `null` and ensure no opaque framebuffer clear so passthrough is visible
  - Add a top-level catch on `World.create` that renders a human-readable error element
  - _Requirements: 2.1, 2.2, 2.3, 2.4, 3.1, 3.3_

- [x] 3. Implement `EntityRegistry`
  - Create `apps/xr-runtime/src/EntityRegistry.ts`
  - Maintain `activationRecord: Map<originalSlug, assignedId>` (permanent) and `activeKeys: Set<string>` (live)
  - Implement `resolve(slug)`: sanitize to lowercase kebab-case; look up in `activationRecord` first (return existing ID if found); derive candidate from canonical key; if candidate is taken in `activeKeys` by a different original slug, append `-2`, `-3`, … until free; store in `activationRecord` and `activeKeys`; return assigned ID
  - Implement `deactivate(slug)`: remove assigned ID from `activeKeys` (leave `activationRecord` intact)
  - Implement `activate(slug)`: re-add existing assigned ID to `activeKeys`
  - Implement `activeIds()`: return `ReadonlySet<string>` derived from `activeKeys`
  - _Requirements: 5.1, 5.2, 5.3, 5.4, 5.5_

- [x] 4. Unit tests for `EntityRegistry`
  - [x] 4.1 Write unit tests for `EntityRegistry`
    - `resolve` returns a non-empty string for any slug
    - `resolve` returns the same value on repeated calls with the same slug
    - `deactivate` + `activate` round-trip preserves the assigned ID
    - `activeIds()` reflects only currently activated slugs
    - Two simultaneously active objects with distinct slugs that sanitize identically receive distinct IDs (the second gets `-2`)
    - _Requirements: 5.1, 5.2, 5.3, 5.4, 5.5_

- [x] 5. Property-based tests for `EntityRegistry` (P1–P4, P13)
  - [x] 5.1 Write PBT for P1 — Entity ID uniqueness invariant
    - **Property 1: Entity ID uniqueness invariant**
    - Arbitrary arrays of distinct slugs → `new Set(resolvedIds).size === slugs.length`
    - 100+ iterations; tag `// Feature: xr-runtime-foundation, Property 1: Entity ID uniqueness invariant`
    - **Validates: Requirements 5.2**
  - [x] 5.2 Write PBT for P2 — Entity ID slug-derivation determinism
    - **Property 2: Entity ID slug-derivation determinism**
    - Arbitrary slug string → `resolve(slug) === resolve(slug)` on N repeated calls
    - 100+ iterations; tag `// Feature: xr-runtime-foundation, Property 2: Entity ID slug-derivation determinism`
    - **Validates: Requirements 5.4**
  - [x] 5.3 Write PBT for P3 — Entity ID stability round-trip
    - **Property 3: Entity ID stability round-trip**
    - Arbitrary slug → `resolve(slug)` before equals `resolve(slug)` after `deactivate` + `activate` cycle
    - 100+ iterations; tag `// Feature: xr-runtime-foundation, Property 3: Entity ID stability round-trip`
    - **Validates: Requirements 5.3**
  - [x] 5.4 Write PBT for P4 — Entity ID render-frame idempotence
    - **Property 4: Entity ID render-frame idempotence**
    - Arbitrary slug + N (1–500): `entityId` returned by `resolve` is unchanged after N simulated no-op frame ticks
    - 100+ iterations; tag `// Feature: xr-runtime-foundation, Property 4: Entity ID render-frame idempotence`
    - **Validates: Requirements 5.5**
  - [x] 5.5 Write PBT for P13 — Collision-safe entity ID assignment
    - **Property 13: Collision-safe entity ID assignment**
    - Arbitrary pairs of distinct slugs that sanitize to the same kebab-case key → assigned IDs are distinct when both simultaneously active; re-activating the first slug after deactivation returns the original base key (no suffix change)
    - 100+ iterations; tag `// Feature: xr-runtime-foundation, Property 13: Collision-safe entity ID assignment`
    - **Validates: Requirements 5.2, 5.4**

- [x] 6. Implement `GlbLoader`
  - Create `apps/xr-runtime/src/GlbLoader.ts`
  - Maintain `cache: Map<resolvedUrl, { gltf: GLTF; refCount: number }>` and `inflight: Map<resolvedUrl, Promise<GLTF>>`
  - `load(relativeUrl)`: resolve URL against `import.meta.env.VITE_ASSET_BASE_URL`; check cache (return new instance); check inflight (await existing promise, return new instance); else store new fetch promise in inflight before awaiting; on success move to cache, remove from inflight, return instance with opaque `instanceId: symbol`; on error remove from inflight, return `LoadError { url, reason }` without touching the scene
  - `dispose(instanceId)`: decrement `refCount`; when it reaches zero dispose all shared geometries, materials, and textures via Three.js `.dispose()` and delete the cache entry
  - Expose `loading: boolean` — true from start of `load()` call until asset is added to scene or error returned
  - _Requirements: 4.1, 4.2, 4.3, 4.4, 4.5, 4.6, 4.7_

- [x] 7. Unit tests for `GlbLoader`
  - [x] 7.1 Write unit tests for `GlbLoader`
    - `loading` is `true` during fetch and `false` after completion
    - Returns `LoadError` and leaves scene unchanged when fetch fails
    - Returns `LoadError` and leaves scene unchanged when `GLTFLoader.loadAsync` rejects
    - Prepends `VITE_ASSET_BASE_URL` to relative URLs
    - Calling `load` twice for the same URL while the first is in-flight results in a single network request
    - _Requirements: 4.1, 4.3, 4.4, 4.6, 4.7_

- [x] 8. Property-based tests for `GlbLoader` (P8–P11)
  - [x] 8.1 Write PBT for P8 — GLB cache hit / no duplicate fetches
    - **Property 8: GLB cache hit — no duplicate network requests**
    - Arbitrary URL + N (2–20) concurrent `load` calls → fetch mock called exactly once, including concurrent pre-completion requests
    - 100+ iterations; tag `// Feature: xr-runtime-foundation, Property 8: GLB cache hit — no duplicate network requests`
    - **Validates: Requirements 4.7**
  - [x] 8.2 Write PBT for P9 — GLB instance independence
    - **Property 9: GLB instance independence**
    - Arbitrary URL + N (2–10) `load` calls → all returned `Object3D` instances are distinct object references
    - 100+ iterations; tag `// Feature: xr-runtime-foundation, Property 9: GLB instance independence`
    - **Validates: Requirements 4.2**
  - [x] 8.3 Write PBT for P10 — GLB load error leaves scene unchanged
    - **Property 10: GLB load error leaves scene unchanged**
    - Any URL whose mock rejects → `scene.children.length` after failed load equals `scene.children.length` before
    - 100+ iterations; tag `// Feature: xr-runtime-foundation, Property 10: GLB load error leaves scene unchanged`
    - **Validates: Requirements 4.4**
  - [x] 8.4 Write PBT for P11 — GLB reference-counted disposal
    - **Property 11: GLB reference-counted disposal**
    - Arbitrary N (1–10) instances from same URL → shared GLTF resource not disposed after first N−1 disposals; disposed after Nth
    - 100+ iterations; tag `// Feature: xr-runtime-foundation, Property 11: GLB reference-counted disposal`
    - **Validates: Requirements 4.5**

- [x] 9. Checkpoint — Ensure all tests pass
  - Run `vitest --run` from the workspace root; all `EntityRegistry` and `GlbLoader` unit and property-based tests must pass. Ask the user if any test failures need clarification before continuing.

- [x] 10. Implement `EntityIdTag` ECS component
  - Create `apps/xr-runtime/src/components/EntityIdTag.ts`
  - Use `createComponent({ value: Types.String })` from `@iwsdk/core`
  - Export the component for use by `InteractionSystem`, `ChallengeSystem`, and the bootstrap
  - _Requirements: 5.1_

- [x] 11. Implement `PerformanceSystem`
  - [x] 11.1 Implement `PerformanceSystem` class
    - Create `apps/xr-runtime/src/systems/PerformanceSystem.ts`
    - Extend `createSystem({})` with no queries
    - In `update(delta, _time)`: compute `fps = 1 / delta` (delta is seconds per IWSDK convention); track `slowFrameStart: number | null`; if `fps < 36` start or continue the slow-frame window; `console.warn` once after 200 ms sustained sub-36-fps wall-clock time, then reset `slowFrameStart` to avoid flooding
    - _Requirements: 2.5_
  - [x] 11.2 Write unit tests for `PerformanceSystem`
    - `console.warn` fires only after 200 ms of sub-36-fps frames, not before
    - `console.warn` fires at most once per drop event (resets after firing)
    - No warning when fps stays at or above 36
    - _Requirements: 2.5_

- [x] 12. Implement `InteractionSystem`
  - [x] 12.1 Implement `InteractionSystem` class
    - Create `apps/xr-runtime/src/systems/InteractionSystem.ts`
    - Define ECS query `poked` requiring `[Transform, PokeInteractable, Pressed]` and `grabbed` requiring `[Transform, OneHandGrabbable]`
    - In `init()` subscribe `poked.qualify` → read `EntityIdTag.value`, emit `world.emit('interaction', { entityId, type: 'poke' })` (gated by `trackingLost` flag)
    - In `init()` subscribe `grabbed.qualify` → read `EntityIdTag.value`, emit `world.emit('interaction', { entityId, type: 'grab' })` (gated by `trackingLost` flag)
    - Register a `world.onXRFrame` callback: check joint pose availability; set module-level `trackingLost = true` when poses absent; set `trackingLost = false` and log "tracking restored" when poses return; log "tracking lost" on transition to lost
    - On `hand-tracking` feature unavailable: catch the missing feature error, `console.warn`, set `handTrackingEnabled = false`, skip all interaction setup
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 8.3, 8.4_
  - [x] 12.2 Write unit tests for `InteractionSystem`
    - `qualify` subscription fires exactly once when `Pressed` tag is first applied to a poke entity
    - `qualify` subscription fires exactly once at grab start for a grab entity
    - Interaction events are suppressed while `trackingLost` is true
    - Interaction events resume after `trackingLost` is cleared
    - `console.warn` and `handTrackingEnabled = false` when hand-tracking feature is unavailable
    - _Requirements: 3.2, 3.4, 3.5, 3.6, 8.3, 8.4_

- [x] 13. Property-based test for `InteractionSystem` (P12)
  - [x] 13.1 Write PBT for P12 — Interaction deduplication
    - **Property 12: Interaction deduplication**
    - Arbitrary entity + N (1–50) simulated frame ticks with `Pressed` tag held → exactly 1 `interaction` event of type `poke` emitted total
    - Repeat with continuous grab: N frames with `OneHandGrabbable` component present → exactly 1 `interaction` event of type `grab`
    - 100+ iterations; tag `// Feature: xr-runtime-foundation, Property 12: Interaction deduplication`
    - **Validates: Requirements 3.2, 3.4, 3.6**

- [x] 14. Implement `ChallengeSystem`
  - [x] 14.1 Implement `ChallengeSystem` class
    - Create `apps/xr-runtime/src/systems/ChallengeSystem.ts`
    - Internal state: `{ status: ChallengeState; targetId: string | null; emitted: boolean; attempts: ChallengeAttempt[] }`
    - `startChallenge(targetId)`: transition `idle → active` or `succeeded → active`; reset `emitted = false`; display prompt label; clear previous attempts list
    - On receiving `world.on('interaction', …)` while `status === 'active'`: if `entityId === targetId` and `!emitted` → emit exactly one `SuccessEvent({ entityId, interactionType, timestamp: Date.now() })`, set `emitted = true`, transition to `succeeded`; if `entityId !== targetId` → push `ChallengeAttempt` to log, trigger brief colour-pulse visual on the touched object
    - `requestHint()`: no-op unless `status === 'active'`; apply time-limited glow/particle cue to target entity, remove after configurable duration (default 2 s)
    - Export `ChallengeState`, `SuccessEvent`, `ChallengeAttempt` types from this module
    - _Requirements: 6.1, 6.2, 6.3, 6.4, 6.5, 6.6, 6.7_
  - [x] 14.2 Write unit tests for `ChallengeSystem`
    - `startChallenge` transitions `idle → active`
    - `startChallenge` transitions `succeeded → active`
    - `requestHint` is a no-op outside `active` state (does not throw, does not apply cue)
    - Matching interaction while `succeeded` does not emit another `SuccessEvent`
    - Non-target interaction records a `ChallengeAttempt` with correct `entityId` and timestamp
    - _Requirements: 6.1, 6.2, 6.3, 6.4, 6.5, 6.6, 6.7_

- [x] 15. Property-based tests for `ChallengeSystem` (P5–P7)
  - [x] 15.1 Write PBT for P5 — Challenge single-emission invariant
    - **Property 5: Challenge single-emission invariant**
    - Arbitrary target `entityId` + N (1–50) matching interactions → `SuccessEvent` count === 1 (never 0 on first, never >1 on subsequent)
    - 100+ iterations; tag `// Feature: xr-runtime-foundation, Property 5: Challenge single-emission invariant`
    - **Validates: Requirements 6.3, 6.4**
  - [x] 15.2 Write PBT for P6 — Non-target interaction isolation
    - **Property 6: Non-target interaction isolation**
    - Arbitrary target + N non-target `entityId`s with arbitrary interaction counts → `SuccessEvent` count === 0
    - 100+ iterations; tag `// Feature: xr-runtime-foundation, Property 6: Non-target interaction isolation`
    - **Validates: Requirements 6.5**
  - [x] 15.3 Write PBT for P7 — Challenge attempt recording completeness
    - **Property 7: Challenge attempt recording completeness**
    - Arbitrary N (0–50) non-target interactions → `attempts.length === N` after all interactions complete
    - 100+ iterations; tag `// Feature: xr-runtime-foundation, Property 7: Challenge attempt recording completeness`
    - **Validates: Requirements 6.6**

- [x] 16. Wire systems, registry, and loader into the XR application
  - [x] 16.1 Implement scene wiring in `index.ts`
    - In `apps/xr-runtime/src/index.ts`, import and instantiate `EntityRegistry` as a module-level singleton
    - For each `SceneEntity` received (use a hard-coded test scene for this milestone): call `EntityRegistry.resolve(entity.slug)` to obtain `entityId`; call `GlbLoader.load(entity.assetUrl)` to get a `THREE.Object3D` instance; set `EntityIdTag` on the ECS entity; add `PokeInteractable` or `OneHandGrabbable` per `entity.interactionType`; position the object per `entity.position`, `entity.rotation`, `entity.scale`
    - Confirm `InteractionSystem` and `ChallengeSystem` receive events correctly by calling `startChallenge` with the first entity's `entityId` after scene load
    - _Requirements: 2.1, 3.2, 3.3, 5.1, 6.1_
  - [x] 16.2 Write integration smoke tests for the wired scene
    - Verify that after loading the test scene, all entities have distinct `entityId` values (no duplicates)
    - Verify that simulating a poke on the target entity causes `ChallengeSystem` to transition to `succeeded`
    - _Requirements: 5.2, 6.3_

- [ ] 17. Passthrough and performance smoke tests
  - [ ] 17.1 Write unit tests for passthrough rendering
    - Assert renderer `background` is `null` after `World.create` (no opaque clear)
    - Assert the error element is rendered when `isSessionSupported('immersive-ar')` returns false
    - _Requirements: 2.3, 2.4_

- [ ] 18. Final checkpoint — Ensure all tests pass
  - Run `vitest --run` from the workspace root; every unit and property-based test must pass. Confirm the monorepo builds cleanly with `tsc --build`. Ask the user if any issues arise.

## Notes

- All 13 correctness properties (P1–P13) are implemented as **required** tasks — none is marked optional. Property tests are grouped with their parent implementation tasks but are listed as separate sub-tasks for traceability.
- Unit test sub-tasks (4.1, 7.1, 11.1, 12.1, 14.1, 16.1, 17.1) are also required (no `*` suffix) because interaction correctness is safety-critical for the child-facing experience.
- Each property test file must carry the tag comment `// Feature: xr-runtime-foundation, Property N: <title>` and run a minimum of 100 fast-check iterations.
- IWER desktop emulation and on-device Quest 3S testing (Requirements 8.1, 8.2) are verified by running the Vite dev server manually — they are not automated tasks.
- `VITE_ASSET_BASE_URL` must be set in a `.env.local` file (not committed) pointing to a local asset directory for IWER testing.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1"] },
    { "id": 1, "tasks": ["2"] },
    { "id": 2, "tasks": ["3", "6"] },
    { "id": 3, "tasks": ["4.1", "7.1"] },
    { "id": 4, "tasks": ["5.1", "5.2", "5.3", "5.4", "5.5", "8.1", "8.2", "8.3", "8.4"] },
    { "id": 5, "tasks": ["9"] },
    { "id": 6, "tasks": ["10", "11.1"] },
    { "id": 7, "tasks": ["11.2", "12.1"] },
    { "id": 8, "tasks": ["12.2", "13.1"] },
    { "id": 9, "tasks": ["14.1"] },
    { "id": 10, "tasks": ["14.2", "15.1", "15.2", "15.3"] },
    { "id": 11, "tasks": ["16.1"] },
    { "id": 12, "tasks": ["16.2", "17.1"] },
    { "id": 13, "tasks": ["18"] }
  ]
}
```
