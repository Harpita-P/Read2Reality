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
  createSystem,
  OneHandGrabbable,
  PokeInteractable,
  Pressed,
  Grabbed,
  Transform,
} from '@iwsdk/core';
import { EntityIdTag } from '../components/EntityIdTag';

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
      if (typeof id === 'string') activePoke.delete(id);
    },
    onGrabBegin: (id, key) => begin('grab', activeGrab, id, key),
    onGrabEnd(id) {
      if (typeof id === 'string') activeGrab.delete(id);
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

export class InteractionSystem extends createSystem({
  poked: { required: [Transform, PokeInteractable, Pressed] },
  grabbed: { required: [Transform, OneHandGrabbable, Grabbed] },
}) {
  handTrackingEnabled = true;

  private tracker = createInteractionTracker({ emit: emitInteraction });
  private teardown: Array<() => void> = [];
  private featureChecked = false;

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
        tracker.onPokeQualify(resolveId(e as EntityLike), keyOf(e as EntityLike));
      }),
      this.queries.poked.subscribe('disqualify', (e) => {
        tracker.onPokeEnd(resolveId(e as EntityLike));
      }),
      this.queries.grabbed.subscribe('qualify', (e) => {
        tracker.onGrabBegin(resolveId(e as EntityLike), keyOf(e as EntityLike));
      }),
      this.queries.grabbed.subscribe('disqualify', (e) => {
        tracker.onGrabEnd(resolveId(e as EntityLike));
      }),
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

  private disable(): void {
    if (!this.handTrackingEnabled) return;
    this.handTrackingEnabled = false;
    console.warn(
      '[WonderPages] hand-tracking feature unavailable; interactions disabled',
    );
    for (const off of this.teardown.splice(0)) off();
  }

  destroy(): void {
    for (const off of this.teardown.splice(0)) off();
  }
}
