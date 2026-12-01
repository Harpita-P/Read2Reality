// TEMPORARY MILESTONE FIXTURE (not book content): bootstrap glue called by
// index.ts. Replace with generation-engine driven scene loading later.
import type { World } from '@iwsdk/core';
import { entityRegistry } from '../EntityRegistry';
import { createGlbLoader } from '../GlbLoader';
import { addStageLighting } from '../stage/addStageLighting';
import { ChallengeSystem, setChallengePresenter } from '../systems/ChallengeSystem';
import { buildTestScene, type BuiltScene } from './buildTestScene';
import { TestScenePresenter } from './TestScenePresenter';
import { TestSceneAnimationSystem, setTestSceneTick } from './TestSceneAnimationSystem';
import { createTestSceneDirector, type TestSceneDirector } from './TestSceneDirector';
import { TEST_SCENE_ENTITIES, testAssetBaseUrl } from './testScene';

// `window.__wonderpages` is declared in ../experience/hooks.ts (shared with the dynamic experience).
import '../experience/hooks';

/** Test scene lighting: the shared stage lighting (kept as a named export). */
export const addTestSceneLighting = addStageLighting;
/**
 * Must run BEFORE `world.registerSystem(ChallengeSystem)` so the system's
 * controller is created with the scene presenter.
 */
export function prepareTestScene(world: World): TestScenePresenter {
  const presenter = new TestScenePresenter(world.scene, world.camera);
  setChallengePresenter(presenter);
  setTestSceneTick((dt) => presenter.update(dt));
  return presenter;
}

/** Registers the animation system. Call alongside the other system registrations. */
export function registerTestSceneSystems(world: World): void {
  world.registerSystem(TestSceneAnimationSystem, { priority: 3 });
}

/** Builds the scene, starts the first challenge and installs debug hooks. Never throws. */
export async function startTestScene(
  world: World,
  presenter: TestScenePresenter,
): Promise<{ teardown(): void } | undefined> {
  let scene: BuiltScene | undefined;
  let director: TestSceneDirector | undefined;
  let removeLighting: (() => void) | undefined;
  try {
    removeLighting = addTestSceneLighting(world.scene);
    const controller = world.getSystem(ChallengeSystem)?.controller;
    if (!controller) throw new Error('ChallengeSystem is not registered');

    scene = await buildTestScene({
      world,
      loader: createGlbLoader({ baseUrl: testAssetBaseUrl() }),
      registry: entityRegistry,
      entities: TEST_SCENE_ENTITIES,
      onEntity: (b) => presenter.bindEntity(b.entityId, b.object, b.prompt),
      onEntityRemoved: (b) => presenter.unbindEntity(b.entityId),
    });
    console.info(
      `[WonderPages] test scene loaded: ${scene.entities.map((e) => e.entityId).join(', ') || '(none)'}`,
    );

    director = createTestSceneDirector({ controller, presenter, entities: scene.entities });
    director.start();
    const d = director;
    window.__wonderpages = {
      requestHint: () => d.requestHint(),
      nextChallenge: () => d.nextChallenge(),
      restart: () => d.restart(),
    };

    const s = scene;
    return {
      teardown() {
        d.dispose();
        s.teardown();
        presenter.dispose();
        setTestSceneTick(undefined);
        removeLighting?.();
        delete window.__wonderpages;
      },
    };
  } catch (err) {
    console.error('[WonderPages] test scene setup failed:', err);
    director?.dispose();
    scene?.teardown();
    removeLighting?.();
    return undefined;
  }
}
