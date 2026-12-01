// TEMPORARY MILESTONE FIXTURE (not book content): bootstrap glue called by
// index.ts. Replace with generation-engine driven scene loading later.
import type { World } from '@iwsdk/core';
import { DirectionalLight, HemisphereLight, type Scene } from 'three';
import { entityRegistry } from '../EntityRegistry';
import { createGlbLoader } from '../GlbLoader';
import { ChallengeSystem, setChallengePresenter } from '../systems/ChallengeSystem';
import { buildTestScene, type BuiltScene } from './buildTestScene';
import { TestScenePresenter } from './TestScenePresenter';
import { TestSceneAnimationSystem, setTestSceneTick } from './TestSceneAnimationSystem';
import { createTestSceneDirector, type TestSceneDirector } from './TestSceneDirector';
import { TEST_SCENE_ENTITIES, testAssetBaseUrl } from './testScene';

declare global {
  interface Window {
    __wonderpages?: {
      requestHint(): void;
      nextChallenge(): void;
      restart(): void;
    };
  }
}

/**
 * MeshStandardMaterial renders black without any light, and the AR scene has no
 * environment map. Minimal fill + key light for the temporary fixture only; it
 * adds no background, so passthrough stays transparent. Returns a remover.
 */
export function addTestSceneLighting(scene: Scene): () => void {
  const fill = new HemisphereLight(0xffffff, 0x8899aa, 1.6);
  fill.name = 'wonderpages-test-fill';
  const key = new DirectionalLight(0xffffff, 1.8);
  key.name = 'wonderpages-test-key';
  key.position.set(0.5, 2, 1); // from above, slightly right and toward the user
  scene.add(fill, key);
  return () => {
    scene.remove(fill, key);
    fill.dispose();
    key.dispose();
  };
}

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
