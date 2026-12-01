import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import type { ExperiencePackage, SceneGraph } from '@wonderpages/shared';
import {
  LOADING_INDICATOR_DELAY_MS,
  createSceneDirector,
  type DirectorEvents,
  type DirectorScheduler,
  type DirectorStage,
  type NavResult,
  type PreparedLike,
  type SceneDirector,
  type SceneGraphProjector,
  type ShownLike,
} from './SceneDirector';

// ---------------------------------------------------------------------------
// Fakes
// ---------------------------------------------------------------------------

interface FakePrepared extends PreparedLike {
  instances: { slug: string }[];
  warnings: string[];
}
interface FakeShown extends ShownLike {
  instances: { instanceId: string; slug: string; label: string; interactionType: 'poke' | 'grab' | 'none' }[];
}

/** Stage whose `prepare` is resolved by the test (or immediately when `auto`). Tracks every lifecycle misuse. */
class FakeStage implements DirectorStage<FakePrepared, FakeShown> {
  pending: (() => void)[] = [];
  preparedLive = new Set<FakePrepared>();
  shownLive = new Set<FakeShown>();
  preparedCount = 0;
  shows = 0;
  hides = 0;
  discards = 0;
  misuse: string[] = [];
  failNext = false;
  auto: boolean;

  constructor(auto = false) {
    this.auto = auto;
  }

  prepare(graph: SceneGraph, _signal?: AbortSignal, sentenceId = ''): Promise<FakePrepared> {
    if (this.failNext) {
      this.failNext = false;
      return Promise.reject(new Error('boom'));
    }
    const p: FakePrepared = {
      sentenceId,
      instances: graph.entities.map((e) => ({ slug: e.slug })),
      warnings: [],
    };
    this.preparedLive.add(p);
    this.preparedCount++;
    return new Promise((resolve) => {
      if (this.auto) resolve(p);
      else this.pending.push(() => resolve(p));
    });
  }

  show(prepared: FakePrepared): FakeShown {
    if (!this.preparedLive.delete(prepared)) this.misuse.push(`show of non-prepared ${prepared.sentenceId}`);
    this.shows++;
    const shown: FakeShown = {
      sentenceId: prepared.sentenceId,
      instances: prepared.instances.map((i, n) => ({
        instanceId: `${i.slug}-${n}`,
        slug: i.slug,
        label: i.slug,
        interactionType: 'poke',
      })),
    };
    this.shownLive.add(shown);
    return shown;
  }

  async hide(shown: FakeShown): Promise<void> {
    if (!this.shownLive.delete(shown)) this.misuse.push(`double hide ${shown.sentenceId}`);
    this.hides++;
    await Promise.resolve();
  }

  discard(prepared: FakePrepared): void {
    if (!this.preparedLive.delete(prepared)) this.misuse.push(`discard of non-prepared ${prepared.sentenceId}`);
    this.discards++;
  }

  resolveAt(n: number): void {
    if (this.pending.length === 0) return;
    const [fn] = this.pending.splice(n % this.pending.length, 1);
    fn?.();
  }

  resolveAll(): void {
    const all = this.pending.splice(0);
    for (const fn of all) fn();
  }
}

const fakeProjector: SceneGraphProjector = (_plan, sentenceId) => ({
  graph: {
    entities: [
      {
        slug: `e-${sentenceId}`,
        label: sentenceId,
        assetUrl: 'procedural:box',
        interactionType: 'poke',
        position: { x: 0, y: 0, z: 0 },
        rotation: { x: 0, y: 0, z: 0 },
        scale: 1,
      },
    ],
  },
  warnings: [],
});

function makePackage(count: number): ExperiencePackage {
  const sentences = Array.from({ length: count }, (_, i) => ({
    sentenceId: `s${i}`,
    text: `text ${i}`,
    visibleEntitySlugs: [],
    entities: [],
    activities: [{ id: `a${i}` }],
  }));
  const soundRequirements = sentences.map((s, i) => ({ soundId: `snd${i}`, sentenceIds: [s.sentenceId] }));
  return { plan: { sentences, assetRequirements: [], soundRequirements }, assets: {}, sounds: {} } as unknown as ExperiencePackage;
}

const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

/** Resolves prepares until nothing is pending for two consecutive ticks. */
async function drain(stage: FakeStage): Promise<void> {
  for (let n = 0; n < 500; n++) {
    stage.resolveAll();
    await tick();
    if (stage.pending.length === 0) {
      await tick();
      if (stage.pending.length === 0) return;
    }
  }
  throw new Error('drain did not settle');
}

const noopScheduler: DirectorScheduler = { setTimeout: () => 0, clearTimeout: () => undefined };

function setup(count: number, auto = false) {
  const stage = new FakeStage(auto);
  const director = createSceneDirector({
    stage,
    toSceneGraph: fakeProjector,
    scheduler: noopScheduler,
    warn: () => undefined,
  });
  return { stage, director, pkg: makePackage(count) };
}

// ---------------------------------------------------------------------------
// Property 3
// ---------------------------------------------------------------------------

type Cmd =
  | { t: 'goTo'; i: number }
  | { t: 'next' }
  | { t: 'previous' }
  | { t: 'restart' }
  | { t: 'resolve'; n: number }
  | { t: 'tick' };

describe('SceneDirector properties', () => {
  // Feature: dynamic-xr-scene-integration, Property 3: Director index and entity invariants
  // **Validates: Requirements 4.7, 5.2, 5.4, 5.5, 5.6, 5.7**
  it('Feature: dynamic-xr-scene-integration, Property 3: Director index and entity invariants', async () => {
    const scenario = fc
      .integer({ min: 1, max: 8 })
      .chain((count) =>
        fc.record({
          count: fc.constant(count),
          start: fc.integer({ min: 0, max: count - 1 }),
          cmds: fc.array(
            fc.oneof(
              { weight: 3, arbitrary: fc.integer({ min: -2, max: count + 1 }).map((i): Cmd => ({ t: 'goTo', i })) },
              { weight: 3, arbitrary: fc.constant<Cmd>({ t: 'next' }) },
              { weight: 2, arbitrary: fc.constant<Cmd>({ t: 'previous' }) },
              { weight: 1, arbitrary: fc.constant<Cmd>({ t: 'restart' }) },
              { weight: 4, arbitrary: fc.nat(20).map((n): Cmd => ({ t: 'resolve', n })) },
              { weight: 2, arbitrary: fc.constant<Cmd>({ t: 'tick' }) },
            ),
            { maxLength: 30 },
          ),
        }),
      );

    await fc.assert(
      fc.asyncProperty(scenario, async ({ count, start, cmds }) => {
        const { stage, director, pkg } = setup(count);
        const states: DirectorEvents['state-changed'][] = [];
        let endEvents = 0;
        director.on('state-changed', (s) => states.push(s));
        director.on('end-reached', () => endEvents++);

        let requested = start;
        let expectedEnds = 0;
        const calls: Promise<NavResult>[] = [];
        let lastAccepted: Promise<NavResult> = director.load(pkg, start);
        calls.push(lastAccepted);

        for (const cmd of cmds) {
          switch (cmd.t) {
            case 'goTo': {
              const p = director.goTo(cmd.i);
              calls.push(p);
              if (cmd.i >= 0 && cmd.i < count) {
                requested = cmd.i;
                lastAccepted = p;
              } else {
                expect(await p).toEqual({ ok: false, code: 'OUT_OF_RANGE' });
              }
              break;
            }
            case 'next': {
              const p = director.next();
              calls.push(p);
              if (requested + 1 < count) {
                requested += 1;
                lastAccepted = p;
              } else expectedEnds++;
              break;
            }
            case 'previous': {
              const p = director.previous();
              calls.push(p);
              if (requested > 0) {
                requested -= 1;
                lastAccepted = p;
              }
              break;
            }
            case 'restart': {
              const p = director.restart();
              calls.push(p);
              requested = 0;
              lastAccepted = p;
              break;
            }
            case 'resolve':
              stage.resolveAt(cmd.n);
              break;
            case 'tick':
              await tick();
              break;
          }
        }

        await drain(stage);
        const results = await Promise.all(calls);
        void results;

        // The last accepted request wins and succeeds.
        expect(await lastAccepted).toEqual({ ok: true, index: requested });
        const state = director.getState();
        expect(state.status === 'ready' || state.status === 'ended').toBe(true);
        expect(state.index).toBe(requested);
        expect(state.entities.map((e) => e.slug)).toEqual([`e-s${requested}`]);

        // Exactly one sentence is shown, and it is the planned one.
        expect(stage.shownLive.size).toBe(1);
        const [shown] = [...stage.shownLive];
        expect(shown?.sentenceId).toBe(`s${requested}`);
        expect(shown?.instances.map((i) => i.slug)).toEqual([`e-s${requested}`]);

        // Retained prepared sentences are neighbours only, one per index.
        const retained = [...stage.preparedLive].map((p) => Number(p.sentenceId.slice(1)));
        expect(new Set(retained).size).toBe(retained.length);
        for (const r of retained) expect(Math.abs(r - requested) === 1).toBe(true);

        // Indexes stay in range in every published state; end-reached count matches.
        for (const s of states) {
          expect(s.count).toBe(count);
          expect(s.index >= 0 && s.index < count).toBe(true);
        }
        expect(endEvents).toBe(expectedEnds);

        // After dispose every prepared sentence was shown or discarded, and every show was hidden once.
        await director.dispose();
        expect(stage.preparedLive.size).toBe(0);
        expect(stage.shownLive.size).toBe(0);
        expect(stage.misuse).toEqual([]);
        expect(stage.hides).toBe(stage.shows);
        expect(stage.shows + stage.discards).toBe(stage.preparedCount);
      }),
      { numRuns: 120 },
    );
  }, 60_000);
});

// ---------------------------------------------------------------------------
// Unit tests
// ---------------------------------------------------------------------------

function record(director: SceneDirector): string[] {
  const log: string[] = [];
  director.on('sentence-will-change', (p) => log.push(`will-change ${p.from}->${p.to}`));
  director.on('state-changed', (s) => log.push(`state ${s.status}@${s.index}`));
  director.on('sentence-ready', (s) => log.push(`ready@${s.index}`));
  director.on('end-reached', (p) => log.push(`end@${p.index}`));
  director.on('error', (e) => log.push(`error ${e.code}`));
  return log;
}

describe('SceneDirector events', () => {
  it('emits will-change, loading, ready state and sentence-ready in order', async () => {
    const { director, pkg } = setup(3, true);
    await director.load(pkg, 0);
    const log = record(director);
    expect(await director.goTo(2)).toEqual({ ok: true, index: 2 });
    expect(log).toEqual(['will-change 0->2', 'state loading@0', 'state ready@2', 'ready@2']);
    await director.dispose();
  });

  it('emits end-reached on the last sentence, keeps it, and reports ended', async () => {
    const { director, pkg, stage } = setup(2, true);
    await director.load(pkg, 1);
    const log = record(director);
    expect(await director.next()).toEqual({ ok: true, index: 1 });
    expect(log).toEqual(['end@1', 'state ended@1']);
    expect(director.getState().status).toBe('ended');
    expect(stage.shownLive.size).toBe(1);
    await director.dispose();
  });

  it('stays at 0 on previous() without events or stage work', async () => {
    const { director, pkg, stage } = setup(2, true);
    await director.load(pkg, 0);
    const shows = stage.shows;
    const log = record(director);
    expect(await director.previous()).toEqual({ ok: true, index: 0 });
    expect(log).toEqual([]);
    expect(stage.shows).toBe(shows);
    await director.dispose();
  });

  it('emits error on a prepare failure and keeps the previous sentence shown', async () => {
    const { director, pkg, stage } = setup(3, true);
    await director.load(pkg, 0);
    const log = record(director);
    stage.failNext = true;
    // The prefetched neighbour would hide the failure; ask for a sentence with no prepared slot.
    expect(await director.goTo(2)).toEqual({ ok: false, code: 'PREPARE_FAILED' });
    expect(log).toEqual(['will-change 0->2', 'state loading@0', 'error PREPARE_FAILED', 'state ready@0']);
    expect(director.getState().index).toBe(0);
    expect([...stage.shownLive].map((s) => s.sentenceId)).toEqual(['s0']);
    await director.dispose();
  });

  it('returns OUT_OF_RANGE without events or state change', async () => {
    const { director, pkg } = setup(2, true);
    await director.load(pkg, 0);
    const log = record(director);
    const before = director.getState();
    for (const bad of [-1, 2, 0.5, Number.NaN]) {
      expect(await director.goTo(bad)).toEqual({ ok: false, code: 'OUT_OF_RANGE' });
    }
    expect(log).toEqual([]);
    expect(director.getState()).toEqual(before);
    await director.dispose();
  });

  it('unsubscribe stops delivery and a throwing handler does not break navigation', async () => {
    const { director, pkg } = setup(2, true);
    await director.load(pkg, 0);
    const seen: string[] = [];
    const off = director.on('sentence-ready', () => seen.push('a'));
    director.on('sentence-ready', () => {
      throw new Error('handler bug');
    });
    off();
    expect(await director.next()).toEqual({ ok: true, index: 1 });
    expect(seen).toEqual([]);
    await director.dispose();
  });
});

describe('SceneDirector behaviour', () => {
  it('three rapid next() calls end on sentence 3 with one shown sentence and no leaks', async () => {
    const { director, pkg, stage } = setup(5);
    const loading = director.load(pkg, 0);
    await drain(stage);
    await loading;
    const results = [director.next(), director.next(), director.next()];
    await drain(stage);
    const settled = await Promise.all(results);
    expect(settled[2]).toEqual({ ok: true, index: 3 });
    expect(settled[0]).toEqual({ ok: false, code: 'SUPERSEDED' });
    expect([...stage.shownLive].map((s) => s.sentenceId)).toEqual(['s3']);
    await director.dispose();
    expect(stage.misuse).toEqual([]);
    expect(stage.preparedLive.size).toBe(0);
    expect(stage.shownLive.size).toBe(0);
  });

  it('prepares the new sentence before hiding the old one', async () => {
    const { director, pkg, stage } = setup(3);
    const loading = director.load(pkg, 0);
    await drain(stage);
    await loading;
    const hidesBefore = stage.hides;
    const nav = director.goTo(2);
    await tick();
    expect(stage.hides).toBe(hidesBefore); // still preparing; old sentence untouched
    expect([...stage.shownLive].map((s) => s.sentenceId)).toEqual(['s0']);
    await drain(stage);
    await nav;
    expect([...stage.shownLive].map((s) => s.sentenceId)).toEqual(['s2']);
    await director.dispose();
  });

  it('prefetches neighbours sequentially and discards ones that leave the window', async () => {
    const { director, pkg, stage } = setup(6);
    const loading = director.load(pkg, 2);
    await tick();
    stage.resolveAll(); // the target itself
    await loading;
    await tick();
    expect(stage.pending.length).toBe(1); // only the first neighbour is being prepared
    stage.resolveAll();
    await tick();
    expect(stage.pending.length).toBe(1); // then the second
    await drain(stage);
    expect([...stage.preparedLive].map((p) => p.sentenceId).sort()).toEqual(['s1', 's3']);

    const nav = director.goTo(5); // far jump: s1 and s3 are outside the new window
    await tick();
    expect([...stage.preparedLive].map((p) => p.sentenceId).sort()).toEqual(['s5']); // s1 and s3 discarded; only the in-flight target remains
    await drain(stage);
    await nav;
    expect([...stage.shownLive].map((s) => s.sentenceId)).toEqual(['s5']);
    await director.dispose();
    expect(stage.misuse).toEqual([]);
  });

  it('shows the loading indicator only after 300 ms of waiting, and hides it when ready', async () => {
    const timers: { fn: () => void; ms: number; cleared: boolean }[] = [];
    const scheduler: DirectorScheduler = {
      setTimeout: (fn, ms) => {
        const t = { fn, ms, cleared: false };
        timers.push(t);
        return t;
      },
      clearTimeout: (h) => {
        (h as { cleared: boolean }).cleared = true;
      },
    };
    const calls: string[] = [];
    const stage = new FakeStage();
    const director = createSceneDirector({
      stage,
      toSceneGraph: fakeProjector,
      scheduler,
      loadingIndicator: { show: () => calls.push('show'), hide: () => calls.push('hide') },
      warn: () => undefined,
    });
    const loading = director.load(makePackage(2), 0);
    await tick();
    expect(timers[0]?.ms).toBe(LOADING_INDICATOR_DELAY_MS);
    expect(calls).toEqual([]);
    timers[0]?.fn();
    expect(calls).toEqual(['show']);
    await drain(stage);
    await loading;
    expect(calls).toEqual(['show', 'hide']);

    // A fast load never shows it.
    const fast = director.goTo(1);
    await drain(stage);
    await fast;
    expect(timers[1]?.cleared).toBe(true);
    expect(calls).toEqual(['show', 'hide']);
    await director.dispose();
  });

  it('getSentence returns the plan activities and sound ids unchanged', async () => {
    const { director, pkg } = setup(2, true);
    expect(director.getSentence()).toBeUndefined();
    await director.load(pkg, 1);
    const sentence = director.getSentence();
    expect(sentence?.activities).toBe(pkg.plan.sentences[1]?.activities);
    expect(sentence?.soundIds).toEqual(['snd1']);
    await director.dispose();
  });

  it('restart rebuilds sentence 0 even when it is shown; calls after dispose return DISPOSED', async () => {
    const { director, pkg, stage } = setup(2, true);
    await director.load(pkg, 0);
    const shows = stage.shows;
    expect(await director.restart()).toEqual({ ok: true, index: 0 });
    expect(stage.shows).toBe(shows + 1);
    expect(stage.shownLive.size).toBe(1);
    await director.dispose();
    expect(await director.next()).toEqual({ ok: false, code: 'DISPOSED' });
    expect(stage.misuse).toEqual([]);
  });

  it('returns NOT_LOADED before load', async () => {
    const { director } = setup(1, true);
    expect(await director.goTo(0)).toEqual({ ok: false, code: 'NOT_LOADED' });
    expect(await director.next()).toEqual({ ok: false, code: 'NOT_LOADED' });
  });
});

// ---------------------------------------------------------------------------
// Resource accounting: the sentence just left stays retained
// ---------------------------------------------------------------------------

/** Models the loader cache: a slug is fetched when its reference count goes from 0 to 1. */
class RefCountingStage extends FakeStage {
  refs = new Map<string, number>();
  fetches = new Map<string, number>();

  constructor() {
    super(true);
  }

  private acquire(slug: string): void {
    const n = this.refs.get(slug) ?? 0;
    if (n === 0) this.fetches.set(slug, (this.fetches.get(slug) ?? 0) + 1);
    this.refs.set(slug, n + 1);
  }

  private release(slug: string): void {
    this.refs.set(slug, (this.refs.get(slug) ?? 0) - 1);
  }

  override async prepare(graph: SceneGraph, signal?: AbortSignal, sentenceId = ''): Promise<FakePrepared> {
    const p = await super.prepare(graph, signal, sentenceId);
    for (const i of p.instances) this.acquire(i.slug);
    return p;
  }

  override discard(prepared: FakePrepared): void {
    super.discard(prepared);
    for (const i of prepared.instances) this.release(i.slug);
  }

  override async hide(shown: FakeShown): Promise<void> {
    for (const i of shown.instances) this.release(i.slug);
    await super.hide(shown);
  }
}

describe('SceneDirector resource retention', () => {
  it('does not fetch again on next() then previous() (the sentence left stays retained)', async () => {
    const stage = new RefCountingStage();
    const director = createSceneDirector({
      stage,
      toSceneGraph: fakeProjector,
      scheduler: noopScheduler,
      warn: () => undefined,
    });
    await director.load(makePackage(4), 1);
    await director.next();
    await director.previous();
    await director.next();
    await director.previous();
    await tick();

    // The sentences between which we moved back and forth were each fetched exactly once.
    // (e-s0 leaves the window while at sentence 2, so it is legitimately fetched again later.)
    for (const slug of ['e-s1', 'e-s2']) expect(stage.fetches.get(slug)).toBe(1);
    // The loader reference counts never went negative.
    for (const n of stage.refs.values()) expect(n).toBeGreaterThanOrEqual(0);

    await director.dispose();
    expect(stage.misuse).toEqual([]);
    expect([...stage.refs.values()].every((n) => n === 0)).toBe(true);
  });
});
