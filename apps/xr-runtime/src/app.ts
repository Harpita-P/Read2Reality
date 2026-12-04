/**
 * Read2Reality — IWSDK World bootstrap
 *
 * API notes (deviations from design spec):
 * - @iwsdk/core v1.1.0 uses `World.create(container, WorldOptions)` directly.
 *   There is no `iwsdk.config.json` or `virtual:iwsdk-project` virtual module
 *   in this version. XR session mode and features are configured in WorldOptions.
 * - `world.renderer` is a first-class typed property (WebGLRenderer) on the
 *   World class — no casting required.
 * - System registration uses world.registerSystem(); priority is passed as
 *   the second argument per the elics ECS API.
 */

import { World, SessionMode, ReferenceSpaceType } from '@iwsdk/core';
import { InteractionSystem } from './systems/InteractionSystem';
import { ChallengeSystem } from './systems/ChallengeSystem';
import { PerformanceSystem } from './systems/PerformanceSystem';
import { PerfLogSystem } from './perf/PerfLogSystem';
import { perfRequested } from './perf/perfStats';
import { applyPassthroughSettings, checkImmersiveArSupport, showError } from './xrBootstrap';
import {
  createExperienceClient,
  needsPicker,
  readSelection,
  showPackageError,
  showPicker,
} from './experience/ExperienceClient';
import { ExperienceTickSystem } from './experience/ExperienceTickSystem';
import { TerrainGrabSystem } from './environment/TerrainGrab';
import { startExperience } from './experience/startExperience';
import { StageMotionSystem } from './stage/StageMotion';
// Temporary milestone fixture (not book content); see testScene/testScene.ts.
import {
  prepareTestScene,
  registerTestSceneSystems,
  startTestScene,
} from './testScene/startTestScene';

// --- Capability check ---
const container = document.getElementById('app') as HTMLElement;

const xrSupported = await checkImmersiveArSupport(navigator);

if (needsPicker(readSelection(window.location.search))) {
  // Dynamic mode requested without a book or page: let the user choose before any XR session starts.
  try {
    showPicker(await createExperienceClient().list());
  } catch (err) {
    showPackageError({
      code: 'NETWORK',
      message: err instanceof Error ? err.message : 'Could not list story pages.',
    });
  }
} else if (!xrSupported) {
  showError(
    'Read2Reality requires a Meta Quest 3S. Please open this page in Quest Browser.',
    document,
  );
} else {
  // --- IWSDK World bootstrap ---
  const selection = readSelection(window.location.search);
  const dynamic = selection.bookId !== undefined && selection.pageId !== undefined;
  try {
    const world = await World.create(container, {
      xr: {
        // Requirement 2.2: immersive-ar session, local-floor reference space
        sessionMode: SessionMode.ImmersiveAR,
        referenceSpace: ReferenceSpaceType.LocalFloor,
        // Requirement 3.1: hand tracking enabled
        features: {
          handTracking: true,
        },
        // Offer the XR session once immediately on load
        offer: 'once',
      },
      features: {
        // Requirement 3.3: grabbing enabled globally
        grabbing: true,
      },
    });

    // Requirement 2.3: transparent background — no opaque framebuffer clear.
    // world.renderer is a typed WebGLRenderer property in @iwsdk/core v1.1.0.
    // IWSDK already creates the renderer with `alpha: true` for immersive-ar and
    // leaves scene.background null. autoClear stays at three's default (true) so
    // each frame is cleared to alpha 0; `autoClear = false` would leave stale
    // colour/depth between frames.
    applyPassthroughSettings(world);

    // Register application systems.
    // InteractionSystem (priority 0): poke/grab event detection via qualify subscriptions
    // ChallengeSystem   (priority 1): challenge state machine
    // PerformanceSystem (priority 2): fps monitoring, sub-36fps warning
    // `?perf=1`: one console line per second (fps, frame times, draw calls, interactables, counters).
    if (perfRequested()) world.registerSystem(PerfLogSystem, { priority: 5 });
    if (dynamic) {
      // Generated experience (?book=&page=): the same three systems, plus the stage motion and
      // per-frame experience hooks. The test scene is not started.
      world.registerSystem(InteractionSystem, { priority: 0 });
      world.registerSystem(ChallengeSystem, { priority: 1 });
      world.registerSystem(PerformanceSystem, { priority: 2 });
      world.registerSystem(StageMotionSystem, { priority: 3 });
      world.registerSystem(ExperienceTickSystem, { priority: 4 });
      world.registerSystem(TerrainGrabSystem, { priority: 5 });
      // Failures are logged inside, shown as page text outside the headset, and never crash the session.
      void startExperience(world, selection);
    } else {
      // The scene presenter must exist before ChallengeSystem.init() creates its controller.
      const presenter = prepareTestScene(world);
      world.registerSystem(InteractionSystem, { priority: 0 });
      world.registerSystem(ChallengeSystem, { priority: 1 });
      world.registerSystem(PerformanceSystem, { priority: 2 });
      registerTestSceneSystems(world);

      // Temporary test scene; failures are logged inside and never crash the session.
      void startTestScene(world, presenter);
    }

  } catch (err) {
    showError(
      'Failed to initialize XR world. See browser console for details.',
      document,
    );
    console.error('[WonderPages] World.create failed:', err);
  }
}
