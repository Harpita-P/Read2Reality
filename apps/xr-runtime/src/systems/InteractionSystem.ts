// InteractionSystem — poke/grab detection and hand-tracking-loss handling
// (Requirements 3.1–3.6, 8.3, 8.4).
//
// Verified against the installed SDK (@iwsdk/core 1.1.0, elics):
//  - Queries: `createSystem({ name: { required: [...] } })`; `queries.name.subscribe(
//    'qualify' | 'disqualify', cb, replayExisting = false)` returns an unsubscribe fn
//    (elics/lib/query.js). Callbacks fire synchronously from
//    QueryManager.updateEntity when an entity starts/stops matching
//    (elics/lib/query-manager.js). Entities already matching at subscription time
//    are NOT replayed (replayExisting defaults to false), so pre-existing
//    entities never emit.
//  - Poke: InputSystem adds the transient `Pressed` tag (state-tags.js).
//  - Grab: `OneHandGrabbable` is a *capability* marker attached at spawn.
//    GrabSystem adds the `Grabbed` tag when a handle captures a pointer and
//    removes it on release (grab/grab-system.js ~L155-163). We therefore query
//    [Transform, OneHandGrabbable, Grabbed]; qualify = grab-begin,
//    disqualify = grab-end.
//  - There is NO `world.emit` in this version (neither elics World nor the IWSDK
//    World). Deviation from design.md: a small typed emitter is exported from
//    this module (`onInteraction`, `emitInteraction`) and used instead.
//  - `world.onXRFrame(cb)` (ecs/world.d.ts L206) gives `(frame, delta, time)`;
//    `world.session` / `world.xrSession` is the XRSession (undefined outside XR),
//    `world.xrReferenceSpace` the XRReferenceSpace.
//  - Entity ID: `entity.getValue(EntityIdTag, 'value')` (elics/lib/entity.d.ts);
//    there is no `getComponent` in this version.
import {
  ComponentRegistry,
  createSystem,
  OneHandGrabbable,
  PokeInteractable,
  Pressed,
  Grabbed,
  GrabSystem,
  Transform,
} from '@iwsdk/core';
import { EntityIdTag } from '../components/EntityIdTag';
import { perfCounters } from '../perf/perfStats';

// ---------------------------------------------------------------------------
// Public event types + emitter
// ---------------------------------------------------------------------------

export interface InteractionEvent {
  entityId: string;
  type: 'poke' | 'grab';
}

export type InteractionListener = (event: InteractionEvent) => void;

const listeners = new Set<InteractionListener>();

/** Subscribe to interaction events. Returns an unsubscribe function. */
export function onInteraction(listener: InteractionListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const endListeners = new Set<InteractionListener>();

/**
 * Subscribe to interaction ENDS (a poke contact or grab released). `type` is the kind that ended.
 * Delivered even while hand tracking is lost, so held state (e.g. a highlight) never gets stuck.
 */
export function onInteractionEnd(listener: InteractionListener): () => void {
  endListeners.add(listener);
  return () => {
    endListeners.delete(listener);
  };
}

/** Dispatch an interaction end to all end listeners. */
export function emitInteractionEnd(event: InteractionEvent): void {
  for (const l of [...endListeners]) {
    try {
      l(event);
    } catch (err) {
      console.error('[WonderPages] interaction end listener failed:', err);
    }
  }
}

/** Dispatch an interaction event to all listeners. A throwing listener does not affect others. */
export function emitInteraction(event: InteractionEvent): void {
  for (const l of [...listeners]) {
    try {
      l(event);
    } catch (err) {
      console.error('[WonderPages] interaction listener failed:', err);
    }
  }
}

// ---------------------------------------------------------------------------
// Pure decision logic (independent of any IWSDK World)
// ---------------------------------------------------------------------------

export const TRACKING_LOST_MESSAGE = '[WonderPages] hand tracking lost';
export const TRACKING_RESTORED_MESSAGE = '[WonderPages] hand tracking restored';

export interface InteractionTrackerOptions {
  emit: (event: InteractionEvent) => void;
  /** Called when an entity that was active (poked or grabbed) is released. */
  emitEnd?: (event: InteractionEvent) => void;
  /** Optional external override; if omitted the tracker's own flag is used. */
  isTrackingLost?: () => boolean;
  /** Called once per entity key lacking a usable id. Defaults to console.warn. */
  warn?: (msg: string) => void;
  log?: (msg: string) => void;
}

export interface InteractionTracker {
  /** `key` identifies the entity for once-only warnings; defaults to entityId. */
  onPokeQualify(entityId: string | undefined | null, key?: string | number): void;
  onPokeEnd(entityId: string | undefined | null): void;
  onGrabBegin(entityId: string | undefined | null, key?: string | number): void;
  onGrabEnd(entityId: string | undefined | null): void;
  onTrackingChange(lost: boolean): void;
  readonly trackingLost: boolean;
}

/**
 * Semantics:
 *  - One event per qualify (edge). Entities remain "active" until their end
 *    call, so a repeated qualify without an end never emits twice.
 *  - While tracking is lost, qualifies are DROPPED (no event) but the entity is
 *    still marked active, so restoring tracking never emits for an entity that
 *    is merely still pressed/grabbed. After its end call it can emit again.
 *  - Missing/empty ids never emit (warn once per key).
 */
export function createInteractionTracker(
  options: InteractionTrackerOptions,
): InteractionTracker {
  const warn = options.warn ?? ((m: string) => console.warn(m));
  const log = options.log ?? ((m: string) => console.log(m));
  const activePoke = new Set<string>();
  const activeGrab = new Set<string>();
  const warned = new Set<string | number>();
  let lost = false;

  const isLost = () => lost || (options.isTrackingLost?.() ?? false);

  function begin(
    type: InteractionEvent['type'],
    active: Set<string>,
    entityId: string | undefined | null,
    key: string | number | undefined,
  ): void {
    if (typeof entityId !== 'string' || entityId === '') {
      const k = key ?? `anon-${type}`;
      if (!warned.has(k)) {
        warned.add(k);
        warn(`[WonderPages] ${type} on entity without EntityIdTag id; ignored`);
      }
      return;
    }
    if (active.has(entityId)) return;
    active.add(entityId);
    if (isLost()) return;
    options.emit({ entityId, type });
  }

  return {
    onPokeQualify: (id, key) => begin('poke', activePoke, id, key),
    onPokeEnd(id) {
      if (typeof id === 'string' && activePoke.delete(id)) options.emitEnd?.({ entityId: id, type: 'poke' });
    },
    onGrabBegin: (id, key) => begin('grab', activeGrab, id, key),
    onGrabEnd(id) {
      if (typeof id === 'string' && activeGrab.delete(id)) options.emitEnd?.({ entityId: id, type: 'grab' });
    },
    onTrackingChange(next: boolean): void {
      if (next === lost) return;
      lost = next;
      log(next ? TRACKING_LOST_MESSAGE : TRACKING_RESTORED_MESSAGE);
    },
    get trackingLost() {
      return isLost();
    },
  };
}

/**
 * True when at least one input source exposes a hand whose wrist pose resolves
 * this frame. Returns true (not lost) when the frame/space is unavailable, to
 * avoid spurious loss before the session is fully ready.
 */
export function areHandsTracked(
  frame: XRFrame | null | undefined,
  space: XRSpace | null | undefined,
): boolean {
  if (!frame || !space) return true;
  const sources = frame.session?.inputSources;
  if (!sources) return false;
  for (const source of Array.from(sources)) {
    try {
      const wrist = source.hand?.get('wrist');
      if (wrist && frame.getJointPose?.(wrist, space)) return true;
    } catch {
      // A pose query that throws (e.g. invalid frame) counts as not tracked.
    }
  }
  return false;
}

/** True unless the session explicitly reports enabledFeatures without 'hand-tracking'. */
export function isHandTrackingFeatureAvailable(
  session: XRSession | null | undefined,
): boolean {
  const features = (session as unknown as { enabledFeatures?: string[] } | null | undefined)
    ?.enabledFeatures;
  if (!Array.isArray(features)) return true; // unknown → assume available
  return features.includes('hand-tracking');
}

// ---------------------------------------------------------------------------
// ECS system
// ---------------------------------------------------------------------------

type EntityLike = {
  index: number;
  generation: number;
  getValue(component: typeof EntityIdTag, key: 'value'): string | null;
  hasComponent(component: typeof EntityIdTag): boolean;
};

function resolveId(entity: EntityLike): string | undefined {
  if (!entity.hasComponent(EntityIdTag)) return undefined;
  const v = entity.getValue(EntityIdTag, 'value');
  return v ? v : undefined;
}

const keyOf = (e: EntityLike) => `${e.index}:${e.generation}`;

// ---------------------------------------------------------------------------
// Grab-release safety (pure decision logic)
// ---------------------------------------------------------------------------

/** Seconds a grab may outlive its pinch before it is force-released. */
export const GRAB_RELEASE_GRACE_S = 0.2;

export interface HolderInputState {
  /** The holding hand is the primary input source as a hand (pinch = select). */
  handPrimary: boolean;
  /** The holding hand is the primary input source as a controller (squeeze button). */
  controllerPrimary: boolean;
  /** The hand's pinch (select) is currently active. */
  selectActive: boolean;
}

/** True while the input that started a hand grab no longer supports it. */
export function isGrabOrphaned(s: HolderInputState): boolean {
  if (s.controllerPrimary) return false; // controller squeeze is not tracked here
  return !(s.handPrimary && s.selectActive);
}

/**
 * Root cause (IWSDK 1.1.0): the grab handle captures the first pointer that presses the object
 * and ignores later ones (HandleStore.capturePointer, multitouch false). The touch pointer
 * auto-presses any PokeInteractable within 2 cm of the fingertip, which is exactly where a
 * pinch happens. The handle then follows the finger, the touch pointer never leaves the
 * surface, and the pinch release goes to the grab pointer, which holds nothing.
 *
 * Fix: a grab handle never accepts a touch pointer at all (`HandleOptions.filter`, patched in once
 * per handle by `ignoreTouchOnHandle`). The touch pointer still presses the entity for the poke
 * (`Pressed`, highlights), but it can no longer take, hold or drop the grab. The fallback guard
 * below only runs when a handle cannot be patched.
 */
type PointerDownListener = (event: { pointerType?: string }) => void;
type PointerTarget = {
  addEventListener(type: 'pointerdown', l: PointerDownListener): void;
  removeEventListener(type: 'pointerdown', l: PointerDownListener): void;
};

interface PatchableHandle {
  getOptions: () => Record<string, unknown>;
}

const isNotTouch = (event: { pointerType?: string }): boolean => event.pointerType !== 'touch';

/**
 * Makes `handle` (a @pmndrs/handle HandleStore) ignore pointerdown events from touch pointers.
 * Returns false when the handle does not have the expected shape.
 */
export function ignoreTouchOnHandle(handle: unknown): boolean {
  const h = handle as Partial<PatchableHandle> | null | undefined;
  const original = h?.getOptions;
  if (!h || typeof original !== 'function') return false;
  h.getOptions = () => {
    const options = original.call(h);
    options.filter = isNotTouch;
    return options;
  };
  return true;
}

/** The elics component IWSDK's GrabSystem stores its HandleStore in (not exported by the SDK). */
function handleComponent(): { data: { instance: unknown[] } } | undefined {
  return ComponentRegistry.getById('Handle') as unknown as { data: { instance: unknown[] } } | undefined;
}

export class InteractionSystem extends createSystem({
  poked: { required: [Transform, PokeInteractable, Pressed] },
  grabbed: { required: [Transform, OneHandGrabbable, Grabbed] },
  pokeAndGrab: { required: [Transform, PokeInteractable, OneHandGrabbable] },
}) {
  handTrackingEnabled = true;

  private tracker = createInteractionTracker({ emit: emitInteraction, emitEnd: emitInteractionEnd });
  private teardown: Array<() => void> = [];
  private featureChecked = false;
  private touchGuards = new Map<object, () => void>();
  /** Grab handles whose `getOptions` already filters out touch pointers. */
  private patchedHandles = new WeakSet<object>();
  /** Seconds each grabbed entity has been without a supporting pinch. */
  private orphanedFor = new Map<string, number>();

  init(): void {
    if (!isHandTrackingFeatureAvailable(this.world.session)) {
      this.disable();
      return;
    }
    this.featureChecked = !!this.world.session;
    this.setup();
  }

  private setup(): void {
    const tracker = this.tracker;
    this.teardown.push(
      this.queries.poked.subscribe('qualify', (e) => {
        perfCounters.pokeStarts++;
        tracker.onPokeQualify(resolveId(e as EntityLike), keyOf(e as EntityLike));
      }),
      this.queries.poked.subscribe('disqualify', (e) => {
        tracker.onPokeEnd(resolveId(e as EntityLike));
      }),
      this.queries.grabbed.subscribe('qualify', (e) => {
        perfCounters.grabStarts++;
        tracker.onGrabBegin(resolveId(e as EntityLike), keyOf(e as EntityLike));
      }),
      this.queries.grabbed.subscribe('disqualify', (e) => {
        tracker.onGrabEnd(resolveId(e as EntityLike));
      }),
      this.queries.pokeAndGrab.subscribe('qualify', (e) => this.guardTouchCapture(e)),
      this.queries.pokeAndGrab.subscribe('disqualify', (e) => this.touchGuards.get(e)?.()),
      this.world.onXRFrame((frame) => {
        // The session usually starts after systems are registered, so the
        // feature check is repeated on the first frame.
        if (!this.featureChecked) {
          this.featureChecked = true;
          if (!isHandTrackingFeatureAvailable(frame.session)) {
            this.disable();
            return;
          }
        }
        tracker.onTrackingChange(!areHandsTracked(frame, this.world.xrReferenceSpace));
      }),
    );
  }

  /**
   * Fallback for a handle that cannot be patched: a touch pointer pressing a pokeable grabbable
   * cancels the handle's capture so the pinch (grab pointer) can take the grab. It never cancels a
   * grab a hand already holds.
   */
  private guardTouchCapture(entity: unknown): void {
    const e = entity as { object3D?: unknown };
    const obj = e.object3D as PointerTarget | undefined;
    if (!obj || this.touchGuards.has(entity as object)) return;
    const existing = handleComponent()?.data.instance[(entity as EntityLike).index];
    if (existing && this.patchedHandles.has(existing as object)) return; // already immune to touch
    const listener: PointerDownListener = (event) => {
      if (event.pointerType !== 'touch') return;
      const grab = this.world.getSystem(GrabSystem);
      if (!grab || grab.getHolderHand(entity as never)) return; // a hand holds it: leave the grab alone
      perfCounters.guardReleases++;
      grab.forceRelease(entity as never);
    };
    obj.addEventListener('pointerdown', listener);
    this.touchGuards.set(entity as object, () => {
      obj.removeEventListener('pointerdown', listener);
      this.touchGuards.delete(entity as object);
    });
  }

  /** Patches the grab handle of every pokeable grabbable once the SDK has created it. */
  private patchHandles(): void {
    const handle = handleComponent();
    if (!handle) return;
    for (const entity of this.queries.pokeAndGrab.entities) {
      const instance = handle.data.instance[(entity as EntityLike).index];
      if (!instance || this.patchedHandles.has(instance as object)) continue;
      this.patchedHandles.add(instance as object);
      if (ignoreTouchOnHandle(instance)) {
        perfCounters.handlesPatched++;
        this.touchGuards.get(entity)?.(); // the guard is not needed any more
      }
    }
  }

  update(delta: number): void {
    if (!this.handTrackingEnabled) return;
    const grab = this.world.getSystem(GrabSystem);
    if (!grab) return;
    this.patchHandles();
    const xr = this.input.xr;
    const seen = new Set<string>();
    for (const entity of this.queries.grabbed.entities) {
      const key = keyOf(entity as EntityLike);
      seen.add(key);
      const hand = grab.getHolderHand(entity);
      if (!hand) {
        // Held by something other than a hand grab pointer (the touch pointer): release.
        perfCounters.safetyReleases++;
        grab.forceRelease(entity);
        continue;
      }
      const orphaned = isGrabOrphaned({
        handPrimary: xr.isPrimary('hand', hand),
        controllerPrimary: xr.isPrimary('controller', hand),
        selectActive: xr.getSelectState(hand).active,
      });
      const t = orphaned ? (this.orphanedFor.get(key) ?? 0) + delta : 0;
      if (t > GRAB_RELEASE_GRACE_S) {
        perfCounters.safetyReleases++;
        grab.forceRelease(entity);
        this.orphanedFor.delete(key);
      } else {
        this.orphanedFor.set(key, t);
      }
    }
    for (const key of this.orphanedFor.keys()) if (!seen.has(key)) this.orphanedFor.delete(key);
  }

  private disable(): void {
    if (!this.handTrackingEnabled) return;
    this.handTrackingEnabled = false;
    console.warn(
      '[WonderPages] hand-tracking feature unavailable; interactions disabled',
    );
    for (const off of this.teardown.splice(0)) off();
  }

  destroy(): void {
    for (const off of [...this.touchGuards.values()]) off();
    for (const off of this.teardown.splice(0)) off();
  }
}
