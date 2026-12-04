# Design Document

## Overview

The `xr-runtime-foundation` milestone delivers the minimum viable IWSDK ECS application for Read2Reality. It establishes the TypeScript monorepo, boots a WebXR AR session on Meta Quest 3S, integrates IWSDK hand-tracking interactions, provides a GLB loader with shared resource caching and reference-counted disposal, assigns stable slug-derived entity IDs to every interactive object, and runs a single object-identification challenge mechanic. Everything else — OCR, Meshy asset generation, speech, Supabase, the companion app, and agent orchestration — is deferred.

The design is built on IWSDK v1.1.0, which uses the **elics** Entity Component System on top of Three.js. All application behaviour lives in ECS Systems. There is no React in `apps/xr-runtime`.

**Key design decisions:**

| Decision | Choice | Rationale |
|---|---|---|
| XR framework | IWSDK v1.1.0 ECS | Official Meta WebXR SDK; built-in hand tracking, grabbing, and IWER emulation |
| State management | ECS tags + typed System queries | Idiomatic IWSDK; avoids custom event buses |
| GLB caching | URL-keyed `Map<string, GLTF>` with reference counts | Prevents duplicate network requests; safe multi-instance disposal |
| Entity IDs | Stable slugs (e.g. `"dragon"`) | Session-stable, human-readable, decoupled from backend asset-cache keys |
| Challenge state | Explicit state enum (`idle`/`active`/`succeeded`) | Simple, testable, no hidden implicit state |
| Testing | Vitest + fast-check | Stack-standard; fast-check covers property-based tests for entity ID and challenge invariants |

---

## Architecture

The runtime has four cooperating layers:

```mermaid
graph TD
    A[index.ts<br/>World.create + system registration] --> B[ECS World]
    B --> C[InteractionSystem<br/>priority 0 — observes Pressed tags]
    B --> D[ChallengeSystem<br/>priority 1 — drives challenge state machine]
    B --> E[PerformanceSystem<br/>priority 2 — frame-time logging]
    F[GlbLoader<br/>standalone module] --> B
    G[EntityRegistry<br/>slug → entityId map] --> C
    G --> D
    H[WorldOptions<br/>sessionMode + handTracking + grabbing] --> A
```

**Layers:**

- **World bootstrap** (`index.ts`) — calls `World.create`, registers application Systems, and handles the `immersive-ar` capability check.
- **GlbLoader** — a standalone TypeScript module (not a System) that owns the URL-keyed GLTF cache and instance reference counts. It is called from Systems or the bootstrap when assets must be placed in the scene.
- **EntityRegistry** — a singleton `Map<slug, entityId>` that derives and stores entity IDs. Because entity IDs are slug-derived, this is a pure deterministic lookup.
- **ECS Systems** — application logic in `update()` hooks. IWSDK-registered systems (input at −4, grabbing at −3) run before application systems.

---

## Components and Interfaces

### `WorldOptions` — XR session configuration

> **v1.1.0 note:** `@iwsdk/core` v1.1.0 removed the `iwsdk.config.json` file and the
> `virtual:iwsdk-project` virtual module. XR session mode and features are now passed
> directly as a `WorldOptions` object to `World.create()`. The design intent is unchanged:
> AR mode, hand tracking, and grabbing are configured in one place and not duplicated.

```ts
// Passed as the second argument to World.create()
const worldOptions = {
  xr: {
    sessionMode: SessionMode.ImmersiveAR,      // immersive-ar
    referenceSpace: ReferenceSpaceType.LocalFloor,
    features: {
      handTracking: true,
    },
    offer: 'once',   // present the Enter AR button once on load
  },
  features: {
    grabbing: true,
  },
};
```

This object is the single source of truth for the WebXR session mode, hand-tracking opt-in,
and grabbing enablement. No other code duplicates these flags.

> **Known UI quirk (Quest 3S, v1.1.0):** The IWSDK-rendered entry button displays "Enter VR"
> regardless of session mode. This is a cosmetic label issue in the SDK and does not affect
> the actual session type, which is confirmed as `immersive-ar` with passthrough active.

---

### `index.ts` — World bootstrap

```ts
// @iwsdk/core v1.1.0 — WorldOptions replaces virtual:iwsdk-project
import { World, SessionMode, ReferenceSpaceType } from '@iwsdk/core';
import { InteractionSystem } from './systems/InteractionSystem';
import { ChallengeSystem } from './systems/ChallengeSystem';
import { PerformanceSystem } from './systems/PerformanceSystem';

const container = document.getElementById('app')!;
const world = await World.create(container, {
  xr: {
    sessionMode: SessionMode.ImmersiveAR,
    referenceSpace: ReferenceSpaceType.LocalFloor,
    features: { handTracking: true },
    offer: 'once',
  },
  features: { grabbing: true },
});

world.registerSystem(InteractionSystem, { priority: 0 });
world.registerSystem(ChallengeSystem,   { priority: 1 });
world.registerSystem(PerformanceSystem, { priority: 2 });
```

**Capability check** — before calling `World.create`, the bootstrap calls `navigator.xr?.isSessionSupported('immersive-ar')`. If the result is `false` or `navigator.xr` is absent, it renders a human-readable error element and exits without entering the IWSDK init path.

---

### `GlbLoader` module

```ts
interface LoadResult {
  instance: THREE.Object3D;
  instanceId: symbol;   // opaque handle used for disposal
}

interface LoadError {
  url: string;
  reason: string;
}

interface GlbLoader {
  load(relativeUrl: string): Promise<LoadResult>;
  dispose(instanceId: symbol): void;
  readonly loading: boolean;   // true while any request is in-flight
}
```

**Cache layout:**

```
cache:    Map<resolvedUrl, { gltf: GLTF; refCount: number }>
inflight: Map<resolvedUrl, Promise<GLTF>>
```

- `load(relativeUrl)` resolves the URL against `VITE_ASSET_BASE_URL`, then follows this lookup order:
  1. **Cache hit** — if `cache` contains the URL, create and return a new instance immediately.
  2. **In-flight** — if `inflight` contains the URL, await the existing promise and create an instance from the result. This prevents duplicate network fetches when two callers request the same URL concurrently before the first fetch completes.
  3. **New fetch** — store a new fetch promise in `inflight` *before* awaiting it. On success, move the GLTF into `cache` and remove from `inflight`. On error, remove from `inflight` and surface a `LoadError`.
- `dispose(instanceId)` decrements the ref count. When it reaches zero the shared GLTF's geometries, materials, and textures are disposed and the entry is removed from `cache`.
- **No active eviction** — cache entries are never proactively removed. An entry stays in `cache` until its ref count reaches zero (all instances disposed), at which point resources are released and the entry is deleted. This is the simplest policy consistent with P8 (no duplicate fetches) and P11 (reference-counted disposal).
- If the fetch or GLTFLoader parse throws, the error is surfaced as `LoadError` and no geometry is added to the scene.
- `loading` is `true` from the moment `load()` is called to the moment the GLTF is added to the scene (or the error is returned).

---

### `EntityRegistry` module

```ts
interface EntityRegistry {
  /** Returns the entityId for a slug, creating it on first call. */
  resolve(slug: string): string;
  /** Returns all entityIds currently registered in the scene. */
  activeIds(): ReadonlySet<string>;
  /** Mark an entity as removed (does not delete the slug→id mapping). */
  deactivate(slug: string): void;
  /** Re-activate a previously deactivated entity (returns same entityId). */
  activate(slug: string): void;
}
```

**Internal maps:**

```
activationRecord: Map<originalSlug, assignedId>   // permanent: slug → its assigned entityId
activeKeys:       Set<assignedId>                  // tracks IDs currently in the scene
```

**ID derivation** — `resolve(slug)` sanitizes the slug to lowercase kebab-case to produce a **canonical key**. ID assignment then follows this rule:

1. If `activationRecord` already has an entry for `originalSlug`, return the previously assigned ID (stability guarantee: same slug always returns the same ID, including any suffix).
2. Otherwise, derive a candidate ID from the canonical key. If the candidate is already occupied in `activeKeys` (a sanitization collision from a *different* original slug), append a numeric suffix: `dragon`, `dragon-2`, `dragon-3`, … until a free candidate is found.
3. Store `originalSlug → assignedId` in `activationRecord` and add the ID to `activeKeys`.

This means two distinct labels that sanitize identically — e.g. "Red Apple" and "red-apple", or "Dragon" and "dragon" — receive distinct IDs (`red-apple` and `red-apple-2`) when both are simultaneously active, satisfying the uniqueness invariant. Re-activating "Dragon" after deactivation always returns `"dragon"`, not `"dragon-2"`, because the activation record is permanent.

Uniqueness within the scene is enforced by the `activate`/`deactivate` lifecycle: `deactivate` removes the ID from `activeKeys` (but not `activationRecord`), and `activate` re-adds it. Two entities with the same original slug cannot be simultaneously active.

---

### `InteractionSystem`

```ts
class InteractionSystem extends createSystem({
  poked:   { required: [Transform, PokeInteractable, Pressed] },
  grabbed: { required: [Transform, OneHandGrabbable] },
}) {
  init() {
    // qualify fires exactly once when an entity *enters* the query —
    // i.e. when Pressed is first applied. This prevents repeated emissions
    // across the N frames that Pressed remains set during continuous contact.
    this.queries.poked.subscribe('qualify', (entity) => {
      const entityId = entity.getComponent(EntityIdTag).value;
      this.world.emit('interaction', { entityId, type: 'poke' });
    });

    // For grab detection, qualify fires when the entity gains a OneHandGrabbable
    // component (GrabSystem creates a handle on grab-begin) and disqualify fires
    // when the component is removed (grab-end). One event per continuous grab.
    this.queries.grabbed.subscribe('qualify', (entity) => {
      const entityId = entity.getComponent(EntityIdTag).value;
      this.world.emit('interaction', { entityId, type: 'grab' });
    });
  }
}
```

`EntityIdTag` is a lightweight ECS component that stores the `entityId: string` on the entity. It is set when the entity is created, before the entity enters the scene.

**Interaction deduplication** — IWSDK's `qualify`/`disqualify` subscription API fires exactly once when an entity enters or leaves a query. By placing both poke and grab detection in `qualify` subscriptions (inside `init()`) rather than iterating queries in `update()`, each continuous contact produces at most one `interaction` event regardless of how many frames the `Pressed` tag or grab component remains applied.

**Tracking-loss handling** — a separate `world.onXRFrame` callback checks whether joint poses are available. When hand data is absent, it sets a module-level `trackingLost: boolean` flag. The `qualify` subscriptions are suppressed while `trackingLost` is true (the guard is checked inside each subscription callback). When poses return, the flag clears and interactions resume automatically.

---

### `ChallengeSystem`

Owns the challenge state machine. Receives `'interaction'` events emitted by `InteractionSystem`.

```ts
type ChallengeState = 'idle' | 'active' | 'succeeded';

interface SuccessEvent {
  entityId: string;
  interactionType: 'poke' | 'grab';
  timestamp: number;
}

interface ChallengeAttempt {
  entityId: string;
  timestamp: number;
}
```

**State transitions:**

```mermaid
stateDiagram-v2
    [*] --> idle
    idle --> active : startChallenge(targetId)
    active --> succeeded : interaction.entityId === targetId\n→ emit SuccessEvent (once)
    active --> active : interaction.entityId !== targetId\n→ record ChallengeAttempt\n→ apply encouraging visual
    succeeded --> active : startChallenge(newTargetId)
```

- `startChallenge(targetId)` transitions `idle → active` or `succeeded → active`. Displays the prompt label. No pre-highlight on the target.
- On a matching interaction in `active` state: emits exactly one `SuccessEvent`, transitions to `succeeded`, and sets an internal `emitted` flag that prevents any further emissions for this challenge instance.
- On a non-matching interaction in `active` state: pushes a `ChallengeAttempt` to an internal log, triggers an encouraging visual effect (brief colour pulse on the touched object), and stays in `active`.
- `requestHint()` applies a time-limited glow/particle cue to the target entity, then removes it after a configurable duration (default 2 s). It is a no-op outside `active` state.

---

### `PerformanceSystem`

IWSDK passes `delta` in seconds to `update()` (following the same convention as Three.js `Clock.getDelta()`). FPS is computed as `1 / delta`.

```ts
class PerformanceSystem extends createSystem({}) {
  private slowFrameStart: number | null = null;

  update(delta: number, _time: number) {
    const fps = 1 / delta;   // delta is in seconds (IWSDK convention)
    if (fps < 36) {
      this.slowFrameStart ??= performance.now();
      if (performance.now() - this.slowFrameStart > 200) {   // 200 ms wall-clock threshold
        console.warn('[Read2Reality] Frame rate below 36 fps for >200 ms');
        this.slowFrameStart = null;   // reset to avoid flooding
      }
    } else {
      this.slowFrameStart = null;
    }
  }
}
```

---

### `packages/shared` types

```ts
// Shared across all packages. No runtime dependencies.

export interface SceneGraph {
  entities: SceneEntity[];
}

export interface SceneEntity {
  slug: string;           // stable semantic identifier → entityId
  label: string;          // human-readable display name
  assetUrl: string;       // relative URL resolved against VITE_ASSET_BASE_URL
  interactionType: 'poke' | 'grab';
  position: Vector3Like;
  rotation: EulerLike;
  scale: number;
}

export interface SessionState {
  sessionId: string;
  bookId: string;
  pageIndex: number;
  startedAt: string;      // ISO 8601
}

export interface VocabularyEntry {
  slug: string;
  label: string;
  seenAt: string[];       // ISO 8601 timestamps
}

export type Vector3Like = { x: number; y: number; z: number };
export type EulerLike   = { x: number; y: number; z: number; order?: string };
```

---

## Data Models

### GLTF cache entry

```ts
interface CacheEntry {
  gltf: GLTF;        // Three.js GLTFLoader output (shared geometries/materials/textures)
  refCount: number;  // number of live instances created from this resource
}
```

### Instance record

```ts
interface InstanceRecord {
  instanceId: symbol;    // opaque handle, returned to caller
  resolvedUrl: string;   // key back into the cache
  object3D: THREE.Object3D;
}
```

### EntityIdTag ECS component

```ts
import { createComponent, Types } from '@iwsdk/core';

export const EntityIdTag = createComponent({
  value: Types.String,
});
```

### EntityRegistry internal maps

```ts
// Permanent record: once a slug is assigned an ID, this never changes.
activationRecord: Map<string, string>   // originalSlug → assignedId

// Tracks which IDs are currently live in the scene.
activeKeys: Set<string>
```

### Challenge internal state

```ts
interface ChallengeInternalState {
  status:   ChallengeState;
  targetId: string | null;
  emitted:  boolean;              // true after SuccessEvent has been fired
  attempts: ChallengeAttempt[];
}
```

---

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system — essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

---

### Property 1: Entity ID uniqueness invariant

*For any* set of Interactive_Objects simultaneously active in the scene, all `entityId` values are distinct — regardless of how many objects are present, the order they were inserted, or the order previous objects were removed. When two distinct original slugs sanitize to the same kebab-case key, the numeric-suffix mechanism in `EntityRegistry` ensures the collision is resolved and both IDs remain distinct.

**Validates: Requirements 5.2**

---

### Property 2: Entity ID slug-derivation determinism

*For any* original slug string, calling `EntityRegistry.resolve(slug)` any number of times always returns the same `entityId` string. The assigned ID — including any numeric suffix appended to resolve a sanitization collision — is recorded permanently in `activationRecord` and never changes after first assignment.

**Validates: Requirements 5.4**

---

### Property 3: Entity ID stability round-trip

*For any* Interactive_Object with a given `entityId`, deactivating it and then re-activating the same logical entity (same slug) produces an object with an identical `entityId`.

**Validates: Requirements 5.3**

---

### Property 4: Entity ID render-frame idempotence

*For any* Interactive_Object present in the scene, running N additional render-loop frames (N ≥ 0) does not alter its `entityId`. The value before and after N frames is identical.

**Validates: Requirements 5.5**

---

### Property 5: Challenge single-emission invariant

*For any* active Challenge with a given target `entityId` and any sequence of matching interactions (N ≥ 1), the total count of `SuccessEvent` emissions is exactly 1 — never 0 on the first interaction, never more than 1 on subsequent interactions.

**Validates: Requirements 6.3, 6.4**

---

### Property 6: Non-target interaction isolation

*For any* active Challenge and any sequence of interactions where every interaction targets an `entityId` that does not equal the Challenge's target, the count of `SuccessEvent` emissions is exactly 0, regardless of interaction count or type.

**Validates: Requirements 6.5**

---

### Property 7: Challenge attempt recording completeness

*For any* active Challenge and any sequence of N non-target interactions, the internal `ChallengeAttempt` log contains exactly N entries after those interactions complete.

**Validates: Requirements 6.6**

---

### Property 8: GLB cache hit — no duplicate network requests

*For any* resolved GLB URL that has been successfully loaded at least once, issuing N additional load requests for the same URL results in exactly 0 additional network fetches. This holds even when the N requests are issued concurrently before the first fetch completes, because the `inflight` map serializes them onto a single shared promise.

**Validates: Requirements 4.7**

---

### Property 9: GLB instance independence

*For any* GLB URL and any N ≥ 2 load requests for that URL, the N resulting `Three.js Object3D` instances are distinct objects (referential inequality) while sharing the same underlying cached `GLTF` resource.

**Validates: Requirements 4.2**

---

### Property 10: GLB load error leaves scene unchanged

*For any* GLB URL whose fetch or parse fails, the scene's child count after the failed load equals its child count before — no partial geometry is inserted.

**Validates: Requirements 4.4**

---

### Property 11: GLB reference-counted disposal

*For any* N instances created from the same GLB URL, the shared GLTF resource (geometries, materials, textures) is NOT disposed after any of the first N−1 disposals, and IS disposed after the Nth disposal.

**Validates: Requirements 4.5**

---

### Property 12: Interaction deduplication

*For any* entity that receives a continuous `Pressed` tag contact lasting N frames (N ≥ 1), the `InteractionSystem` emits exactly 1 `interaction` event — never N. The same holds for a single continuous grab: regardless of how many frames the grab component remains applied, exactly 1 `interaction` event of type `grab` is emitted per grab action. This is enforced by using `qualify` subscriptions in `init()` rather than per-frame iteration in `update()`.

**Validates: Requirements 3.2, 3.4, 3.6**

---

### Property 13: Collision-safe ID assignment

*For any* two distinct original slugs that sanitize to the same lowercase kebab-case key, if both are simultaneously active in the scene, their assigned `entityId` values are distinct. The first slug to be activated receives the base key; subsequent colliding slugs receive the base key with a numeric suffix (`-2`, `-3`, …). Re-activating a slug that was previously deactivated always returns the same assigned ID as before, with no spurious suffix change.

**Validates: Requirements 5.2, 5.4**

---

## Error Handling

| Scenario | Detection | Response |
|---|---|---|
| `immersive-ar` not supported | `navigator.xr?.isSessionSupported` returns false or throws | Render `<div id="xr-error">` with instructional text; halt IWSDK init |
| `hand-tracking` feature unavailable | XRSession feature unavailable at session start | `console.warn`; set `handTrackingEnabled = false`; skip interaction setup |
| Hand tracking lost mid-session | Joint poses absent in `onXRFrame` callback | Set `trackingLost = true`; pause interaction queries; `console.log` "tracking lost" |
| Hand tracking restored | Joint poses present again | Set `trackingLost = false`; resume interaction queries; `console.log` "tracking restored" |
| GLB fetch error | `fetch()` rejects or returns non-OK status | Surface `LoadError { url, reason }`; do not mutate scene |
| GLB parse error | `GLTFLoader.loadAsync()` rejects | Surface `LoadError { url, reason }`; do not mutate scene |
| Frame rate drop | `delta > 1000/36 ms` sustained >200 ms | `console.warn` once per drop event; reset threshold counter |
| `World.create` failure | Promise rejects | Catch at top level; render human-readable error element |

No error state is surfaced to the child. All error responses are either invisible (logging) or developer-facing (error UI on initial load only).

---

## Testing Strategy

### Unit tests (Vitest)

Cover specific examples and edge cases:

- `EntityRegistry.resolve` returns a non-empty string for any input slug.
- `EntityRegistry.resolve` returns the same value on repeated calls with the same slug.
- `EntityRegistry.activate`/`deactivate` lifecycle prevents simultaneous duplicates.
- `GlbLoader` sets `loading = true` during fetch and `false` on completion.
- `GlbLoader` returns `LoadError` and leaves scene unchanged when fetch fails.
- `GlbLoader` prepends `VITE_ASSET_BASE_URL` to relative URLs.
- `ChallengeSystem` transitions `idle → active` on `startChallenge`.
- `ChallengeSystem` transitions `succeeded → active` on a second `startChallenge`.
- `ChallengeSystem` hint is a no-op outside `active` state.
- `PerformanceSystem` logs `console.warn` only after 200 ms of sub-36 fps frames.
- Passthrough: renderer `background` is `null` and no opaque framebuffer clear is set.
- Error element is rendered when `immersive-ar` is not supported.

### Property-based tests (Vitest + fast-check)

Each property test runs a minimum of 100 iterations. Comments in the test file reference the property number from this document.

| Property | Arbitrary inputs | What is verified |
|---|---|---|
| P1 — Entity ID uniqueness invariant | Arbitrary arrays of distinct slugs | `new Set(ids).size === ids.length` |
| P2 — Slug derivation determinism | Arbitrary slug strings | `resolve(slug) === resolve(slug)` on N calls |
| P3 — Entity ID stability round-trip | Arbitrary slug | `resolve(slug) === resolve(slug)` after `deactivate` + `activate` cycle |
| P4 — Render-frame idempotence | Arbitrary entity + N (1–500 frames) | `entityId` unchanged after N simulated frames |
| P5 — Challenge single emission | Arbitrary target entityId + N (1–50) matching interactions | `successCount === 1` |
| P6 — Non-target isolation | Arbitrary target + N non-target entityIds + interaction counts | `successCount === 0` |
| P7 — Attempt recording completeness | Arbitrary N non-target interactions | `attempts.length === N` |
| P8 — GLB cache hit | Arbitrary URL + N (2–20) concurrent load requests | Fetch mock called exactly once |
| P9 — GLB instance independence | Arbitrary URL + N (2–10) load requests | All returned `Object3D`s are distinct references |
| P10 — GLB error leaves scene unchanged | Any URL that the mock rejects | Scene child count before === after |
| P11 — Reference-counted disposal | Arbitrary N (1–10) instances | Shared resource disposed on Nth disposal only |
| P12 — Interaction deduplication | Arbitrary entity + N (1–50) frames with `Pressed` tag held | `interactionEventCount === 1` |
| P13 — Collision-safe ID assignment | Arbitrary pairs of slugs that share the same sanitized key | Assigned IDs are distinct when both active |

Tag format for each test file: `// Feature: xr-runtime-foundation, Property N: <property title>`

**Interaction deduplication** is enforced by the `qualify` subscription pattern in `InteractionSystem.init()`, not by IWSDK alone. Property P12 verifies this by simulating N frame ticks with the `Pressed` tag held and asserting exactly one event is emitted.

**Property-based testing library:** `fast-check` (already in the stack).

### Integration / on-device tests

- **IWER** (IWSDK built-in desktop emulator): smoke-test hand-tracking interactions, challenge flow, and GLB loading in a browser without a headset. Run against `vite dev` with `VITE_ASSET_BASE_URL` pointed at a local asset directory.
- **On-device (Meta Quest 3S)**: load the HTTPS dev URL (`vite --https` or a tunnel) in Quest Browser. Manually verify passthrough mode, 72 fps target display, hand-tracking round-trips, and the challenge mechanic end-to-end.

### What is deliberately not tested here

- IWSDK's own `Pressed` tag deduplication (tested by IWSDK itself).
- Supabase sync, Meshy, OCR, speech — all deferred to later milestones.
- Visual fidelity of glow/particle cues — manual review only.

## Touch-to-hear names (addendum)
- `InteractionSystem` 'poke' (IWSDK `Pressed`, once per contact) is the touch-enter edge; `onInteractionEnd` is the finger leaving. The existing Explore name panel (`ExploreLabel`) is shown for any shown entity (name only, no Explore pill, when it has no Discovery).
- `TouchToHear` (xr-runtime) plays `package.pronunciations[slug]` on its own `SoundPlayer`. Rules live in `xr-behaviors/touchToHear`: touch gate (enter edge, 1.2 s cooldown, re-arm after the finger leaves with 200 ms hysteresis, held entities skipped), voice lock (a pronunciation never starts over narration, conversation, a sound effect or listening, and any of them starting stops it) and `touchToHearAllowed` (only while the activity runner view is `idle`, Discovery closed and the director running).
- Trigger: touching or grabbing the entity only shows the name panel. The panel has a round speaker button (`wp-name-speak`, 5.5 cm, a `PokeInteractable` PillButton beside the plate, hidden while held, gated or without a clip); its poke enter edge calls `TouchToHear.speak`, and the icon turns amber while the clip plays.
- `pronunciations` is an optional package field (`{ word, url, durationSeconds, sha256, bytes }` per entity slug, files in `pronunciations/`); older packages validate and behave unchanged.
## Grass terrain (addendum)
- `apps/xr-runtime/src/environment/` holds `createTerrain` (a rounded organic blob from three low-frequency sine lobes and a seed, extruded about 3.5 cm with bevels, canvas grass texture, up to 36 instanced low tufts, Lambert materials). It is decorative: raycast disabled on every mesh, `userData.decorative`, never an ECS entity or interactable, no background (passthrough stays).
- `startExperience` adds one terrain per page under the stage root after the package loads. `fitTerrain` takes the union of every sentence's laid-out footprints (stage-local XZ), adds about 22% margin and clamps the half-extents (x 0.4 to 0.9 m, z 0.28 to 0.55 m). Its top face is at the planned surface height (`surfaceHeightMeters`), exactly where entity bases already sit, so no entity, slot, panel or reach distance moves.
- Opt-out: package `environment.terrain: false` (or `{ color, seed }` to tune), or the dev URL flag `?terrain=0`. Absent field means the terrain is shown.
- **Grabbable anchor.** The stage root is the experience anchor: all entities, panels, labels, Discovery, activities and conversation UI are its descendants in stage-local space, so moving it moves everything and objects that glide or snap home do so relative to it (only the two fill lights stay world-space). The terrain rim is the handle: `TerrainGrab.ts` adds an invisible ring of 24 small box colliders (a `TwoHandsGrabbable` entity with translate, rotate and scale off, so the SDK never moves it) as a child of the stage root. The SDK owns pointer capture; each frame `anchorGrab.ts` solves the anchor from the captured pointers: free translation, yaw only (twist of the hand rotation, or the line between two hands), no scale, surface height clamped to 0.3 to 1.6 m, terrain centre kept at least 0.3 m from the head. The terrain body and tufts stay non-raycastable, so the grab area is the rim only and the objects in the middle win. Touch (poke) pointers are filtered out of the terrain handle; a hand that holds an object cannot start a terrain grab, and a terrain grab is dropped if its hand picks up an object (`TerrainGrabSystem`). The pose is set only by the grab and by the first-valid-pose placement at session start (or the explicit `recenter()` hook); sentence changes, Discovery, activities and conversations never reset it. It is not persisted across reloads.
