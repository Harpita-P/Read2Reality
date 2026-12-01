// ActivityScene: how controllers put entities on the stage. It projects the planned scene graph of
// one sentence, keeps only the entities the activity needs, overrides each one's interaction type,
// and shows them through a dedicated SentenceStage (same loader, so cached GLBs are reused; every
// instance is its own root group, so transforms are independent).
//
// Loader balance: every instance goes through `SentenceStage.prepare` (one `loader.load`) and
// `hide`/`discard` (one `loader.dispose`). `dispose()` on a load that is still preparing aborts it
// and discards what was prepared, so nothing leaks when a controller is torn down mid-load.
import { GrabSystem, OneHandGrabbable } from '@iwsdk/core';
import type { Entity, World } from '@iwsdk/core';
import type { ExperiencePackage, SceneEntity } from '@wonderpages/shared';
import type { Box } from '@wonderpages/xr-behaviors';
import { Box3, Matrix4, Mesh, type Object3D } from 'three';
import type { SceneGraphProjector } from '../director/SceneDirector';
import type { PreparedSentence, SentenceStage, ShownSentence } from '../stage/SentenceStage';

export type ActivityInteraction = 'grab' | 'poke' | 'none';

export interface SceneEntitySpec {
  slug: string;
  /** Overrides the planned interaction type for this activity. */
  interaction: ActivityInteraction;
  /** Overrides the planned instance count (1 to 6). */
  instanceCount?: number;
}

export interface ActivityInstance {
  /** Registry id; also the id carried by InteractionSystem events. */
  readonly instanceId: string;
  readonly slug: string;
  readonly label: string;
  readonly interaction: ActivityInteraction;
  /** Root group (stage-local position); move this, not the model inside. */
  readonly object: Object3D;
  readonly entity: Entity;
}

export interface LoadedActivityEntities {
  readonly instances: readonly ActivityInstance[];
  /** Entity specs that produced no instance (missing from the sentence, or the model failed). */
  readonly missing: readonly string[];
  readonly warnings: readonly string[];
  bySlug(slug: string): ActivityInstance[];
  byId(instanceId: string): ActivityInstance | undefined;
  /** Frees the instances (idempotent). */
  dispose(): void;
}

export interface ActivityScene {
  load(sentenceId: string, specs: readonly SceneEntitySpec[]): Promise<LoadedActivityEntities>;
  /**
   * Stage-local axis-aligned bounds of an object: computed from mesh geometry in the stage root's
   * frame, so a rotated stage does not inflate them.
   */
  boundsOf(object: Object3D): Box;
  /** True while a hand holds the instance. Never throws. */
  isHeld(instance: ActivityInstance): boolean;
  /** Releases the instance if a hand still holds it (GrabSystem.forceRelease). Never throws. */
  releaseGrab(instance: ActivityInstance): void;
  /** Releases any hold, then removes grabbability so the instance cannot be moved again. */
  lock(instance: ActivityInstance): void;
  /** Disposes every load that is still alive (runner teardown). */
  disposeAll(): void;
}

export interface ActivitySceneOptions {
  world: Pick<World, 'getSystem'>;
  stage: Pick<SentenceStage, 'prepare' | 'show' | 'hide' | 'discard'>;
  /** The stage root group: bounds are expressed in its frame. */
  stageGroup: Object3D;
  toSceneGraph: SceneGraphProjector;
  getPackage(): ExperiencePackage | undefined;
  warn?(message: string): void;
}

const tmpBox = new Box3();
const tmpMatrix = new Matrix4();
const inverse = new Matrix4();

export function createActivityScene(options: ActivitySceneOptions): ActivityScene {
  const warn = options.warn ?? ((m: string) => console.warn(`[WonderPages] ${m}`));
  const live = new Set<LoadedActivityEntities>();

  function boundsOf(object: Object3D): Box {
    options.stageGroup.updateWorldMatrix(true, false);
    inverse.copy(options.stageGroup.matrixWorld).invert();
    object.updateWorldMatrix(true, true);
    const out = new Box3();
    object.traverse((node) => {
      const mesh = node as Mesh;
      if (!mesh.isMesh || !mesh.geometry) return;
      if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
      const gb = mesh.geometry.boundingBox;
      if (!gb) return;
      tmpMatrix.multiplyMatrices(inverse, mesh.matrixWorld);
      out.union(tmpBox.copy(gb).applyMatrix4(tmpMatrix));
    });
    if (out.isEmpty()) {
      return { min: { x: 0, y: 0, z: 0 }, max: { x: 0, y: 0, z: 0 } };
    }
    return {
      min: { x: out.min.x, y: out.min.y, z: out.min.z },
      max: { x: out.max.x, y: out.max.y, z: out.max.z },
    };
  }

  function isHeld(instance: ActivityInstance): boolean {
    try {
      const grab = options.world.getSystem(GrabSystem);
      return Boolean(grab && grab.getHolderHand(instance.entity));
    } catch {
      return false;
    }
  }

  function releaseGrab(instance: ActivityInstance): void {
    try {
      const grab = options.world.getSystem(GrabSystem);
      if (grab && grab.getHolderHand(instance.entity)) grab.forceRelease(instance.entity);
    } catch (err) {
      warn(`release failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  function lock(instance: ActivityInstance): void {
    releaseGrab(instance);
    try {
      if (instance.entity.hasComponent(OneHandGrabbable)) instance.entity.removeComponent(OneHandGrabbable);
    } catch (err) {
      warn(`lock failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  async function load(sentenceId: string, specs: readonly SceneEntitySpec[]): Promise<LoadedActivityEntities> {
    const pkg = options.getPackage();
    const warnings: string[] = [];
    const wanted = new Map<string, SceneEntitySpec>();
    for (const s of specs) if (!wanted.has(s.slug)) wanted.set(s.slug, s);

    let disposed = false;
    let shown: ShownSentence | undefined;
    let prepared: PreparedSentence | undefined;
    const controller = new AbortController();
    const instances: ActivityInstance[] = [];
    const missing: string[] = [];

    const result: LoadedActivityEntities = {
      instances,
      missing,
      warnings,
      bySlug: (slug) => instances.filter((i) => i.slug === slug),
      byId: (id) => instances.find((i) => i.instanceId === id),
      dispose() {
        if (disposed) return;
        disposed = true;
        live.delete(result);
        controller.abort();
        if (shown) {
          // No animation: the hide completes synchronously, so ids and loader refs are free at once.
          void options.stage.hide(shown, { animate: false });
          shown = undefined;
        } else if (prepared) {
          options.stage.discard(prepared);
          prepared = undefined;
        }
        instances.length = 0;
      },
    };
    live.add(result);

    if (!pkg) {
      missing.push(...wanted.keys());
      return result;
    }
    const graph = options.toSceneGraph(pkg.plan, sentenceId, pkg.assets).graph;
    const entities: SceneEntity[] = [];
    for (const [slug, spec] of wanted) {
      const e = graph.entities.find((x) => x.slug === slug);
      if (!e) {
        missing.push(slug);
        continue;
      }
      entities.push({
        ...e,
        interactionType: spec.interaction,
        ...(spec.instanceCount !== undefined ? { instanceCount: spec.instanceCount } : {}),
      });
    }
    try {
      prepared = await options.stage.prepare({ ...graph, entities }, controller.signal, sentenceId);
    } catch (err) {
      warnings.push(`prepare failed: ${err instanceof Error ? err.message : String(err)}`);
      warn(warnings[warnings.length - 1]!);
      if (!disposed) result.dispose();
      return result;
    }
    if (disposed) {
      options.stage.discard(prepared); // torn down while loading: nobody will show it
      prepared = undefined;
      return result;
    }
    warnings.push(...prepared.warnings);
    const spec = (slug: string) => wanted.get(slug)!;
    shown = options.stage.show(prepared, { animate: true });
    prepared = undefined;
    for (const inst of shown.instances) {
      instances.push({
        instanceId: inst.instanceId,
        slug: inst.slug,
        label: inst.label,
        interaction: spec(inst.slug).interaction,
        object: inst.object,
        entity: inst.entity,
      });
    }
    for (const slug of wanted.keys()) {
      if (!missing.includes(slug) && !instances.some((i) => i.slug === slug)) missing.push(slug);
    }
    return result;
  }

  return {
    load,
    boundsOf,
    isHeld,
    releaseGrab,
    lock,
    disposeAll() {
      for (const l of [...live]) l.dispose();
    },
  };
}
