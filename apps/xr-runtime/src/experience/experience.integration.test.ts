// Integration test for the dynamic experience wiring (task 8.3).
// A fake World (createTransformEntity only) with the REAL StageRoot, SentenceStage, SceneDirector,
// generation-engine `toSceneGraph` (through `projectSceneGraph`), GlbLoader (injected counting
// fetcher), EntityRegistry, TestControls and StatusPanel. The package is built in memory and is not
// the farm page: nothing here is book content from the repository.
// **Validates: Requirements 3.1, 3.2, 3.6, 3.8, 5.7, 7.3**
import { describe, expect, it, vi } from 'vitest';
import type { Object3D } from 'three';
import type { GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { OneHandGrabbable, PokeInteractable, type World } from '@iwsdk/core';
import type { ExperiencePackage } from '@wonderpages/shared';
import { comfortZoneFromReachBox } from '@wonderpages/xr-behaviors';
import { DEFAULT_STAGE_CONFIG } from '@wonderpages/generation-engine/browser';
import { EntityIdTag } from '../components/EntityIdTag';
import { createSceneDirector, type SceneDirector } from '../director/SceneDirector';
import { createEntityRegistry } from '../EntityRegistry';
import { createGlbLoader } from '../GlbLoader';
import { createSentenceStage } from '../stage/SentenceStage';
import { createStageRoot } from '../stage/StageRoot';
import { emitInteraction } from '../systems/InteractionSystem';
import { makeFakeGltf } from '../testing/fakeGltf';
import { createStatusPanel, NEUTRAL_CONTINUE_MESSAGE } from '../ui/StatusPanel';
import { playCurrentSound } from '../audio/playCurrentSound';
import { NAV_IDS, createNavControls } from '../ui/NavControls';
import { createSentencePanel } from '../ui/SentencePanel';
import { projectSceneGraph } from './startExperience';

interface FakeEntity {
  object3D: Object3D;
  parent?: unknown;
  components: Array<{ component: unknown; data?: Record<string, unknown> }>;
  destroyed: boolean;
}

function makeFakeWorld() {
  const entities: FakeEntity[] = [];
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
  return { world, entities };
}

// ---- an in-memory package that is not the farm page ------------------------------------------

const FILES = '/api/experiences/book-x/page-9/files';
const entity = (slug: string, interactionType: string, instanceCount: number, x = 0) => ({
  slug,
  label: slug,
  interactionType,
  heightMeters: 0.25,
  position: { x, y: 0.9, z: -0.55 },
  footprint: { widthMeters: 0.2 * instanceCount, depthMeters: 0.2 },
  instanceCount,
});

function makePackage(): ExperiencePackage {
  const sentence = (id: string, entities: unknown[]) => ({
    sentenceId: id,
    text: `Text of ${id}.`,
    entities,
    activities: [{ id: `act-${id}` }],
  });
  return {
    bookId: 'book-x',
    pageId: 'page-9',
    plan: {
      sentences: [
        sentence('s-1', [entity('owl', 'grab', 3, -0.2), entity('lamp', 'poke', 1, 0.3)]),
        sentence('s-2', [entity('lamp', 'poke', 1), entity('tree', 'none', 2, -0.3), entity('ball', 'poke', 1, 0.4)]),
        sentence('s-3', [entity('tree', 'none', 2)]),
      ],
      assetRequirements: [
        { assetId: 'owl-asset', entitySlugs: ['owl'] },
        { assetId: 'lamp-asset', entitySlugs: ['lamp'] },
        { assetId: 'tree-asset', entitySlugs: ['tree'] },
        { assetId: 'ball-asset', entitySlugs: ['ball'] },
      ],
      soundRequirements: [
        { soundId: 'owl-sound', sentenceIds: ['s-1'] },
        { soundId: 'lamp-sound', sentenceIds: ['s-1', 's-2'] },
      ],
    },
    assets: {
      'owl-asset': { url: `${FILES}/assets/owl.glb` },
      'lamp-asset': { url: `${FILES}/assets/lamp.glb`, forwardYawOffsetDegrees: 90 },
      'tree-asset': { url: `${FILES}/assets/tree.glb` },
      'ball-asset': { url: 'procedural:sphere?color=ff8800' },
    },
    sounds: {},
  } as unknown as ExperiencePackage;
}

const ZONE = comfortZoneFromReachBox(DEFAULT_STAGE_CONFIG.reachBox);

function setup() {
  const fake = makeFakeWorld();
  const registry = createEntityRegistry();
  const fetched: string[] = [];
  const loader = createGlbLoader({
    baseUrl: '',
    fetchGltf: async (url: string): Promise<GLTF> => {
      fetched.push(url);
      return makeFakeGltf().gltf;
    },
  });
  const stageRoot = createStageRoot(fake.world, {
    plannedSurfaceHeightMeters: DEFAULT_STAGE_CONFIG.surfaceHeightMeters,
  });
  const stage = createSentenceStage({
    world: fake.world,
    stageRoot,
    loader,
    registry,
    zone: ZONE,
    yieldToMain: async () => {},
    warn: () => undefined,
  });
  const statusPanel = createStatusPanel({ stageRoot, position: { x: 0, y: 1.4, z: -0.55 } });
  const director = createSceneDirector({
    stage,
    toSceneGraph: projectSceneGraph,
    loadingIndicator: statusPanel,
    animate: false,
    warn: () => undefined,
  });
  return { fake, registry, loader, stageRoot, director, statusPanel, fetched };
}

const has = (e: FakeEntity, c: unknown) => e.components.some((x) => x.component === c);
const tagOf = (e: FakeEntity) => e.components.find((c) => c.component === EntityIdTag)?.data?.value as string | undefined;

/** Live entities that carry a registry-resolved id (excludes the stage root and the controls). */
function liveInstances(entities: FakeEntity[]): FakeEntity[] {
  return entities.filter((e) => !e.destroyed && tagOf(e) !== undefined);
}

function expectSentence(
  s: ReturnType<typeof setup>,
  expected: Array<{ slug: string; count: number; type: 'poke' | 'grab' | 'none' }>,
) {
  const live = liveInstances(s.fake.entities);
  const total = expected.reduce((n, e) => n + e.count, 0);
  expect(live).toHaveLength(total);

  const ids = live.map(tagOf) as string[];
  expect(new Set(ids).size).toBe(ids.length); // one distinct id per instance

  const state = s.director.getState();
  expect(state.entities.map((e) => e.slug)).toEqual(expected.map((e) => e.slug));
  for (const exp of expected) {
    const entry = state.entities.find((e) => e.slug === exp.slug)!;
    expect(entry.instanceIds).toHaveLength(exp.count);
    expect(entry.interactionType).toBe(exp.type);
    // First instance is the slug's id; later ones are `slug#n`.
    expect(entry.instanceIds).toEqual(
      Array.from({ length: exp.count }, (_, i) => s.registry.resolve(i === 0 ? exp.slug : `${exp.slug}#${i + 1}`)),
    );
    for (const id of entry.instanceIds) {
      const e = live.find((x) => tagOf(x) === id)!;
      expect(e, id).toBeDefined();
      expect(has(e, PokeInteractable)).toBe(exp.type === 'poke');
      expect(has(e, OneHandGrabbable)).toBe(exp.type === 'grab');
    }
  }
  // Every entity of the sentence lives under the stage root.
  for (const e of live) expect(e.parent).toBe(s.stageRoot.entity);
}

describe('dynamic experience (fake world, real stage, director and loader)', () => {
  it('shows each sentence of an in-memory package with the planned instances and interactables', async () => {
    const s = setup();
    expect(await s.director.load(makePackage(), 0)).toEqual({ ok: true, index: 0 });
    expectSentence(s, [
      { slug: 'owl', count: 3, type: 'grab' },
      { slug: 'lamp', count: 1, type: 'poke' },
    ]);

    expect(await s.director.next()).toEqual({ ok: true, index: 1 });
    expectSentence(s, [
      { slug: 'lamp', count: 1, type: 'poke' },
      { slug: 'tree', count: 2, type: 'none' },
      { slug: 'ball', count: 1, type: 'poke' },
    ]);

    expect(await s.director.next()).toEqual({ ok: true, index: 2 });
    expectSentence(s, [{ slug: 'tree', count: 2, type: 'none' }]);

    // The scene graph went through generation-engine's toSceneGraph: every GLB URL is a manifest URL.
    expect(s.fetched.every((u) => u.startsWith(`${FILES}/assets/`))).toBe(true);
    await s.director.dispose();
  });

  it('fetches each GLB once while held, reuses it across sentences, and never fetches procedural entities', async () => {
    const s = setup();
    await s.director.load(makePackage(), 0);
    await s.director.next();
    await s.director.next();
    await s.director.previous();
    await s.director.previous();
    await s.director.goTo(2);
    // Sentences 0..2 are all within one step of each other's window except 0 <-> 2: tolerate
    // refetch of owl only (it leaves the window while sentence 2 is shown).
    for (const slug of ['lamp', 'tree']) {
      expect(s.fetched.filter((u) => u.endsWith(`${slug}.glb`)), slug).toHaveLength(1);
    }
    expect(s.fetched.some((u) => u.includes('procedural'))).toBe(false);
    expect(s.fetched.some((u) => u.includes('ball'))).toBe(false);
    await s.director.dispose();
  });

  it('ends on the right sentence after rapid navigation, with no leftover entities', async () => {
    const s = setup();
    await s.director.load(makePackage(), 0);
    const calls = [s.director.next(), s.director.next(), s.director.previous(), s.director.goTo(2), s.director.restart()];
    await Promise.all(calls);
    expect(s.director.getState().index).toBe(0);
    expectSentence(s, [
      { slug: 'owl', count: 3, type: 'grab' },
      { slug: 'lamp', count: 1, type: 'poke' },
    ]);
    await s.director.dispose();
  });

  it('tears down to zero entities, balanced loader references and an empty registry', async () => {
    const s = setup();
    const pkg = makePackage();
    await s.director.load(pkg, 0);
    await s.director.next();
    await s.director.next();
    expect(s.loader.stats().cacheSize).toBeGreaterThan(0);

    await s.director.dispose();
    expect(liveInstances(s.fake.entities)).toHaveLength(0);
    expect(s.registry.activeIds().size).toBe(0);
    const stats = s.loader.stats();
    expect(stats.cacheSize).toBe(0);
    expect(stats.inflightCount).toBe(0);
    expect(stats.refCounts).toEqual({});
    s.statusPanel.dispose();
    s.stageRoot.dispose();
    expect(s.fake.entities.every((e) => e.destroyed)).toBe(true);
  });
});

describe('navigation controls and status panel', () => {
  function withNav(s: ReturnType<typeof setup>) {
    const panel = createSentencePanel({
      world: s.fake.world,
      stageRoot: s.stageRoot,
      zone: ZONE,
      eyeHeight: DEFAULT_STAGE_CONFIG.surfaceHeightMeters + 0.45,
      navRowHeight: ZONE.maxHeight - 0.1,
    });
    const nav = createNavControls({ world: s.fake.world, mount: panel.mount, y: 0, director: s.director });
    return { panel, nav };
  }

  it('builds Back, Next and Restart poke buttons under the sentence panel, in front of the child', async () => {
    const s = setup();
    const { panel, nav } = withNav(s);
    expect(nav.buttons.map((b) => b.action).sort()).toEqual(['next', 'previous', 'restart']);
    for (const b of nav.buttons) {
      const e = s.fake.entities.find((x) => x.object3D === b.mesh)!;
      expect(e.parent).toBe(panel.entity);
      expect(has(e, PokeInteractable)).toBe(true);
      expect(tagOf(e)).toBe(NAV_IDS[b.action]);
    }
    // The panel is a child of the stage root and sits on the far edge of the comfort zone.
    expect(s.fake.entities.find((x) => x.object3D === panel.group)!.parent).toBe(s.stageRoot.entity);
    expect(panel.group.position.z).toBe(ZONE.minZ);
    nav.dispose();
    panel.dispose();
    await s.director.dispose();
  });

  it('pokes drive the director; other events and ids do nothing', async () => {
    const s = setup();
    const { panel, nav } = withNav(s);
    await s.director.load(makePackage(), 0);

    emitInteraction({ entityId: NAV_IDS.next, type: 'poke' });
    await vi.waitFor(() => expect(s.director.getState().index).toBe(1));
    emitInteraction({ entityId: NAV_IDS.previous, type: 'poke' });
    await vi.waitFor(() => expect(s.director.getState().index).toBe(0));
    emitInteraction({ entityId: NAV_IDS.next, type: 'poke' });
    await vi.waitFor(() => expect(s.director.getState().index).toBe(1));
    emitInteraction({ entityId: NAV_IDS.restart, type: 'poke' });
    await vi.waitFor(() => expect(s.director.getState().index).toBe(0));

    emitInteraction({ entityId: NAV_IDS.next, type: 'grab' });
    emitInteraction({ entityId: 'owl', type: 'poke' });
    await new Promise((r) => setTimeout(r, 5));
    expect(s.director.getState().index).toBe(0);

    nav.dispose();
    expect(nav.buttons.every((b) => s.fake.entities.find((e) => e.object3D === b.mesh)!.destroyed)).toBe(true);
    emitInteraction({ entityId: NAV_IDS.next, type: 'poke' }); // unsubscribed
    await new Promise((r) => setTimeout(r, 5));
    expect(s.director.getState().index).toBe(0);
    panel.dispose();
    await s.director.dispose();
  });

  it('plays nothing for a sentence without sounds and honours an explicit sound id', async () => {
    const play = vi.fn(async () => 'playing' as const);
    const noSound = { getSentence: () => ({ activities: [], soundIds: [] }) } as Pick<SceneDirector, 'getSentence'>;
    expect(await playCurrentSound(noSound, { play, unlock: async () => undefined })).toBe('unavailable');
    expect(play).not.toHaveBeenCalled();
    await playCurrentSound(noSound, { play, unlock: async () => undefined }, 'x-sound');
    expect(play).toHaveBeenCalledWith('x-sound');
  });

  it('status panel shows dots while loading, a neutral message over them, and hides again', () => {
    const s = setup();
    const p = s.statusPanel;
    expect(p.view).toBe('hidden');
    expect(p.mesh.visible).toBe(false);
    p.show();
    expect(p.view).toBe('loading');
    p.showMessage(NEUTRAL_CONTINUE_MESSAGE);
    expect(p.view).toBe('message');
    expect(p.message).not.toMatch(/error|fail|code|\d/i);
    p.clearMessage();
    expect(p.view).toBe('loading');
    p.hide();
    expect(p.view).toBe('hidden');
    expect(p.mesh.visible).toBe(false);
    p.dispose();
  });
});
