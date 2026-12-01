// SceneDirector: owns the current sentence of an Experience_Package.
//
// This is the single interface Spec 6 (speech progression) and Spec 7 (activities) call. It knows
// nothing about rendering: a `DirectorStage` (in production the `SentenceStage`) turns a SceneGraph
// into entities, and `toSceneGraph` is injected. No Three.js or IWSDK imports.
//
// Navigation model
//   - Every accepted navigation takes a request token. Latest wins: when the token is stale after
//     an await, the call returns `SUPERSEDED` and releases nothing it does not own.
//   - Make-before-break: the target is prepared while the old sentence stays visible and
//     interactive; it is shown first and the old one hidden afterwards, so shared assets stay cached.
//   - Window retention: prepared (not yet shown) sentences are kept for index-1 and index+1 only.
//     Others are aborted or discarded as soon as a navigation or commit makes them stale.
//   - Prefetch: after a sentence is ready, the neighbours are prepared in the background, one at a
//     time, and only while no navigation is pending.
//   - Loading indicator: shown when a navigation has been pending for more than 300 ms.
//
// Ownership invariant (no leaks, no double hide): a prepared sentence is owned by exactly one
// "slot" until it is consumed by `show` (then by `current`) or released (`discard`). A shown
// sentence is hidden exactly once, by the commit that replaces it, `load`, or `dispose`.
import type { AssetManifest, CompiledActivity, ExperiencePackage, ScenePlan, SceneGraph } from '@wonderpages/shared';

/** Delay before the loading indicator is shown. */
export const LOADING_INDICATOR_DELAY_MS = 300;

export type DirectorStatus = 'idle' | 'loading' | 'ready' | 'ended' | 'error';

export interface DirectorEntityState {
  slug: string;
  label: string;
  /** One id per instance (the first is `resolve(slug)`, later ones `resolve("slug#n")`). */
  instanceIds: string[];
  interactionType: 'poke' | 'grab' | 'none';
}

export interface DirectorState {
  status: DirectorStatus;
  /** Index of the shown sentence (0 before anything is shown). */
  index: number;
  /** Sentence count of the loaded package (0 before `load`). */
  count: number;
  sentenceId?: string;
  text?: string;
  entities: DirectorEntityState[];
}

export type NavFailureCode =
  | 'OUT_OF_RANGE'
  | 'NOT_LOADED'
  | 'SUPERSEDED'
  | 'DISPOSED'
  | 'PREPARE_FAILED'
  /** Navigation is refused while the director is suspended (activities are running). */
  | 'SUSPENDED';

/**
 * `ok` means the requested sentence is shown (or, for `next()` on the last sentence and
 * `previous()` on the first, that the current sentence was kept). `PREPARE_FAILED` means the
 * stage threw; the previous sentence stays shown and an `error` event was emitted.
 */
export type NavResult = { ok: true; index: number } | { ok: false; code: NavFailureCode };

export interface DirectorSentence {
  /** The compiled activities of the current sentence, exactly as in the plan (same references). */
  activities: CompiledActivity[];
  /** Sound ids of the plan's sound requirements that list this sentence. */
  soundIds: string[];
}

export interface DirectorEvents {
  'state-changed': DirectorState;
  /** `from` is -1 when nothing is shown yet. */
  'sentence-will-change': { from: number; to: number };
  /** Emitted once the new sentence is shown and the old one is gone. */
  'sentence-ready': DirectorState;
  'end-reached': { index: number };
  /** The shown sentence was hidden because activities took over the stage. */
  suspended: { index: number };
  /** The suspended sentence is being shown again. */
  resumed: { index: number };
  error: { code: string; message: string; sentenceId?: string };
}

export interface SceneDirector {
  /** Replaces any previous package and shows `startIndex`. */
  load(pkg: ExperiencePackage, startIndex?: number): Promise<NavResult>;
  /** Out-of-range (or non-integer) indexes return `OUT_OF_RANGE` and change nothing. */
  goTo(index: number): Promise<NavResult>;
  /** Relative to the last accepted request, so rapid presses accumulate. On the last sentence emits `end-reached`. */
  next(): Promise<NavResult>;
  /** Relative to the last accepted request. On the first sentence it stays and returns ok at 0. */
  previous(): Promise<NavResult>;
  /** Rebuilds sentence 0 from scratch, even when it is already shown. */
  restart(): Promise<NavResult>;
  getState(): DirectorState;
  getSentence(): DirectorSentence | undefined;
  /** Returns an unsubscribe function. A throwing handler never breaks the director. */
  on<E extends keyof DirectorEvents>(event: E, handler: (payload: DirectorEvents[E]) => void): () => void;
  /**
   * Hides the shown sentence (its entities and loader references are released) and refuses
   * navigation until `resume()`. Pending navigations are superseded. Idempotent.
   */
  suspend(): Promise<void>;
  /** Shows the sentence that was shown at `suspend()` (or `atIndex`). No-op when not suspended. */
  resume(atIndex?: number): Promise<NavResult>;
  readonly suspended: boolean;
  /** Idempotent. Hides the shown sentence, discards prepared ones, clears subscriptions. */
  dispose(): Promise<void>;
}

/** What the director needs from a prepared sentence. `SentenceStage`'s type satisfies it. */
export interface PreparedLike {
  readonly sentenceId: string;
  readonly instances: readonly unknown[];
  readonly warnings: readonly string[];
}

/** What the director needs from a shown sentence. `SentenceStage`'s type satisfies it. */
export interface ShownLike {
  readonly sentenceId: string;
  readonly instances: readonly {
    readonly instanceId: string;
    readonly slug: string;
    readonly label: string;
    readonly interactionType: 'poke' | 'grab' | 'none';
  }[];
}

export interface DirectorStage<P extends PreparedLike, S extends ShownLike> {
  prepare(graph: SceneGraph, signal?: AbortSignal, sentenceId?: string): Promise<P>;
  show(prepared: P, opts?: { animate?: boolean }): S;
  hide(shown: S, opts?: { animate?: boolean }): Promise<void>;
  discard(prepared: P): void;
}

/** Shape of `toSceneGraph` from generation-engine (structurally). */
export type SceneGraphProjector = (
  plan: ScenePlan,
  sentenceId: string,
  manifest: AssetManifest,
) => { graph: SceneGraph; warnings: readonly { message: string }[] };

export interface LoadingIndicator {
  show(): void;
  hide(): void;
}

export interface DirectorScheduler {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface SceneDirectorOptions<P extends PreparedLike, S extends ShownLike> {
  stage: DirectorStage<P, S>;
  toSceneGraph: SceneGraphProjector;
  loadingIndicator?: LoadingIndicator;
  /** Defaults to the global timers. */
  scheduler?: DirectorScheduler;
  /** Scale in/out animation on swaps. Defaults to true. */
  animate?: boolean;
  warn?: (message: string) => void;
}

type SlotResult<P> = { ok: true; prepared: P } | { ok: false; message: string };

interface Slot<P> {
  readonly index: number;
  readonly controller: AbortController;
  readonly projectorWarnings: string[];
  expectedEntities: number;
  prepared?: P;
  released: boolean;
  promise: Promise<SlotResult<P>>;
}

const defaultScheduler: DirectorScheduler = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
};

const errorMessage = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export function createSceneDirector<P extends PreparedLike, S extends ShownLike>(
  options: SceneDirectorOptions<P, S>,
): SceneDirector {
  const { stage, toSceneGraph, loadingIndicator } = options;
  const scheduler = options.scheduler ?? defaultScheduler;
  const animate = options.animate ?? true;
  const warn = options.warn ?? ((m: string) => console.warn(`[WonderPages] ${m}`));

  let pkg: ExperiencePackage | undefined;
  let disposed = false;
  let suspended = false;
  /** Sentence to show again on `resume()`. */
  let suspendedIndex = 0;
  /** Monotonic request token; the newest value is the only one allowed to commit. */
  let latest = 0;
  /** Index of the last accepted request (what `next`/`previous` are relative to). */
  let requestedIndex = 0;
  let latestRun: Promise<NavResult> | undefined;
  let current: { index: number; shown: S } | undefined;
  const slots = new Map<number, Slot<P>>();
  const hiding = new Set<Promise<void>>();
  let prefetchGen = 0;
  let state: DirectorState = { status: 'idle', index: 0, count: 0, entities: [] };
  const listeners = new Map<keyof DirectorEvents, Set<(p: never) => void>>();

  // ---- events and state ----

  function emit<E extends keyof DirectorEvents>(event: E, payload: DirectorEvents[E]): void {
    const set = listeners.get(event);
    if (!set) return;
    for (const handler of [...set]) {
      try {
        (handler as (p: DirectorEvents[E]) => void)(payload);
      } catch (err) {
        warn(`director listener for "${event}" threw: ${errorMessage(err)}`);
      }
    }
  }

  function snapshot(): DirectorState {
    return { ...state, entities: state.entities.map((e) => ({ ...e, instanceIds: [...e.instanceIds] })) };
  }

  function setState(patch: Partial<DirectorState>): void {
    state = { ...state, ...patch };
    emit('state-changed', snapshot());
  }

  function entitiesOf(shown: S): DirectorEntityState[] {
    const bySlug = new Map<string, DirectorEntityState>();
    for (const inst of shown.instances) {
      const existing = bySlug.get(inst.slug);
      if (existing) existing.instanceIds.push(inst.instanceId);
      else {
        bySlug.set(inst.slug, {
          slug: inst.slug,
          label: inst.label,
          instanceIds: [inst.instanceId],
          interactionType: inst.interactionType,
        });
      }
    }
    return [...bySlug.values()];
  }

  // ---- loading indicator (single timer shared by superseding requests) ----

  let loadingTimer: unknown;
  let indicatorShown = false;

  function beginLoading(): void {
    if (loadingTimer !== undefined || indicatorShown) return;
    loadingTimer = scheduler.setTimeout(() => {
      loadingTimer = undefined;
      indicatorShown = true;
      try {
        loadingIndicator?.show();
      } catch (err) {
        warn(`loading indicator show failed: ${errorMessage(err)}`);
      }
    }, LOADING_INDICATOR_DELAY_MS);
  }

  function endLoading(): void {
    if (loadingTimer !== undefined) {
      scheduler.clearTimeout(loadingTimer);
      loadingTimer = undefined;
    }
    if (indicatorShown) {
      indicatorShown = false;
      try {
        loadingIndicator?.hide();
      } catch (err) {
        warn(`loading indicator hide failed: ${errorMessage(err)}`);
      }
    }
  }

  // ---- slots: prepared-but-not-shown sentences ----

  function createSlot(index: number): Slot<P> {
    const sentence = pkg!.plan.sentences[index]!;
    const controller = new AbortController();
    const slot = { index, controller, projectorWarnings: [], expectedEntities: 0, released: false } as unknown as Slot<P>;
    slot.promise = (async (): Promise<SlotResult<P>> => {
      try {
        const projected = toSceneGraph(pkg!.plan, sentence.sentenceId, pkg!.assets);
        slot.expectedEntities = projected.graph.entities.length;
        for (const w of projected.warnings) slot.projectorWarnings.push(w.message);
        const prepared = await stage.prepare(projected.graph, controller.signal, sentence.sentenceId);
        slot.prepared = prepared;
        if (slot.released) {
          stage.discard(prepared); // released while loading: nobody will ever show it
          return { ok: false, message: 'released' };
        }
        return { ok: true, prepared };
      } catch (err) {
        return { ok: false, message: errorMessage(err) };
      }
    })();
    slots.set(index, slot);
    return slot;
  }

  /** Resolves with the slot result, or undefined as soon as the slot is released (aborted). */
  function waitForSlot(slot: Slot<P>): Promise<SlotResult<P> | undefined> {
    if (slot.controller.signal.aborted) return Promise.resolve(undefined);
    return new Promise((resolve) => {
      slot.controller.signal.addEventListener('abort', () => resolve(undefined), { once: true });
      void slot.promise.then(resolve);
    });
  }

  function releaseSlot(slot: Slot<P>): void {
    slot.released = true;
    if (slots.get(slot.index) === slot) slots.delete(slot.index);
    slot.controller.abort();
    if (slot.prepared) stage.discard(slot.prepared);
  }

  /** Releases every slot outside [center-1, center+1]. */
  function trim(center: number): void {
    for (const slot of [...slots.values()]) {
      if (Math.abs(slot.index - center) > 1) releaseSlot(slot);
    }
  }

  function releaseAllSlots(): void {
    for (const slot of [...slots.values()]) releaseSlot(slot);
  }

  // ---- hiding ----

  function hideShown(shown: S, doAnimate: boolean): Promise<void> {
    const p = (async () => {
      try {
        await stage.hide(shown, { animate: doAnimate });
      } catch (err) {
        warn(`hide failed: ${errorMessage(err)}`);
      }
    })();
    hiding.add(p);
    void p.then(() => hiding.delete(p));
    return p;
  }

  // ---- background prefetch ----

  function startPrefetch(): void {
    const gen = ++prefetchGen;
    const center = current?.index;
    if (center === undefined || !pkg) return;
    const count = pkg.plan.sentences.length;
    void (async () => {
      for (const i of [center + 1, center - 1]) {
        if (gen !== prefetchGen || disposed) return;
        if (i < 0 || i >= count) continue;
        const slot = slots.get(i) ?? createSlot(i);
        const result = await slot.promise;
        if (!result.ok && slots.get(i) === slot) slots.delete(i); // failed prefetch is silent; navigation retries
      }
    })();
  }

  function stopPrefetch(): void {
    prefetchGen++;
  }

  // ---- navigation ----

  function inRange(index: number): boolean {
    return Number.isInteger(index) && index >= 0 && !!pkg && index < pkg.plan.sentences.length;
  }

  function failure(code: NavFailureCode): NavResult {
    return { ok: false, code };
  }

  async function run(index: number, force: boolean): Promise<NavResult> {
    const token = ++latest;
    requestedIndex = index;
    stopPrefetch();
    trim(index);

    // Already showing it (and not asked to rebuild): cancel whatever was pending and stay.
    if (current && current.index === index && !force) {
      // A superseded forced rebuild (restart) may have left a slot for this very sentence. It will
      // never be shown, and the window keeps neighbours only, so release it instead of retaining it.
      const stale = slots.get(index);
      if (stale) releaseSlot(stale);
      endLoading();
      if (state.status !== 'ready') setState({ status: 'ready' });
      startPrefetch();
      return { ok: true, index };
    }

    emit('sentence-will-change', { from: current?.index ?? -1, to: index });
    setState({ status: 'loading' });
    beginLoading();

    const slot = slots.get(index) ?? createSlot(index);
    const result = await slot.promise;
    if (disposed) return failure('DISPOSED');
    if (token !== latest) return failure('SUPERSEDED'); // the newer request owns loading state and slots

    const sentence = pkg!.plan.sentences[index]!;
    const failPrepare = (message: string): NavResult => {
      if (slots.get(index) === slot) slots.delete(index);
      endLoading();
      requestedIndex = current?.index ?? index;
      emit('error', { code: 'PREPARE_FAILED', message, sentenceId: sentence.sentenceId });
      setState({ status: current ? 'ready' : 'error' });
      if (current) startPrefetch();
      return failure('PREPARE_FAILED');
    };
    if (!result.ok) return failPrepare(result.message);

    // Commit: this request is the latest, so it is the only one allowed to touch the stage.
    slots.delete(index);
    let shown: S;
    try {
      shown = stage.show(result.prepared, { animate });
    } catch (err) {
      stage.discard(result.prepared);
      return failPrepare(errorMessage(err));
    }
    const old = current;
    current = { index, shown };
    endLoading();
    setState({
      status: 'ready',
      index,
      sentenceId: sentence.sentenceId,
      text: sentence.text,
      entities: entitiesOf(shown),
    });
    trim(index);
    if (old) {
      // Keep the sentence we just left as a prepared neighbour (window retention). Preparing it
      // again while it is still shown is a loader cache hit, so its loader references never drop to
      // zero and a following previous()/next() does not fetch and parse its GLBs again. Hiding waits
      // for that prepare so the hold exists before the shown copy releases its own.
      // The handoff is tracked in `hiding` so dispose() waits for it.
      const handoff = (async () => {
        const distance = Math.abs(old.index - index);
        if (distance === 1 && !disposed) {
          const keep = slots.get(old.index) ?? createSlot(old.index);
          const kept = await waitForSlot(keep);
          if (kept && !kept.ok && slots.get(old.index) === keep) slots.delete(old.index);
        }
        await hideShown(old.shown, animate);
      })();
      hiding.add(handoff);
      void handoff.then(() => hiding.delete(handoff));
      await handoff;
    }
    if (disposed || token !== latest) return { ok: true, index };

    emit('sentence-ready', snapshot());
    if (result.prepared.instances.length === 0 && (slot.expectedEntities > 0 || slot.projectorWarnings.length > 0)) {
      const details = [...slot.projectorWarnings, ...result.prepared.warnings].join('; ');
      warn(`sentence "${sentence.sentenceId}" has no renderable entities: ${details}`);
      emit('error', { code: 'EMPTY_SENTENCE', message: details, sentenceId: sentence.sentenceId });
    }
    startPrefetch();
    return { ok: true, index };
  }

  function navigate(index: number, force = false): Promise<NavResult> {
    const p = run(index, force);
    latestRun = p;
    return p;
  }

  async function settle(): Promise<void> {
    try {
      await latestRun;
    } catch {
      /* run never rejects; defensive */
    }
  }

  // ---- public API ----

  async function load(next: ExperiencePackage, startIndex = 0): Promise<NavResult> {
    if (disposed) return failure('DISPOSED');
    const count = next.plan.sentences.length;
    if (!Number.isInteger(startIndex) || startIndex < 0 || startIndex >= count) return failure('OUT_OF_RANGE');
    const token = ++latest;
    suspended = false;
    stopPrefetch();
    releaseAllSlots();
    endLoading();
    const old = current;
    current = undefined;
    pkg = next;
    requestedIndex = startIndex;
    setState({ status: 'idle', index: 0, count, sentenceId: undefined, text: undefined, entities: [] });
    if (old) await hideShown(old.shown, false);
    if (disposed) return failure('DISPOSED');
    if (token !== latest) return failure('SUPERSEDED');
    return navigate(startIndex);
  }

  async function goTo(index: number): Promise<NavResult> {
    if (disposed) return failure('DISPOSED');
    if (suspended) return failure('SUSPENDED');
    if (!pkg) return failure('NOT_LOADED');
    if (!inRange(index)) return failure('OUT_OF_RANGE');
    return navigate(index);
  }

  async function next(): Promise<NavResult> {
    if (disposed) return failure('DISPOSED');
    if (suspended) return failure('SUSPENDED');
    if (!pkg) return failure('NOT_LOADED');
    const target = requestedIndex + 1;
    if (target < pkg.plan.sentences.length) return navigate(target);

    emit('end-reached', { index: requestedIndex });
    const token = latest;
    await settle();
    if (disposed) return failure('DISPOSED');
    if (token === latest && current && state.status === 'ready') setState({ status: 'ended' });
    return { ok: true, index: state.index };
  }

  async function previous(): Promise<NavResult> {
    if (disposed) return failure('DISPOSED');
    if (suspended) return failure('SUSPENDED');
    if (!pkg) return failure('NOT_LOADED');
    if (requestedIndex > 0) return navigate(requestedIndex - 1);
    await settle();
    if (disposed) return failure('DISPOSED');
    return { ok: true, index: state.index };
  }

  async function restart(): Promise<NavResult> {
    if (disposed) return failure('DISPOSED');
    if (suspended) return failure('SUSPENDED');
    if (!pkg) return failure('NOT_LOADED');
    return navigate(0, true);
  }

  async function suspend(): Promise<void> {
    if (disposed || suspended || !pkg) return;
    suspended = true;
    latest++; // any pending navigation is now stale and will not commit
    stopPrefetch();
    endLoading();
    // Let a commit that is mid-handoff finish, so exactly one sentence is shown.
    await Promise.all([...hiding]);
    const old = current;
    suspendedIndex = old?.index ?? requestedIndex;
    current = undefined;
    // Neighbour slots stay prepared (their loader references keep the GLBs cached for `resume`).
    if (old) await hideShown(old.shown, animate);
    if (disposed) return;
    setState({ status: 'ready', entities: [] });
    emit('suspended', { index: suspendedIndex });
  }

  async function resume(atIndex?: number): Promise<NavResult> {
    if (disposed) return failure('DISPOSED');
    if (!suspended) return { ok: true, index: state.index };
    if (!pkg) return failure('NOT_LOADED');
    suspended = false;
    if (atIndex !== undefined && inRange(atIndex)) suspendedIndex = atIndex;
    requestedIndex = suspendedIndex;
    emit('resumed', { index: suspendedIndex });
    return navigate(suspendedIndex);
  }

  function getSentence(): DirectorSentence | undefined {
    if (!pkg || !current) return undefined;
    const sentence = pkg.plan.sentences[current.index];
    if (!sentence) return undefined;
    return {
      activities: sentence.activities,
      soundIds: pkg.plan.soundRequirements
        .filter((r) => r.sentenceIds.includes(sentence.sentenceId))
        .map((r) => r.soundId),
    };
  }

  function on<E extends keyof DirectorEvents>(event: E, handler: (payload: DirectorEvents[E]) => void): () => void {
    let set = listeners.get(event);
    if (!set) {
      set = new Set();
      listeners.set(event, set);
    }
    const entry = handler as (p: never) => void;
    set.add(entry);
    return () => {
      listeners.get(event)?.delete(entry);
    };
  }

  async function dispose(): Promise<void> {
    if (disposed) return;
    disposed = true;
    latest++;
    stopPrefetch();
    releaseAllSlots();
    endLoading();
    const old = current;
    current = undefined;
    if (old) await hideShown(old.shown, false);
    await Promise.all([...hiding]);
    state = { status: 'idle', index: 0, count: 0, entities: [] };
    listeners.clear();
  }

  return {
    load,
    goTo,
    next,
    previous,
    restart,
    getState: snapshot,
    getSentence,
    on,
    suspend,
    resume,
    get suspended() {
      return suspended;
    },
    dispose,
  };
}
