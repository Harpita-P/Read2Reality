# Requirements Document

## Introduction

This spec (Spec 5) connects the generated Experience_Packages from Spec 4 to the IWSDK mixed-reality runtime on Meta Quest 3S. A child sees each sentence's characters and objects from the physical storybook appear in the passthrough room, one sentence at a time, and can touch or grab them with hand tracking.

Everything is driven by the `ExperiencePackage` and its `ScenePlan`. The runtime reuses `GlbLoader`, `EntityRegistry`, `InteractionSystem`, `ChallengeSystem` and `toSceneGraph`, and adds: a backend route that serves a package, a package client with validation, a placement and stage layer, a reusable `SceneDirector`, and an audio player. The farm page at `experiences/farm-fixture/page-1/` is used only as the live validation example; no farm content is hardcoded.

### Out of Scope

- Speech recognition and automatic reading progression (Spec 6). This spec only exposes the progression interface Spec 6 will call.
- The four vocabulary activity flows and their scoring (Spec 7). Compiled activities are passed through unchanged, not run.
- OCR, the companion app, vocabulary persistence and Supabase sync.
- Regenerating models or sounds, texture compression, and character animation.
- A production backend service. Only a minimal serving route is added.

## Glossary

- **Experience_Package**: The `ExperiencePackage` from `@wonderpages/shared`: compiled `ScenePlan`, asset manifest, sound manifest and run report, plus the GLB and audio files in the gitignored `experiences/<bookId>/<pageId>/` folder.
- **Experience_Server**: The backend request handler in `services/backend` that lists packages, returns a resolved package and serves its files.
- **Resolved_Package**: An Experience_Package whose manifest URLs have been rewritten by the Experience_Server to served URLs.
- **Package_Client**: The runtime module that fetches a Resolved_Package and validates it.
- **Package_Validator**: A pure function in `@wonderpages/xr-behaviors` that validates package structure, ids and file references.
- **Sentence_Stage**: The runtime module that creates and removes the IWSDK entities for one sentence.
- **Stage_Root**: The Three.js group, positioned from the child's head pose, under which all planned (stage-local) coordinates are placed.
- **Comfort_Zone**: The box in stage-local coordinates in which entities may be placed: the plan's `reachBox` and a maximum height.
- **Instance_Layout**: The positions of the N identical instances of one entity, computed from the entity's position, footprint and `instanceCount`.
- **SceneDirector**: The runtime component that owns the current sentence index and its entities and exposes `goTo`, `next`, `previous`, `restart`, state and events.
- **Sound_Player**: The runtime component that decodes and plays sounds from the sound manifest.
- **Test_Controls**: Temporary in-headset buttons and `window.__wonderpages` hooks for manual previous, next, restart and sound replay.
- **Quest_Validation**: The manual run on a physical Meta Quest 3S described in Requirement 8.

## Requirements

### Requirement 1: Package Serving

**User Story:** As a developer, I want the backend to resolve and serve a generated package, so that the runtime never reads the filesystem or calls Meshy.

#### Acceptance Criteria

1. WHEN a client requests the package list, THE Experience_Server SHALL return the book id and page id of every package whose `experience.json` passes the Package_Validator.
2. WHEN a client requests a package by book id and page id, THE Experience_Server SHALL return the Resolved_Package with every generated manifest URL rewritten to a same-origin file URL and every procedural URL left unchanged.
3. WHEN a client requests a file of a package, THE Experience_Server SHALL serve the file only if its name is listed in that package's asset manifest or sound manifest.
4. IF a book id or page id is not lowercase kebab-case of 1 to 64 characters, THEN THE Experience_Server SHALL respond with status 400 and read no file.
5. IF a requested file name contains a path separator, a parent-directory segment, a percent-encoded separator, a NUL character or an absolute path, THEN THE Experience_Server SHALL respond with status 400 and read no file.
6. IF the resolved real path of a file lies outside the package folder, THEN THE Experience_Server SHALL respond with status 404.
7. IF a package or a listed file is missing or invalid, THEN THE Experience_Server SHALL respond with status 404 and a JSON error body that contains a code and no filesystem path.
8. WHEN a client sends a `Range` header for an audio or GLB file, THE Experience_Server SHALL respond with status 206 and the requested byte range.
9. THE Experience_Server SHALL accept only GET and HEAD requests.
10. THE Experience_Server SHALL be served from the same HTTPS origin as the runtime dev server, so that Quest Browser applies no mixed-content blocking.
11. THE generated files SHALL remain in the gitignored `experiences/` folder and SHALL NOT be copied into any tracked folder.

### Requirement 2: Package Loading, Validation and Selection

**User Story:** As a parent or developer, I want to choose a book and page and see a clear result if the package is unusable, so that a bad package never breaks the session.

#### Acceptance Criteria

1. WHEN the runtime URL names a book and a page, THE Package_Client SHALL load that package from the Experience_Server.
2. WHERE the runtime URL names no book or page, THE runtime SHALL list the available packages and let the user select one before the XR session starts.
3. WHEN a package is received, THE Package_Validator SHALL check the schema versions, the id and file-name format, finite numeric fields, unique sentence ids, and that every entity has an asset requirement.
4. IF a package fails validation, THEN THE Package_Client SHALL return a structured error with a code and message and SHALL NOT create any entity.
5. IF a single asset or sound file cannot be loaded, THEN THE runtime SHALL omit only that entity or sound and continue with the remaining content.
6. FOR ALL valid Experience_Packages, serializing the package to JSON and validating the parsed result SHALL produce an equivalent package (round trip).
7. THE runtime SHALL call only the Experience_Server for package content and SHALL NOT call Meshy or ElevenLabs.

### Requirement 3: Dynamic Scene Rendering

**User Story:** As a child, I want the things from my storybook sentence to appear in front of me, so that the story feels real.

#### Acceptance Criteria

1. WHEN a sentence is shown, THE Sentence_Stage SHALL create one IWSDK entity per planned instance, using `toSceneGraph` for the entity list and `GlbLoader` for each GLB.
2. THE Sentence_Stage SHALL create `instanceCount` instances of each planned entity from one cached GLB.
3. THE Sentence_Stage SHALL scale each model to the planned `heightMeters` with its base on the planned surface height.
4. THE Sentence_Stage SHALL apply the planned yaw from the asset manifest and the planned `interactionType` to each instance.
5. WHEN an entity's asset URL is procedural, THE Sentence_Stage SHALL build the entity from Three.js geometry and the planned color without any network request.
6. THE Sentence_Stage SHALL tag each instance with a distinct id from `EntityRegistry` so that `InteractionSystem` reports one event per instance.
7. WHEN an instance is grabbed, THE Sentence_Stage SHALL leave the instance where the child releases it until the sentence changes.
8. THE runtime SHALL contain no hardcoded asset ids, entity counts, positions, sentence text or scene configuration.

### Requirement 4: Mixed-Reality Presentation

**User Story:** As a child, I want objects that are easy to reach and see in my room, so that I feel comfortable and not overwhelmed.

#### Acceptance Criteria

1. WHILE an XR session is active, THE runtime SHALL keep the passthrough background transparent.
2. WHEN the first head pose is available, THE Stage_Root SHALL be placed at the head's horizontal position, rotated to the head's yaw, with its surface height derived from the head height and limited to a configured range.
3. THE Instance_Layout SHALL place every instance inside the Comfort_Zone, keep the instance count, and compress the row spacing when the planned row is wider than the Comfort_Zone.
4. THE runtime SHALL light the scene with a hemisphere fill and a directional key light so that GLB materials are visible, without adding a scene background.
5. WHEN a sentence appears, THE Sentence_Stage SHALL scale its instances from 0 to full size over a configured duration of at most 500 ms, and SHALL scale them out over at most 250 ms when the sentence is removed.
6. WHERE reduced motion is enabled, THE Sentence_Stage SHALL show and remove instances without animation.
7. THE Sentence_Stage SHALL show only the current sentence's entities.
8. IF the current sentence declares more than 12 instances in total, THEN THE Sentence_Stage SHALL log a warning with the instance count and still show every instance.
9. WHEN the user selects a recenter control, THE Stage_Root SHALL be repositioned from the current head pose without reloading any entity.

### Requirement 5: Sentence Progression

**User Story:** As a developer of Spec 6, I want one component that owns the current sentence, so that speech progression can drive the scene without knowing about rendering.

#### Acceptance Criteria

1. THE SceneDirector SHALL expose `goTo(index)`, `next()`, `previous()` and `restart()`, each returning a result that states success or a failure code.
2. THE SceneDirector SHALL expose a state snapshot containing the status, the current index, the sentence count, the sentence id and text, and the ids of the current entities.
3. THE SceneDirector SHALL emit events for state changes, sentence-will-change, sentence-ready, end-reached and error, and SHALL return a function that removes each subscription.
4. WHILE the status is `ready`, THE SceneDirector SHALL keep the current index between 0 and the sentence count minus 1.
5. IF `goTo` receives an index outside that range, THEN THE SceneDirector SHALL return the failure code `OUT_OF_RANGE` and keep the current sentence.
6. WHEN `next()` is called on the last sentence, THE SceneDirector SHALL emit end-reached and keep the last sentence.
7. WHEN a new navigation request arrives during a transition, THE SceneDirector SHALL cancel the earlier request, and when the final request settles exactly the planned entities of its sentence SHALL exist.
8. WHEN the SceneDirector prepares a sentence, THE SceneDirector SHALL load the new sentence's assets before it removes the old sentence's entities.
9. THE SceneDirector SHALL expose the current sentence's compiled activities and sound ids unchanged for Spec 6 and Spec 7.
10. THE Test_Controls SHALL provide previous, next, restart and replay-sound controls, as poke buttons in the headset and as `window.__wonderpages` functions.

### Requirement 6: Audio

**User Story:** As a child, I want to hear a sound for the thing I touch, so that I learn the word through sound.

#### Acceptance Criteria

1. THE Sound_Player SHALL load audio only from the Resolved_Package sound manifest.
2. WHEN `play(soundId)` is called, THE Sound_Player SHALL stop any sound that is playing with a fade of at most 50 ms before it starts the new sound, so at most one sound plays at a time.
3. WHEN `play(soundId)` is called for a sound that is playing or has played, THE Sound_Player SHALL start it again from the beginning.
4. THE Sound_Player SHALL play at a default gain of 0.6 and SHALL accept a gain from 0 to 1.
5. WHEN the XR session starts, THE Sound_Player SHALL create and resume its audio context in that user-gesture handler.
6. IF the audio context is still suspended when `play` is called, THEN THE Sound_Player SHALL resume it on the next user interaction and SHALL report `blocked` without throwing.
7. IF a sound fails to load or decode, THEN THE Sound_Player SHALL report `unavailable` for that sound and SHALL NOT affect other sounds.
8. THE SceneDirector SHALL NOT start any sound automatically when a sentence appears.

### Requirement 7: Lifecycle, Performance and Child-Safe States

**User Story:** As a parent, I want the experience to stay smooth and calm, so that my child is never shown an error.

#### Acceptance Criteria

1. THE Sentence_Stage SHALL load each distinct GLB at most once while it is held by a retained sentence, using the `GlbLoader` cache.
2. THE SceneDirector SHALL retain the assets of the current sentence and its neighbors, and SHALL release the assets of other sentences.
3. WHEN the SceneDirector is disposed, THE `GlbLoader` reference count of every URL SHALL return to zero and the cache SHALL be empty.
4. WHEN a sentence is removed, THE Sentence_Stage SHALL destroy its ECS entities, deactivate registry slugs that no remaining sentence uses, and dispose its loader instances.
5. WHEN a sentence's assets are loading, THE Sentence_Stage SHALL load them one at a time and SHALL yield to the render loop between loads.
6. WHILE a sentence is loading, THE runtime SHALL show a gentle in-scene loading indicator and keep the previous sentence interactive.
7. IF a sentence fails to load any entity, THEN THE runtime SHALL show a calm, neutral in-scene message without error codes and SHALL write the details to the console.
8. IF the package fails to load, THEN THE runtime SHALL show the error as page text outside the headset and a neutral message in the headset, and SHALL NOT show a failure state to the child.
9. WHEN the frame rate falls below 36 fps for more than 200 ms, THE PerformanceSystem SHALL log a warning with the current instance count.

### Requirement 8: Live Quest Validation

**User Story:** As the team, I want physical evidence on a Quest 3S, so that the submission reflects real behavior.

#### Acceptance Criteria

1. THE team SHALL load `experiences/farm-fixture/page-1/` on a Meta Quest 3S through the Experience_Server without modifying the package files.
2. THE team SHALL verify that the three sentence scenes show the generated hen, nest, rooster, bat and barn models, with multiple hen and nest instances in the first sentence.
3. THE team SHALL verify the scale, placement inside reach, light, and passthrough visibility of each scene.
4. THE team SHALL verify poke and grab interactions on the planned entities, and that no interaction fires on `none` entities.
5. THE team SHALL verify previous, next and restart transitions, and shared-asset reuse between sentences 2 and 3.
6. THE team SHALL verify that the generated rooster sound plays, replays, does not overlap, and plays after the XR session gesture.
7. THE team SHALL record frame rate observations, load times and any defects in `docs/hackathon/spec5-live-validation.md`, with no credentials and no absolute user paths.
