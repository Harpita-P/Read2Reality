/**
 * WonderPages XR — IWSDK World bootstrap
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

// --- Capability check ---
const container = document.getElementById('app') as HTMLElement;

function showError(message: string): void {
  const errorEl = document.createElement('div');
  errorEl.id = 'xr-error';
  errorEl.textContent = message;
  document.body.appendChild(errorEl);
}

const xrSupported = await navigator.xr
  ?.isSessionSupported('immersive-ar')
  .catch(() => false);

if (!xrSupported) {
  showError(
    'WonderPages XR requires a Meta Quest 3S. Please open this page in Quest Browser.',
  );
} else {
  // --- IWSDK World bootstrap ---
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
    world.renderer.setClearColor(0x000000, 0);
    world.renderer.autoClear = false;

    // Register application systems.
    // Systems are stubs until tasks 11–14 are implemented.
    // InteractionSystem (priority 0): poke/grab event detection via qualify subscriptions
    // ChallengeSystem   (priority 1): challenge state machine
    // PerformanceSystem (priority 2): fps monitoring, sub-36fps warning
    world.registerSystem(InteractionSystem, { priority: 0 });
    world.registerSystem(ChallengeSystem, { priority: 1 });
    world.registerSystem(PerformanceSystem, { priority: 2 });

  } catch (err) {
    showError(
      'Failed to initialize XR world. See browser console for details.',
    );
    console.error('[WonderPages] World.create failed:', err);
  }
}
