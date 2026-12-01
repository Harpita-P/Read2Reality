// Integration smoke tests for the wired test scene (task 16.2).
// Approach (a): a minimal fake World implementing only what buildTestScene
// calls (createTransformEntity -> entity with addComponent/destroy). Everything
// else is real: EntityRegistry, GlbLoader (injected fetchGltf), the typed
// interaction emitter/tracker, and the ChallengeController.
// **Validates: Requirements 5.2, 6.3**
import { existsSync, readFileSync } from 'node:fs';
import { resolve as resolvePath } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { Box3, type Object3D } from 'three';
import type { GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { OneHandGrabbable, PokeInteractable, type World } from '@iwsdk/core';
import { EntityIdTag } from '../components/EntityIdTag';
import { createEntityRegistry, type EntityRegistry } from '../EntityRegistry';
import { createGlbLoader, type GlbLoader } from '../GlbLoader';
import { createChallengeController, type ChallengeController, type ChallengePresenter, type SuccessEvent } from '../systems/ChallengeSystem';
import { createInteractionTracker, emitInteraction } from '../systems/InteractionSystem';
import { makeFakeGltf } from '../testing/fakeGltf';
import { buildTestScene, type BuiltScene } from './buildTestScene';
import { TEST_SCENE_ENTITIES } from './testScene';

interface FakeEntity {
  object3D: Object3D;
  components: Array<{ component: unknown; data?: Record<string, unknown> }>;
  destroyed: boolean;
}

function makeFakeWorld() {
  const entities: FakeEntity[] = [];
  const world = {
    createTransformEntity(object3D: Object3D) {
      const e: FakeEntity = { object3D, components: [], destroyed: false };
      entities.push(e);
      return {
        addComponent(component: unknown, data?: Record<string, unknown>) {
          e.components.push({ component, data });
        },
        destroy() {
          e.destroyed = true;
        },
      };
    },
  } as unknown as World;
  return { world, entities };
}

function makePresenter() {
  return {
    showPrompt: vi.fn(),
    clearPrompt: vi.fn(),
    pulseEntity: vi.fn(),
    showHint: vi.fn(),
    clearHint: vi.fn(),
  } satisfies ChallengePresenter;
}

describe('wired test scene (fake world, real registry/loader/controller)', () => {
  let registry: EntityRegistry;
  let loader: GlbLoader;
  let fetchGltf: Mock<[string], Promise<GLTF>>;
  let failUrls: Set<string>;
  let scene: BuiltScene;
  let fake: ReturnType<typeof makeFakeWorld>;
  let controller: ChallengeController | undefined;

  async function build() {
    scene = await buildTestScene({
      world: fake.world,
      loader,
      registry,
      entities: TEST_SCENE_ENTITIES,
    });
  }

  beforeEach(() => {
    registry = createEntityRegistry();
    failUrls = new Set();
    fetchGltf = vi.fn(async (url: string) => {
      if (failUrls.has(url)) throw new Error('boom');
      return makeFakeGltf().gltf;
    });
    loader = createGlbLoader({ fetchGltf, baseUrl: '' });
    fake = makeFakeWorld();
  });

  afterEach(() => {
    controller?.dispose();
    controller = undefined;
    scene?.teardown();
  });

  it('gives every entity a distinct id derived from its slug, not its label', async () => {
    await build();
    expect(scene.entities).toHaveLength(TEST_SCENE_ENTITIES.length);
    const ids = scene.entities.map((e) => e.entityId);
    expect(new Set(ids).size).toBe(ids.length);
    for (const e of scene.entities) {
      expect(e.entityId).toBe(registry.resolve(e.slug));
      expect(e.entityId).not.toBe(e.label);
    }
    // Same label, different entities.
    const blocks = scene.entities.filter((e) => e.label === 'Block');
    expect(blocks).toHaveLength(2);
    expect(blocks[0].entityId).not.toBe(blocks[1].entityId);
    // Shared asset: fetched once, two distinct instances.
    expect(fetchGltf.mock.calls.filter(([u]) => u === 'cube.glb')).toHaveLength(1);
    expect(blocks[0].object).not.toBe(blocks[1].object);
    // The ECS entity is tagged with the same id.
    const tags = fake.entities.map(
      (e) => e.components.find((c) => c.component === EntityIdTag)?.data?.value,
    );
    expect(tags).toEqual(ids);
  });

  it('target poke succeeds once; same-label non-target only pulses and records an attempt', async () => {
    await build();
    const [target, sameLabel] = scene.entities.filter((e) => e.label === 'Block');
    const presenter = makePresenter();
    controller = createChallengeController({ presenter });
    const successes: SuccessEvent[] = [];
    controller.onSuccess((e) => successes.push(e));

    controller.startChallenge(target.entityId, target.label);
    // (4) prompt shown, nothing highlighted by default.
    expect(presenter.showPrompt).toHaveBeenCalledWith('Block', target.entityId);
    expect(presenter.showHint).not.toHaveBeenCalled();
    expect(presenter.pulseEntity).not.toHaveBeenCalled();
    expect(controller.state.status).toBe('active');

    // (3) same-label distractor.
    emitInteraction({ entityId: sameLabel.entityId, type: 'poke' });
    expect(controller.state.status).toBe('active');
    expect(controller.state.attempts).toHaveLength(1);
    expect(controller.state.attempts[0].entityId).toBe(sameLabel.entityId);
    expect(presenter.pulseEntity).toHaveBeenCalledTimes(1);
    expect(presenter.pulseEntity).toHaveBeenCalledWith(sameLabel.entityId);
    expect(successes).toHaveLength(0);

    // (2) real target via the tracker feeding the typed emitter.
    const tracker = createInteractionTracker({ emit: emitInteraction });
    tracker.onPokeQualify(target.entityId);
    tracker.onPokeEnd(target.entityId);
    tracker.onPokeQualify(target.entityId);
    expect(controller.state.status).toBe('succeeded');
    expect(successes).toHaveLength(1);
    expect(successes[0].entityId).toBe(target.entityId);
    expect(successes[0].interactionType).toBe('poke');
  });

  it('fits the kitten to 28 cm on its base point and succeeds it on a grab', async () => {
    await build();
    const kitten = scene.entities.find((e) => e.slug === 'orange-kitten')!;
    expect(kitten.entityId).toBe('orange-kitten');
    expect(kitten.prompt).toBe('Can you pick up the orange kitten?');
    const ecs = fake.entities.find((e) => e.object3D === kitten.object)!;
    expect(ecs.components.some((c) => c.component === OneHandGrabbable)).toBe(true);
    const box = new Box3().setFromObject(kitten.object);
    expect(box.max.y - box.min.y).toBeCloseTo(0.28, 5);
    expect(box.min.y).toBeCloseTo(0.95, 5);

    const presenter = makePresenter();
    controller = createChallengeController({ presenter });
    const successes: SuccessEvent[] = [];
    controller.onSuccess((e) => successes.push(e));
    controller.startChallenge(kitten.entityId, kitten.label);
    expect(presenter.showPrompt).toHaveBeenCalledWith('Orange Kitten', 'orange-kitten');
    const tracker = createInteractionTracker({ emit: emitInteraction });
    tracker.onGrabBegin(kitten.entityId);
    expect(controller.state.status).toBe('succeeded');
    expect(successes).toEqual([expect.objectContaining({ entityId: 'orange-kitten', interactionType: 'grab' })]);
  });

  it('skips an entity whose asset fails to load and still builds the rest', async () => {
    failUrls.add('cone.glb');
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await build();
    } finally {
      spy.mockRestore();
    }
    const slugs = scene.entities.map((e) => e.slug);
    expect(slugs).not.toContain('toy-cone');
    expect(slugs).toEqual(['orange-kitten', 'toy-ball', 'toy-block-a', 'toy-block-b']);
    expect(registry.activeIds().has(registry.resolve('toy-cone'))).toBe(false);
  });

  it('teardown destroys entities, deactivates slugs and disposes loader instances', async () => {
    await build();
    expect(registry.activeIds().size).toBe(TEST_SCENE_ENTITIES.length);
    expect(loader.stats().cacheSize).toBeGreaterThan(0);
    scene.teardown();
    expect(fake.entities.every((e) => e.destroyed)).toBe(true);
    expect(registry.activeIds().size).toBe(0);
    expect(loader.stats().cacheSize).toBe(0);
    expect(scene.entities).toHaveLength(0);
  });
});

describe('buildTestScene interaction components', () => {
  const base = { assetUrl: 'cube.glb', position: { x: 0, y: 1, z: -0.5 }, rotation: { x: 0, y: 0, z: 0 }, scale: 0.1 };

  async function buildWith(entities: Parameters<typeof buildTestScene>[0]['entities']) {
    const fake = makeFakeWorld();
    const scene = await buildTestScene({
      world: fake.world,
      loader: createGlbLoader({ fetchGltf: async () => makeFakeGltf().gltf, baseUrl: '' }),
      registry: createEntityRegistry(),
      entities,
    });
    return { fake, scene };
  }

  const has = (e: FakeEntity, c: unknown) => e.components.some((x) => x.component === c);

  it('adds PokeInteractable for poke and OneHandGrabbable for grab entities', async () => {
    const { fake, scene } = await buildWith([
      { ...base, slug: 'p', label: 'P', interactionType: 'poke' },
      { ...base, slug: 'g', label: 'G', interactionType: 'grab' },
    ]);
    expect(has(fake.entities[0], PokeInteractable)).toBe(true);
    expect(has(fake.entities[0], OneHandGrabbable)).toBe(false);
    expect(has(fake.entities[1], OneHandGrabbable)).toBe(true);
    expect(has(fake.entities[1], PokeInteractable)).toBe(false);
    scene.teardown();
  });

  it("adds no interaction component for 'none' but still tags the entity", async () => {
    const { fake, scene } = await buildWith([{ ...base, slug: 'n', label: 'N', interactionType: 'none' }]);
    expect(scene.entities).toHaveLength(1);
    const e = fake.entities[0];
    expect(has(e, PokeInteractable)).toBe(false);
    expect(has(e, OneHandGrabbable)).toBe(false);
    expect(e.components.find((c) => c.component === EntityIdTag)?.data?.value).toBe('n');
    scene.teardown();
  });
});

describe('testScene.ts data sanity', () => {
  const assetDir = resolvePath(__dirname, '../../public/test-assets');
  const list = TEST_SCENE_ENTITIES;

  it('has unique slugs and a mix of poke and grab entities', () => {
    expect(new Set(list.map((e) => e.slug)).size).toBe(list.length);
    expect(list.filter((e) => e.interactionType === 'poke').length).toBeGreaterThanOrEqual(2);
    expect(list.filter((e) => e.interactionType === 'grab').length).toBeGreaterThanOrEqual(2);
  });

  it('places entities within comfortable reach, height and size', () => {
    for (const e of list) {
      const distance = -e.position.z; // user at origin facing -z
      expect(distance).toBeGreaterThanOrEqual(0.3);
      expect(distance).toBeLessThanOrEqual(0.8);
      expect(e.position.y).toBeGreaterThanOrEqual(0.9);
      expect(e.position.y).toBeLessThanOrEqual(1.4);
      if (e.fitHeight !== undefined) {
        // Generated asset: normalized to this height at load time.
        expect(e.fitHeight).toBeGreaterThanOrEqual(0.25);
        expect(e.fitHeight).toBeLessThanOrEqual(0.3);
        continue;
      }
      expect(e.scale).toBeGreaterThanOrEqual(0.08);
      expect(e.scale).toBeLessThanOrEqual(0.25);
    }
  });

  it('references existing GLB files with a valid glTF header', () => {
    for (const url of new Set(list.map((e) => e.assetUrl))) {
      const file = resolvePath(assetDir, url);
      expect(existsSync(file), url).toBe(true);
      expect(readFileSync(file).subarray(0, 4).toString('ascii'), url).toBe('glTF');
    }
  });
});
