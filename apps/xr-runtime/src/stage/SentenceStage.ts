// SentenceStage: turns one SceneGraph (one sentence) into entities under the StageRoot.
//
// Lifecycle (make-before-break, driven by the SceneDirector):
//   prepare(graph, signal)  loads models one at a time; no ECS entities yet
//   show(prepared)          creates entities, ids, interactables, registry leases
//   hide(shown)             scale out, then destroy entities and release the loader
//   discard(prepared)       releases a prepared sentence that was never shown
//
// Memory: GlbLoader keeps one parsed GLB per URL (refcounted) and clones it per
// instance, sharing geometry and materials. Every instance, including repeats of
// the same entity, goes through `loader.load`, so it is a cache hit (no second
// fetch while the URL is retained) and every `load` is balanced by exactly one
// `loader.dispose`. Textures are never copied.
//
// Each instance is a root Group (at the planned base point, with the manifest yaw)
// holding the fitted model. Motion scales the root, so scaling happens about the
// base point, and grabbing moves the whole instance.
import { OneHandGrabbable, PokeInteractable } from '@iwsdk/core';
import type { Entity } from '@iwsdk/core';
import { layoutInstances, type ComfortZone } from '@wonderpages/xr-behaviors';
import type { SceneEntity, SceneGraph, Vector3Like } from '@wonderpages/shared';
import { Box3, Group, type Object3D } from 'three';
import { EntityIdTag } from '../components/EntityIdTag';
import type { EntityRegistry } from '../EntityRegistry';
import type { GlbLoader } from '../GlbLoader';
import { skipBvh } from './collision';
import { addEntityEffects, disposeEffects } from './entityEffects';
import { fitToHeight } from './fitToHeight';
import { buildProceduralObject, disposeProceduralObject, isProceduralUrl } from './proceduralFactory';
import type { StageMotion } from './StageMotion';
import type { StageRoot, StageWorld } from './StageRoot';

/** Above this many instances in one sentence, a warning is logged and recorded. */
export const MAX_RECOMMENDED_INSTANCES = 12;
const MIN_INSTANCES = 1;
const MAX_INSTANCES = 6;

export interface PreparedInstance {
  /** Registry key: the slug for the first instance, `slug#n` for later ones. */
  readonly key: string;
  readonly slug: string;
  readonly label: string;
  readonly interactionType: SceneEntity['interactionType'];
  /** Root group at the planned position and yaw; this is the ECS entity's object. */
  readonly root: Group;
  /** Loader handle; undefined for procedural objects. */
  readonly loaderInstanceId?: symbol;
  readonly procedural: boolean;
}

export interface PreparedSentence {
  readonly sentenceId: string;
  readonly instances: PreparedInstance[];
  readonly warnings: string[];
}

export interface ShownInstance {
  /** Unique per instance (registry-resolved); also the EntityIdTag value. */
  readonly instanceId: string;
  readonly slug: string;
  readonly label: string;
  readonly interactionType: SceneEntity['interactionType'];
  readonly object: Object3D;
  readonly entity: Entity;
}

export interface ShownSentence {
  readonly sentenceId: string;
  readonly instances: readonly ShownInstance[];
}

/**
 * Runtime interaction mode. `plan` applies each entity's planned `interactionType`; `explore`
 * (Read & Explore) makes every instance grabbable, and keeps `PokeInteractable` on planned
 * `poke` entities. The planned type is never changed: it is still what ShownInstance reports.
 */
export type InteractionMode = 'explore' | 'plan';

export interface SentenceStage {
  /** Applies to sentences shown after the call; already shown instances are unchanged. */
  setInteractionMode(mode: InteractionMode): void;
  getInteractionMode(): InteractionMode;
  /** The root object of a currently shown instance (by `ShownInstance.instanceId`), if any. */
  getInstanceObject(instanceId: string): Object3D | undefined;
  prepare(graph: SceneGraph, signal?: AbortSignal, sentenceId?: string): Promise<PreparedSentence>;
  show(prepared: PreparedSentence, opts?: { animate?: boolean }): ShownSentence;
  hide(shown: ShownSentence, opts?: { animate?: boolean }): Promise<void>;
  discard(prepared: PreparedSentence): void;
}

export interface SentenceStageOptions {
  world: StageWorld;
  stageRoot: Pick<StageRoot, 'childOptions' | 'attachChild'>;
  loader: GlbLoader;
  registry: EntityRegistry;
  /** Stage-local zone for instance rows (see `comfortZoneFromReachBox`). */
  zone: ComfortZone;
  motion?: StageMotion;
  /** Defaults to `plan`. */
  interactionMode?: InteractionMode;
  /** Yield between loads so a frame can render. Defaults to a macrotask. */
  yieldToMain?: () => Promise<void>;
  warn?: (message: string) => void;
  /** Entity effects (e.g. floating Zs) hold still when true. */
  reducedMotion?: boolean;
}

type Phase = 'prepared' | 'shown' | 'released';

const defaultYield = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

export function createSentenceStage(options: SentenceStageOptions): SentenceStage {
  const { world, stageRoot, loader, registry, zone, motion } = options;
  const yieldToMain = options.yieldToMain ?? defaultYield;
  let interactionMode: InteractionMode = options.interactionMode ?? 'plan';
  const warn = options.warn ?? ((m: string) => console.warn(`[WonderPages] ${m}`));

  const phases = new WeakMap<object, Phase>();
  /** Shown sentence -> its prepared source (for keys and loader handles). */
  const shownSources = new WeakMap<ShownSentence, PreparedSentence>();

  /** instanceId -> root object of every currently shown instance. */
  const shownObjects = new Map<string, Object3D>();

  /** Registry key -> number of live instances holding it. */
  const leases = new Map<string, number>();

  function lease(key: string): string {
    leases.set(key, (leases.get(key) ?? 0) + 1);
    const id = registry.resolve(key);
    registry.activate(key);
    return id;
  }

  function unlease(key: string): void {
    const n = (leases.get(key) ?? 0) - 1;
    if (n > 0) {
      leases.set(key, n);
      return;
    }
    leases.delete(key);
    registry.deactivate(key);
  }

  function releaseInstance(inst: PreparedInstance): void {
    inst.root.removeFromParent();
    disposeEffects(inst.root);
    if (inst.procedural) disposeProceduralObject(inst.root);
    else if (inst.loaderInstanceId) loader.dispose(inst.loaderInstanceId);
  }

  function clampCount(n: number | undefined): number {
    if (n === undefined || !Number.isFinite(n)) return MIN_INSTANCES;
    return Math.min(MAX_INSTANCES, Math.max(MIN_INSTANCES, Math.floor(n)));
  }

  /** Builds one model (loaded or procedural). Returns null if the load fails. */
  async function buildModel(
    spec: SceneEntity,
    warnings: string[],
  ): Promise<{ model: Object3D; loaderInstanceId?: symbol } | null> {
    if (isProceduralUrl(spec.assetUrl)) {
      const model = buildProceduralObject(spec.assetUrl);
      return model ? { model } : null;
    }
    const result = await loader.load(spec.assetUrl);
    if (!result.ok) {
      const msg = `skipping "${spec.slug}": ${result.url}: ${result.reason}`;
      warnings.push(msg);
      warn(msg);
      return null;
    }
    return { model: result.instance, loaderInstanceId: result.instanceId };
  }

  async function prepare(graph: SceneGraph, signal?: AbortSignal, sentenceId = ''): Promise<PreparedSentence> {
    const prepared: PreparedSentence = { sentenceId, instances: [], warnings: [] };
    phases.set(prepared, 'prepared');
    const total = graph.entities.reduce((n, e) => n + clampCount(e.instanceCount), 0);
    if (total > MAX_RECOMMENDED_INSTANCES) {
      const msg = `${total} instances in one sentence (recommended maximum ${MAX_RECOMMENDED_INSTANCES})`;
      prepared.warnings.push(msg);
      warn(msg);
    }

    let first = true;
    for (const spec of graph.entities) {
      if (signal?.aborted) break;
      if (!first) await yieldToMain();
      first = false;
      if (signal?.aborted) break;

      const count = clampCount(spec.instanceCount);
      const positions = layoutInstances(
        { position: spec.position, footprint: spec.footprint ?? { widthMeters: 0, depthMeters: 0 }, instanceCount: count },
        zone,
      );
      const procedural = isProceduralUrl(spec.assetUrl);
      const fits = new Map<string, ReturnType<typeof fitToHeight>>();
      for (let i = 0; i < count; i++) {
        let built: Awaited<ReturnType<typeof buildModel>>;
        // A per-instance model (distinct variant) replaces the entity's model; "" or missing keeps it.
        const url = spec.instanceAssetUrls?.[i] || spec.assetUrl;
        try {
          built = await buildModel(url === spec.assetUrl ? spec : { ...spec, assetUrl: url }, prepared.warnings);
        } catch (err) {
          const msg = `failed to build "${spec.slug}": ${err instanceof Error ? err.message : String(err)}`;
          prepared.warnings.push(msg);
          warn(msg);
          built = null;
        }
        if (!built) break; // omit this (and any remaining) instance of the entity
        if (signal?.aborted) {
          if (built.loaderInstanceId) loader.dispose(built.loaderInstanceId);
          else disposeProceduralObject(built.model);
          break;
        }

        const { model } = built;
        skipBvh(model); // no BVH for pointer targets: the pointers test bounding boxes (see collision.ts)
        // Measure while the model is still at an identity transform.
        let fit = fits.get(url);
        if (fit === undefined) {
          fit =
            spec.fitHeight !== undefined
              ? fitToHeight(new Box3().setFromObject(model), spec.fitHeight, { x: 0, y: 0, z: 0 }, 0)
              : null;
          fits.set(url, fit);
          if (spec.fitHeight !== undefined && !fit) {
            const msg = `"${spec.slug}": could not fit to height, using scale ${spec.scale}`;
            prepared.warnings.push(msg);
            warn(msg);
          }
        }
        const scale = fit?.scale ?? spec.scale;
        model.scale.setScalar(scale);
        if (fit) model.position.set(fit.position.x, fit.position.y, fit.position.z);

        const root = new Group();
        root.name = `instance-${spec.slug}-${i + 1}`;
        root.add(model);
        addEntityEffects(root, spec.effects, spec.fitHeight ?? 0.1, options.reducedMotion === true);
        const pos: Vector3Like = positions[i];
        root.position.set(pos.x, pos.y, pos.z);
        root.rotation.set(spec.rotation.x, spec.rotation.y, spec.rotation.z);

        prepared.instances.push({
          key: i === 0 ? spec.slug : `${spec.slug}#${i + 1}`,
          slug: spec.slug,
          label: spec.label,
          interactionType: spec.interactionType,
          root,
          loaderInstanceId: built.loaderInstanceId,
          procedural,
        });
      }
    }
    return prepared;
  }

  function show(prepared: PreparedSentence, opts: { animate?: boolean } = {}): ShownSentence {
    const phase = phases.get(prepared);
    if (phase !== 'prepared') {
      throw new Error(`SentenceStage.show: sentence is ${phase ?? 'unknown'}, expected prepared`);
    }
    phases.set(prepared, 'shown');
    const shown: ShownInstance[] = [];
    const result: ShownSentence = { sentenceId: prepared.sentenceId, instances: shown };
    phases.set(result, 'shown');
    shownSources.set(result, prepared);

    for (const inst of prepared.instances) {
      const instanceId = lease(inst.key);
      try {
        const entity = world.createTransformEntity(inst.root, stageRoot.childOptions());
        if (!inst.root.parent) stageRoot.attachChild(inst.root);
        entity.addComponent(EntityIdTag, { value: instanceId });
        // Both need a raycastable mesh in the object tree; the model provides it.
        // Components live on the entity, so entity.destroy() in hide() cleans them up.
        if (interactionMode === 'explore') {
          // PokeInteractable (touch pointers) and OneHandGrabbable (separate handle) use separate
          // IWSDK queries, so a planned poke entity keeps both.
          if (inst.interactionType === 'poke') entity.addComponent(PokeInteractable);
          entity.addComponent(OneHandGrabbable);
        } else if (inst.interactionType !== 'none') {
          entity.addComponent(inst.interactionType === 'poke' ? PokeInteractable : OneHandGrabbable);
        }
        shownObjects.set(instanceId, inst.root);
        shown.push({
          instanceId,
          slug: inst.slug,
          label: inst.label,
          interactionType: inst.interactionType,
          object: inst.root,
          entity,
        });
        if (opts.animate && motion) void motion.scaleIn(inst.root);
      } catch (err) {
        unlease(inst.key);
        warn(`failed to show "${inst.slug}": ${err instanceof Error ? err.message : String(err)}`);
        releaseInstance(inst);
      }
    }
    return result;
  }

  async function hide(shown: ShownSentence, opts: { animate?: boolean } = {}): Promise<void> {
    if (phases.get(shown) !== 'shown') return;
    phases.set(shown, 'released');
    const source = shownSources.get(shown);
    if (opts.animate && motion) {
      await Promise.all(shown.instances.map((i) => motion.scaleOut(i.object)));
    }
    for (const inst of shown.instances) {
      // The same id can already belong to the next sentence's instance (make-before-break).
      if (shownObjects.get(inst.instanceId) === inst.object) shownObjects.delete(inst.instanceId);
      try {
        // destroy() (not dispose()) so cached geometry and materials stay intact.
        inst.entity.destroy();
      } catch (err) {
        warn(`entity destroy failed: ${err instanceof Error ? err.message : String(err)}`);
      }
      motion?.cancel(inst.object);
    }
    if (source) {
      for (const inst of source.instances) {
        // Entities that failed in show() were already released there.
        if (!shown.instances.some((s) => s.object === inst.root)) continue;
        releaseInstance(inst);
        unlease(inst.key);
      }
    }
  }

  function discard(prepared: PreparedSentence): void {
    if (phases.get(prepared) !== 'prepared') return;
    phases.set(prepared, 'released');
    for (const inst of prepared.instances) releaseInstance(inst);
    prepared.instances.length = 0;
  }

  return {
    prepare,
    show,
    hide,
    discard,
    setInteractionMode: (mode) => {
      interactionMode = mode;
    },
    getInteractionMode: () => interactionMode,
    getInstanceObject: (instanceId) => shownObjects.get(instanceId),
  };
}
