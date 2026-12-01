// SentenceStage tests: real GlbLoader/EntityRegistry/StageRoot with a fake world
// and a counting fake fetch (no network, no farm data).
// **Validates: Requirements 3.1, 3.2, 3.3, 3.4, 3.6, 3.7, 3.8, 4.7, 4.8, 7.1, 7.2, 7.3, 7.4, 7.5**
import * as fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import { Box3, type Object3D } from 'three';
import type { GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { OneHandGrabbable, PokeInteractable, type World } from '@iwsdk/core';
import type { SceneEntity, SceneGraph } from '@wonderpages/shared';
import { EntityIdTag } from '../components/EntityIdTag';
import { createEntityRegistry } from '../EntityRegistry';
import { createGlbLoader } from '../GlbLoader';
import { makeFakeGltf } from '../testing/fakeGltf';
import { createSentenceStage, type SentenceStage } from './SentenceStage';
import { StageMotion } from './StageMotion';

const ZONE = { minX: -0.7, maxX: 0.7, minZ: -0.8, maxZ: -0.3, maxHeight: 1.4, minPitchMeters: 0.12 };

interface FakeEntity {
  object3D: Object3D;
  parent?: unknown;
  components: Array<{ component: unknown; data?: Record<string, unknown> }>;
  destroyed: boolean;
}

function makeFakeWorld() {
  const entities: FakeEntity[] = [];
  const parent = { id: 'stage-root-entity' };
  const world = {
    createTransformEntity(object3D: Object3D, opts?: { parent?: unknown }) {
      const e: FakeEntity = { object3D, parent: opts?.parent, components: [], destroyed: false };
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
  return { world, entities, parent };
}

function setup(failUrls: Set<string> = new Set()) {
  const fake = makeFakeWorld();
  const registry = createEntityRegistry();
  const fetched: string[] = [];
  let loaderRef: ReturnType<typeof createGlbLoader> | undefined;
  const heldAtFetch: boolean[] = [];
  const loader = createGlbLoader({
    baseUrl: '',
    fetchGltf: async (url: string): Promise<GLTF> => {
      fetched.push(url);
      heldAtFetch.push(url in (loaderRef?.stats().refCounts ?? {}));
      if (failUrls.has(url)) throw new Error('boom');
      return makeFakeGltf().gltf;
    },
  });
  loaderRef = loader;
  const warn = vi.fn();
  const stage: SentenceStage = createSentenceStage({
    world: fake.world,
    stageRoot: {
      childOptions: () => ({ parent: fake.parent as never }),
      attachChild: () => {},
    },
    loader,
    registry,
    zone: ZONE,
    yieldToMain: async () => {},
    warn,
  });
  return { fake, registry, loader, stage, fetched, heldAtFetch, warn };
}

const spec = (slug: string, over: Partial<SceneEntity> = {}): SceneEntity => ({
  slug,
  label: slug,
  assetUrl: `${slug}.glb`,
  interactionType: 'poke',
  position: { x: 0, y: 1, z: -0.5 },
  rotation: { x: 0, y: 0, z: 0 },
  scale: 0.2,
  ...over,
});
const graph = (...entities: SceneEntity[]): SceneGraph => ({ entities });
const has = (e: FakeEntity, c: unknown) => e.components.some((x) => x.component === c);

describe('SentenceStage', () => {
  it('shares a registry slug across consecutive sentences prepared before the old one is hidden', async () => {
    const { stage, registry } = setup();
    const a = await stage.prepare(graph(spec('bat'), spec('hen')));
    const shownA = stage.show(a);
    const b = await stage.prepare(graph(spec('bat')));
    const shownB = stage.show(b);
    await stage.hide(shownA);
    expect(registry.activeIds().has(registry.resolve('bat'))).toBe(true);
    expect(registry.activeIds().has(registry.resolve('hen'))).toBe(false);
    await stage.hide(shownB);
    expect(registry.activeIds().size).toBe(0);
  });

  it('omits an entity whose load fails and renders the rest', async () => {
    const { stage, fake, warn } = setup(new Set(['bad.glb']));
    const p = await stage.prepare(graph(spec('ok'), spec('bad'), spec('fine')));
    expect(p.instances.map((i) => i.slug)).toEqual(['ok', 'fine']);
    expect(p.warnings.some((w) => w.includes('bad'))).toBe(true);
    expect(warn).toHaveBeenCalled();
    const shown = stage.show(p);
    expect(shown.instances).toHaveLength(2);
    expect(fake.entities).toHaveLength(2);
  });

  it('fetches distinct URLs sequentially and each URL once per sentence', async () => {
    const { stage, fetched, loader } = setup();
    const p = await stage.prepare(graph(spec('a', { instanceCount: 3 }), spec('b'), spec('c', { assetUrl: 'a.glb' })));
    expect(fetched).toEqual(['a.glb', 'b.glb']);
    expect(p.instances).toHaveLength(5);
    expect(loader.stats().refCounts).toEqual({ 'a.glb': 4, 'b.glb': 1 });
    stage.discard(p);
    expect(loader.stats().cacheSize).toBe(0);
  });

  it('makes no fetch for a procedural entity and still creates an entity', async () => {
    const { stage, fetched, fake } = setup();
    const p = await stage.prepare(graph(spec('barn', { assetUrl: 'procedural:box?color=ff0000', fitHeight: 0.3 })));
    expect(fetched).toHaveLength(0);
    const shown = stage.show(p);
    expect(shown.instances).toHaveLength(1);
    expect(fake.entities).toHaveLength(1);
    const box = new Box3().setFromObject(shown.instances[0].object);
    expect(box.max.y - box.min.y).toBeCloseTo(0.3, 5);
  });

  it('gives each repeated instance its own entity, id, object and sharing of geometry', async () => {
    const { stage, fake, registry } = setup();
    const p = await stage.prepare(
      graph(spec('hen', { instanceCount: 3, footprint: { widthMeters: 0.6, depthMeters: 0.2 }, interactionType: 'grab', fitHeight: 0.2 })),
    );
    const shown = stage.show(p);
    const ids = shown.instances.map((i) => i.instanceId);
    expect(new Set(ids).size).toBe(3);
    expect(ids[0]).toBe(registry.resolve('hen'));
    expect(new Set(shown.instances.map((i) => i.object)).size).toBe(3);
    expect(fake.entities.map((e) => e.components.find((c) => c.component === EntityIdTag)?.data?.value)).toEqual(ids);
    expect(fake.entities.every((e) => has(e, OneHandGrabbable) && !has(e, PokeInteractable))).toBe(true);
    expect(fake.entities.every((e) => e.parent !== undefined)).toBe(true);
    const xs = shown.instances.map((i) => i.object.position.x);
    expect(xs[0]).toBeLessThan(xs[1]);
    expect(xs[1]).toBeLessThan(xs[2]);
    // Geometry is shared across clones.
    const geo = (o: Object3D) => {
      let g: unknown;
      o.traverse((n) => {
        if ('geometry' in n) g = (n as { geometry: unknown }).geometry;
      });
      return g;
    };
    expect(geo(shown.instances[0].object)).toBe(geo(shown.instances[1].object));
  });

  it('explore mode makes poke and none entities grabbable, keeps poke, and reports planned types', async () => {
    const { stage, fake } = setup();
    stage.setInteractionMode('explore');
    const p = await stage.prepare(graph(spec('a', { interactionType: 'poke' }), spec('b', { interactionType: 'none' })));
    const shown = stage.show(p);
    expect(fake.entities.every((e) => has(e, OneHandGrabbable))).toBe(true);
    expect(has(fake.entities[0], PokeInteractable)).toBe(true);
    expect(has(fake.entities[1], PokeInteractable)).toBe(false);
    expect(shown.instances.map((i) => i.interactionType)).toEqual(['poke', 'none']);
    await stage.hide(shown);
  });

  it("adds no interactable for 'none' and applies the manifest yaw", async () => {
    const { stage, fake } = setup();
    const p = await stage.prepare(graph(spec('nest', { interactionType: 'none', rotation: { x: 0, y: 1.2, z: 0 } })));
    const shown = stage.show(p);
    expect(has(fake.entities[0], PokeInteractable)).toBe(false);
    expect(has(fake.entities[0], OneHandGrabbable)).toBe(false);
    expect(shown.instances[0].object.rotation.y).toBeCloseTo(1.2, 6);
  });

  it('hide destroys entities and balances the loader and registry; discard releases an unshown sentence', async () => {
    const { stage, fake, loader, registry } = setup();
    const p = await stage.prepare(graph(spec('a', { instanceCount: 2 })));
    const shown = stage.show(p);
    await stage.hide(shown);
    await stage.hide(shown); // idempotent
    expect(fake.entities.every((e) => e.destroyed)).toBe(true);
    expect(loader.stats().cacheSize).toBe(0);
    expect(registry.activeIds().size).toBe(0);
    const q = await stage.prepare(graph(spec('a')));
    stage.discard(q);
    stage.discard(q);
    expect(loader.stats().cacheSize).toBe(0);
  });

  it('warns above 12 instances', async () => {
    const { stage, warn } = setup();
    const entities = Array.from({ length: 5 }, (_, i) => spec(`e${i}`, { instanceCount: 3 }));
    const p = await stage.prepare(graph(...entities));
    expect(p.warnings.some((w) => w.includes('15 instances'))).toBe(true);
    expect(warn).toHaveBeenCalled();
    stage.discard(p);
  });

  it('abort releases everything already loaded', async () => {
    const { stage, loader } = setup();
    const ctrl = new AbortController();
    const p = stage.prepare(graph(spec('a'), spec('b')), ctrl.signal);
    ctrl.abort();
    const result = await p;
    stage.discard(result);
    expect(loader.stats().cacheSize).toBe(0);
  });

  it('animates in and out through StageMotion', async () => {
    const fake = makeFakeWorld();
    const motion = new StageMotion();
    const stage = createSentenceStage({
      world: fake.world,
      stageRoot: { childOptions: () => ({ parent: fake.parent as never }), attachChild: () => {} },
      loader: createGlbLoader({ baseUrl: '', fetchGltf: async () => makeFakeGltf().gltf }),
      registry: createEntityRegistry(),
      zone: ZONE,
      motion,
      yieldToMain: async () => {},
    });
    const shown = stage.show(await stage.prepare(graph(spec('a'))), { animate: true });
    expect(motion.activeCount).toBe(1);
    motion.update(1);
    const hiding = stage.hide(shown, { animate: true });
    motion.update(1);
    await hiding;
    expect(fake.entities[0].destroyed).toBe(true);
  });
});

describe('Feature: dynamic-xr-scene-integration, Property 4: loader reference counts balance to zero', () => {
  const urls = ['a', 'b', 'c'];
  const entityArb = fc.record({
    url: fc.constantFrom(...urls),
    count: fc.integer({ min: 1, max: 4 }),
  });
  const sentenceArb = fc.array(entityArb, { minLength: 0, maxLength: 4 });
  const opArb = fc.constantFrom('advance', 'advance', 'discard-next');

  it('holds for any navigation sequence with make-before-break', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(sentenceArb, { minLength: 1, maxLength: 6 }), fc.array(opArb, { maxLength: 8 }), async (sentences, ops) => {
        const { stage, loader, registry, heldAtFetch } = setup();
        const toGraph = (s: Array<{ url: string; count: number }>, tag: number): SceneGraph =>
          graph(...s.map((e, i) => spec(`${e.url}-${tag}-${i}`, { assetUrl: `${e.url}.glb`, instanceCount: e.count })));
        const expectedFor = (s: Array<{ url: string; count: number }>) => {
          const m: Record<string, number> = {};
          for (const e of s) m[`${e.url}.glb`] = (m[`${e.url}.glb`] ?? 0) + e.count;
          return m;
        };
        const sum = (...ms: Record<string, number>[]) => {
          const out: Record<string, number> = {};
          for (const m of ms) for (const [k, v] of Object.entries(m)) out[k] = (out[k] ?? 0) + v;
          return out;
        };

        let current: ReturnType<typeof stage.show> | undefined;
        let currentExpected: Record<string, number> = {};
        let tag = 0;
        const next = (i: number) => sentences[i % sentences.length];

        let idx = 0;
        for (const op of ops.length ? ops : ['advance' as const]) {
          const s = next(idx++);
          const prepared = await stage.prepare(toGraph(s, tag++));
          // While old is still shown, counts are old + new.
          expect(loader.stats().refCounts).toEqual(sum(currentExpected, expectedFor(s)));
          if (op === 'discard-next') {
            stage.discard(prepared);
            expect(loader.stats().refCounts).toEqual(currentExpected);
            continue;
          }
          const shown = stage.show(prepared);
          if (current) await stage.hide(current);
          current = shown;
          currentExpected = expectedFor(s);
          expect(loader.stats().refCounts).toEqual(currentExpected);
        }
        if (current) await stage.hide(current);
        expect(heldAtFetch.every((held) => !held)).toBe(true); // never fetched while retained
        expect(loader.stats().cacheSize).toBe(0);
        expect(loader.stats().inflightCount).toBe(0);
        expect(Object.keys(loader.stats().refCounts)).toHaveLength(0);
        expect(registry.activeIds().size).toBe(0);
      }),
      { numRuns: 100 },
    );
  });
});
