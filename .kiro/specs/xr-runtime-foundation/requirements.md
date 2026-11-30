# Requirements Document

## Introduction

The `xr-runtime-foundation` milestone establishes the minimum viable XR runtime for WonderPages XR. It initializes the TypeScript monorepo, boots the WebXR application shell on Meta Quest 3S in immersive AR passthrough mode using the IWSDK ECS architecture, integrates WebXR hand tracking via IWSDK's built-in input system, loads GLB models at runtime with shared resource caching and independent instances, assigns stable semantic entity IDs to all interactive objects, and delivers a single object-identification challenge mechanic. All other subsystems — OCR, 3D asset generation via Meshy, speech, Supabase persistence, the companion app, and agent orchestration — are explicitly deferred.

## Glossary

- **XR_Runtime**: The `apps/xr-runtime` IWSDK ECS application that runs on Meta Quest 3S. It is initialized via `World.create(container, worldOptions)` from `@iwsdk/core`, where `worldOptions` is a `WorldOptions` object passed directly (no config file) and uses ECS Systems for all application behaviour. React is not used in this app.
- **Scene**: The Three.js scene graph managed by the IWSDK World, rendered in immersive AR passthrough mode.
- **Interactive_Object**: A Three.js object that carries a semantic entity ID and participates in IWSDK-driven hand interaction via `PokeInteractable`, `OneHandGrabbable`, or equivalent IWSDK components.
- **Entity_ID**: A unique, stable `string` identifier (`entityId`) attached to every Interactive_Object. Derived from a stable semantic identifier for the logical entity (such as a canonical label or slug) so it is consistent across sessions referencing the same entity.
- **GLB_Loader**: The module within XR_Runtime responsible for fetching, parsing, caching, instancing, and disposing of `.glb` model files at runtime.
- **IWSDK_Input_System**: The built-in IWSDK input subsystem that reads hand joint poses from the Meta Quest 3S, manages `PokeInteractable` and `OneHandGrabbable` interactions, and applies `Hovered` and `Pressed` ECS tags to entities.
- **PokeInteractable**: An IWSDK ECS component added to an entity to enable touch/poke interactions. The IWSDK_Input_System applies transient `Hovered` and `Pressed` ECS tags when interaction occurs.
- **OneHandGrabbable**: An IWSDK ECS component added to an entity to enable one-handed grab interactions. Grabbing is enabled globally via the `features.grabbing` field in `WorldOptions` passed to `World.create()`.
- **IWER**: The IWSDK built-in desktop XR emulator that allows developers to test WebXR interactions without a physical headset.
- **Challenge**: A single round of the object-identification mechanic — a target Entity_ID is active and the child must touch or grab the matching Interactive_Object.
- **Challenge_Attempt**: An internally recorded event capturing the Entity_ID of the Interactive_Object the child interacted with and the timestamp, used for future progress analytics without being surfaced to the child.
- **Success_Event**: A structured event emitted when the child correctly interacts with the target Interactive_Object during a Challenge.
- **Monorepo**: The root workspace containing `apps/`, `packages/`, `services/`, and `.kiro/` as defined in the structure steering document.
- **Kiro_Usage_Log**: The file at `docs/hackathon/kiro-usage-log.md` that records meaningful uses of Kiro IDE features for the hackathon submission.

## Requirements

### Requirement 1: Monorepo Initialization

**User Story:** As a developer, I want a correctly structured TypeScript monorepo, so that all packages, apps, and services can be developed and built in isolation with shared types.

#### Acceptance Criteria

1. THE Monorepo SHALL contain the top-level directories `apps/`, `packages/`, `services/`, and `.kiro/` as specified in the structure steering document.
2. THE Monorepo SHALL be configured as a TypeScript workspace with a root `tsconfig.json` and per-package `tsconfig.json` files that extend it.
3. THE Monorepo SHALL include a `packages/shared` package with no runtime dependencies that exports TypeScript types for the scene graph, session state, and API contracts.
4. WHEN any package imports from `packages/shared`, THE Monorepo SHALL resolve the import without duplicating type definitions.
5. THE Monorepo SHALL include `apps/xr-runtime`, `packages/shared`, and placeholder stubs for `packages/generation-engine`, `packages/xr-behaviors`, and `services/backend` so the directory structure matches the steering document from the first commit.

---

### Requirement 2: XR Application Shell

**User Story:** As a child user on Meta Quest 3S, I want the XR runtime to launch into immersive AR passthrough mode, so that I can see both the physical world and the XR story overlaid on it.

#### Acceptance Criteria

1. THE XR_Runtime SHALL be initialized using `World.create(container, worldOptions)` from `@iwsdk/core`, where `worldOptions` is a `WorldOptions` object passed directly to `World.create()`. The Vite dev plugin (`@iwsdk/vite-plugin-dev`) handles HTTPS and IWER emulation; there is no `iwsdk.config.json` or `virtual:iwsdk-project` virtual module in `@iwsdk/core` v1.1.0.
2. WHEN the XR_Runtime is opened in the Meta Quest 3S browser, THE XR_Runtime SHALL request an `immersive-ar` WebXR session with the `local-floor` reference space.
3. WHILE an immersive AR session is active, THE XR_Runtime SHALL render the Three.js Scene with a transparent background so the physical environment remains visible through passthrough. THE XR_Runtime SHALL NOT clear the framebuffer with an opaque colour.
4. WHEN the device does not support `immersive-ar`, THE XR_Runtime SHALL display a human-readable error message indicating that a Meta Quest 3S is required, without crashing or showing a blank screen.
5. THE XR_Runtime SHALL target 72 fps in the immersive-ar session. Frame drops below 36 fps for more than 200 ms SHALL be logged to the browser console as a performance warning. THE XR_Runtime SHALL NOT block the browser main thread with synchronous work outside of the IWSDK-managed animation loop.

---

### Requirement 3: Hand Tracking and Interaction

**User Story:** As a child user, I want to use my bare hands to interact with 3D objects, so that I can touch and grab story characters and items without holding controllers.

#### Acceptance Criteria

1. THE XR_Runtime SHALL enable hand tracking via `xr.features.handTracking: true` in the `WorldOptions` passed to `World.create()`. THE IWSDK_Input_System SHALL read joint poses for both hands each frame.
2. WHEN an Interactive_Object requires touch interaction, THE XR_Runtime SHALL add a `PokeInteractable` component to that entity. THE IWSDK_Input_System SHALL apply the `Pressed` ECS tag when the entity is poked, and application ECS Systems SHALL observe the `Pressed` tag to detect the interaction.
3. WHEN an Interactive_Object requires grab interaction, THE XR_Runtime SHALL add a `OneHandGrabbable` component to that entity. Grabbing SHALL be enabled globally via `features.grabbing: true` in `WorldOptions`. The IWSDK grabbing system (registered at ECS priority −3) SHALL handle the interaction lifecycle.
4. WHEN the IWSDK_Input_System applies a `Pressed` ECS tag or fires a grab lifecycle event on an Interactive_Object, THE XR_Runtime SHALL identify the interaction using the entity's Entity_ID and the interaction type (`poke` or `grab`).
5. IF the `hand-tracking` WebXR feature is unavailable, THEN THE XR_Runtime SHALL log a warning to the browser console and disable all hand-interaction functionality without crashing the XR_Runtime.
6. WHILE hand tracking is active, THE IWSDK_Input_System SHALL apply `Pressed` tags transiently — the tag is present only while contact is active — so the tag may persist for multiple frames during a single continuous contact. IWSDK provides `qualify` and `disqualify` subscription callbacks on ECS queries; THE XR_Runtime SHALL use `qualify` subscriptions (not per-frame iteration) to detect interactions, ensuring at most one `interaction` event is emitted per continuous contact regardless of contact duration.

---

### Requirement 4: Dynamic GLB Model Loading

**User Story:** As a developer, I want to load GLB models from a configurable URL at runtime, so that the XR_Runtime can display any asset without requiring it to be bundled at build time.

#### Acceptance Criteria

1. WHEN a GLB URL is provided, THE GLB_Loader SHALL fetch and parse the `.glb` file, cache the resulting `GLTF` resource (geometries, materials, textures) keyed on the asset URL, and add a new Three.js instance of the asset to the Scene.
2. WHEN multiple Interactive_Objects reference the same GLB URL, THE GLB_Loader SHALL create independent Three.js instances (clones or instanced meshes) from the shared cached resource so each object can be repositioned, removed, and disposed independently without affecting the others.
3. WHILE a GLB file is being fetched and parsed, THE GLB_Loader SHALL expose a `loading` boolean state that is `true` until the asset is fully added to the Scene.
4. IF a network error or parse error occurs during GLB loading, THEN THE GLB_Loader SHALL expose a structured error object containing the URL and a human-readable reason, and SHALL NOT add a partial object to the Scene.
5. WHEN an individual object instance is removed from the Scene, THE GLB_Loader SHALL dispose of that instance's resources. Shared geometry, material, and texture resources SHALL be disposed only when no remaining instances reference them, using reference counting or an equivalent mechanism.
6. THE GLB_Loader SHALL accept a base URL that is configurable via an environment variable (`VITE_ASSET_BASE_URL`) so asset sources can be changed without code changes.
7. WHEN the same GLB URL is requested more than once within a session, THE GLB_Loader SHALL return the already-cached `GLTF` resource and create a new instance from it without issuing a second network request.

---

### Requirement 5: Semantic Entity IDs

**User Story:** As a developer, I want every interactive 3D object to carry a stable semantic entity ID, so that interactions can be tracked unambiguously and the same logical entity receives the same ID across sessions.

#### Acceptance Criteria

1. THE XR_Runtime SHALL assign an `entityId: string` property to every Interactive_Object before it is added to the Scene.
2. THE XR_Runtime SHALL guarantee that no two Interactive_Objects present in the Scene at the same time share the same `entityId`.
3. WHEN an Interactive_Object is removed from the Scene and a new object representing the same logical entity is added, THE XR_Runtime SHALL assign the same `entityId` to the new object as it held before.
4. THE XR_Runtime SHALL derive each `entityId` from a stable semantic identifier for the logical entity — such as a canonical label or slug — so that the same logical entity receives the same `entityId` across different sessions referencing it.
5. WHEN the Scene is re-rendered or the IWSDK-managed render loop runs additional frames, THE XR_Runtime SHALL preserve each Interactive_Object's `entityId` without mutation.

#### Correctness Properties

- **Uniqueness invariant**: For any set of Interactive_Objects simultaneously present in the Scene, all `entityId` values are distinct. This holds regardless of the number of objects, their order of insertion, or the order of removal.
- **Stability round-trip**: Removing an Interactive_Object and re-adding the same logical entity produces an object with an identical `entityId`. Formally: `entityId(add(remove(obj))) === entityId(obj)`.
- **Render-frame idempotence**: Running N additional render frames does not alter any Interactive_Object's `entityId`. Formally: `entityId(obj)` after N frames equals `entityId(obj)` before N frames, for all N ≥ 0.

---

### Requirement 6: Object-Identification Challenge

**User Story:** As a child user, I want to be given a target object to find and interact with, so that I can practice identifying story characters and items through play.

#### Acceptance Criteria

1. WHEN a Challenge is started with a target `entityId`, THE XR_Runtime SHALL display a prompt (e.g. the entity's label) that communicates which object the child should find, WITHOUT highlighting or visually distinguishing the target object unless a hint is explicitly requested.
2. WHEN a hint is requested during an active Challenge, THE XR_Runtime SHALL apply a visual cue (e.g. a gentle glow or particle effect) to the target Interactive_Object for a limited duration, then remove it.
3. WHEN the IWSDK_Input_System reports a successful interaction (via ECS `Pressed` tag or grab lifecycle event) with the entity matching the active Challenge's target `entityId`, THE XR_Runtime SHALL emit exactly one Success_Event containing the matched `entityId` and the interaction type.
4. THE XR_Runtime SHALL emit at most one Success_Event per Challenge regardless of further interactions with the target after the first successful interaction.
5. WHEN a child interacts with a non-target Interactive_Object during a Challenge, THE XR_Runtime SHALL apply a neutral or gently encouraging visual response and SHALL NOT emit a failure event or display language that communicates failure.
6. THE XR_Runtime SHALL record each unsuccessful attempt as a Challenge_Attempt internally (entity interacted with, timestamp) so the data is available for future progress analytics, without surfacing any failure indicator to the child.
7. WHEN a Success_Event is emitted, THE XR_Runtime SHALL allow the caller to start a new Challenge with a different target `entityId`.

#### Correctness Properties

- **Single emission**: For any Challenge, the count of Success_Events emitted is at most 1, regardless of how many subsequent interactions occur with the target object.
- **Non-target isolation**: Interactions with any Interactive_Object whose `entityId` does not equal the active Challenge's target `entityId` produce zero Success_Events, regardless of interaction count or type.
- **Determinism**: Given the same sequence of IWSDK_Input_System interaction events and the same target `entityId`, the XR_Runtime always emits the same Success_Event with the same payload.

---

### Requirement 7: Kiro Usage Log

**User Story:** As a hackathon submitter, I want a log of meaningful Kiro feature usage, so that the submission writeup accurately reflects how Kiro IDE, CLI V3, Crew, and MCP were used during development.

#### Acceptance Criteria

1. THE Kiro_Usage_Log SHALL be created at `docs/hackathon/kiro-usage-log.md` during monorepo initialization.
2. THE Kiro_Usage_Log SHALL record each Kiro feature used (IDE spec authoring, steering documents, hooks, CLI V3 agents, Crew orchestration, MCP tools) with the date and a one-sentence description of what was accomplished.
3. WHEN a new Kiro feature is used in a meaningful way, THE Kiro_Usage_Log SHALL be updated within the same working session.
4. THE Kiro_Usage_Log SHALL include a section for each Kiro integration category: IDE, CLI V3, Crew, and MCP.

---

### Requirement 8: Testing and Resilience

**User Story:** As a developer, I want to test the XR runtime both on-device and on desktop, and I want it to handle tracking loss gracefully, so that development iteration is fast and the child experience is never disrupted by environmental interruptions.

#### Acceptance Criteria

1. THE XR_Runtime SHALL be testable on a Meta Quest 3S by opening its HTTPS development URL in Quest Browser (via Vite's HTTPS dev server or a tunnelled HTTPS URL).
2. THE XR_Runtime SHALL support desktop XR emulation using IWER so developers can test hand-tracking interactions without a physical headset.
3. WHEN the WebXR hand tracking system loses tracking (joint poses become unavailable mid-session), THE XR_Runtime SHALL pause interaction detection, display no error to the child, and automatically resume interaction detection when tracking is restored.
4. THE XR_Runtime SHALL log tracking-loss and tracking-restored events to the browser console for developer diagnostics.
