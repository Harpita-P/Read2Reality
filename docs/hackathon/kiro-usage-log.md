# WonderPages XR — Kiro Usage Log

This log records meaningful uses of Kiro features during the development of WonderPages XR, submitted to the **Kiroween** hackathon under the **Frankenstein** category.

---

## IDE

| Date | Feature | What was accomplished |
|---|---|---|
| 2026-11-30 | Spec-driven development | Created the `xr-runtime-foundation` spec using the Kiro IDE spec workflow: authored `requirements.md` (8 requirements, acceptance criteria), `design.md` (architecture, 13 correctness properties, full component interface specifications), and `tasks.md` (18 tasks with sub-tasks and a dependency wave graph). |
| 2026-11-30 | Steering documents | Created three workspace-level steering documents (`product.md`, `tech.md`, `structure.md`) that define the product purpose, technology stack, and monorepo layout as persistent context for all Kiro sessions. |
| 2026-11-30 | Spec task execution | Executed task 1 (Scaffold monorepo and `packages/shared` types) via the Kiro IDE spec task execution agent, producing the full monorepo directory structure, root configs, all package scaffolds, shared types, and this log. |
| 2026-11-30 | Spec task execution | Executed task 2 (Bootstrap IWSDK world and XR application shell) via spec-task-execution agent: researched actual `@iwsdk/core` v1.1.0 API (`World.create` with `WorldOptions` directly — no `iwsdk.config.json` or `virtual:iwsdk-project` in this version), installed `@iwsdk/core` and `@iwsdk/vite-plugin-dev`, configured immersive-AR passthrough with hand tracking and grabbing in `WorldOptions`, wrote the `World.create` bootstrap with AR capability guard and transparent renderer for passthrough, registered stub systems with correct priorities, verified Vite HTTPS dev server starts cleanly. |
| 2026-11-30 | Manual on-device verification | Smoke-tested task 2 on physical Meta Quest 3S via ADB reverse (`adb reverse tcp:5173 tcp:5173`) over USB with `https://localhost:5173/`. Verified: application launch, immersive AR passthrough mode, visible hand tracking, and the session exit option. Object interactions not yet tested (implemented in later tasks). Observed: the entry button label displays "Enter VR" despite the session mode being `immersive-ar` — noted as a known IWSDK v1.1.0 UI quirk, does not affect session behaviour. |
| 2026-11-30 | Spec task execution | Executed task 3 (Implement EntityRegistry) via spec-task-execution agent: implemented slug-to-entityId registry with permanent activationRecord, reservedIds set preventing ID reuse by different slugs, and active/deactivate lifecycle; exported singleton instance and factory function for test isolation; TypeScript compilation verified clean. |
| 2026-11-30 | Spec task execution + property-based testing | Executed tasks 4 and 5 via spec-task-execution agents: 11 Vitest unit tests (`EntityRegistry.test.ts`) and 5 fast-check property tests (`EntityRegistry.property.test.ts`, P1, P2, P3, P4, P13). Measured 100 runs per property (500 generated cases total, `numRuns: 100`). Final run: 16 passed, 0 failed. No implementation defects found; `EntityRegistry.ts` unchanged. Covered stable identity, reserved IDs after deactivation, sanitization collisions, reactivation, and distinct entities sharing a display name. |
| 2026-11-30 | Spec task execution | Executed task 6 (Implement GlbLoader) via spec-task-execution agent: `GlbLoader.ts` with URL-keyed cache, in-flight request deduplication, independent `SkeletonUtils.clone` instances, per-entry reference counting, idempotent `dispose`, eviction at zero references with fresh reload afterwards, and an injectable fetcher and base URL for tests. TypeScript compilation verified clean. Tests are deferred to tasks 7 and 8. |
| 2026-11-30 | Spec task execution + property-based testing | Executed tasks 7 and 8 via spec-task-execution agents: 18 Vitest unit tests (`GlbLoader.test.ts`) and 4 fast-check property tests (`GlbLoader.property.test.ts`, P8, P9, P10, P11) using an injected mock fetcher and a shared `testing/fakeGltf.ts` helper. Measured 100 runs per property (400 generated cases). Full workspace run: 38 passed, 0 failed. P10 found a real defect: a fetch rejecting with an empty message produced an empty `LoadError.reason` (counterexample `["models/a","",0]`); fixed in `GlbLoader.ts` by substituting `Unknown GLB load error`. Also declared `three` in `apps/xr-runtime/package.json` as `npm:super-three@0.185.0`, matching the alias `@iwsdk/core` already uses, so no second copy is installed. |
| 2026-11-30 | Spec task execution (checkpoint) | Executed task 9 (Checkpoint) via spec-task-execution agent. `npx vitest run`: 4 files passed, 0 failed; 38 tests passed, 0 failed (EntityRegistry 11 unit + 5 property, GlbLoader 18 unit + 4 property). PBT run counts printed: EntityRegistry P1/P2/P3/P4/P13 = 100 each, GlbLoader P8/P9/P10/P11 = 100 each. `npx tsc --build` exit 0 and `npx tsc --noEmit -p apps/xr-runtime/tsconfig.json` exit 0. `@types/three` was undeclared, so it was added to `apps/xr-runtime` devDependencies as `^0.185.4` (the already-installed version) and the lockfile was synced with `npm install --package-lock-only --offline`. Installed versions are unchanged (`@types/three` 0.185.4, `three` super-three 0.185.0). |
| 2026-11-30 | Spec task execution | Executed tasks 10 and 11 via spec-task-execution agents. Task 10: `components/EntityIdTag.ts` using the installed `createComponent(id, schema)` signature (the design snippet `createComponent({ value: Types.String })` was outdated; verified against `@iwsdk/core` type declarations). Task 11: `PerformanceSystem` with a pure `createFrameRateMonitor` helper; delta unit verified as seconds from the installed IWSDK source (`timer.getDelta()` passed to `world.update`); warns once after more than 200 ms of accumulated sub-36 fps frame time, latches to avoid repeat warnings, and resets on recovery; accumulates frame deltas instead of wall-clock `performance.now()` (deviation from the design snippet) for deterministic tests. 14 unit tests added. Full regression: 52 passed, 0 failed across 5 files; `tsc --build` and `tsc --noEmit` exit 0. No new property tests in this step; earlier PBT counts unchanged (EntityRegistry 5 x 100, GlbLoader 4 x 100). |
| 2026-11-30 | Spec task execution + property-based testing | Executed tasks 12 and 13 via spec-task-execution agents. `InteractionSystem` was built from the installed IWSDK v1.1.0 source rather than the design snippet: there is no `world.emit` (added a typed `onInteraction`/`emitInteraction` emitter), `entity.getComponent` does not exist (used `getValue(EntityIdTag, 'value')`), and the real grab-begin signal is the `Grabbed` tag, so the grab query is `[Transform, OneHandGrabbable, Grabbed]`; `OneHandGrabbable` alone (a spawn-time capability marker) would have fired on spawn. Decision logic lives in a pure `createInteractionTracker` (one event per contact, re-armed on release, new qualifies dropped while hand tracking is lost, no event on restore for still-held entities, no event for a missing `EntityIdTag`). 28 unit tests plus 6 property tests (P12a-P12f), measured 100 runs each (600 cases): `{"P12a":100,"P12b":100,"P12c":100,"P12d":100,"P12e":100,"P12f":100}`. The unit tests found a real defect: `areHandsTracked` let a throwing `getJointPose` propagate; fixed with try/catch so a throw counts as not tracked. Full regression: 86 passed, 0 failed across 7 files; `tsc --noEmit` clean. Not covered: the system class wiring (query config, feature-unavailable path) and real XR hand tracking under IWER or on-device. |
| 2026-11-30 | Spec task execution + property-based testing | Executed tasks 14 and 15 via spec-task-execution agents. `ChallengeSystem` is a thin ECS wrapper over a pure `createChallengeController` that consumes the typed `onInteraction` emitter from `InteractionSystem` (the design's `world.on('interaction')` does not exist in IWSDK v1.1.0). Prompt is shown before interactions are accepted, matching is strict equality on logical entity IDs, non-target attempts are recorded and answered with a neutral pulse only (no failure event), exactly one `SuccessEvent` per challenge, no highlight unless `requestHint()` is called, hints expire once without stacking timers, state resets on each start, and `dispose()` unsubscribes idempotently. Visuals go through an injectable `ChallengePresenter`; the default is a console-only placeholder until task 16. 29 unit tests plus 3 property tests (P5, P6, P7), measured 100 runs each: `{"P5":100,"P6":100,"P7":100}` (300 cases). No defects found. Full regression: 118 passed, 0 failed across 9 files. |

---

## CLI V3

| Date | Feature | What was accomplished |
|---|---|---|
| _(pending)_ | Headless generation pipeline | — |

---

## Crew

| Date | Feature | What was accomplished |
|---|---|---|
| _(pending)_ | Multi-agent orchestration | — |

---

## MCP

| Date | Feature | What was accomplished |
|---|---|---|
| _(pending)_ | Meshy 3D asset generation | — |
