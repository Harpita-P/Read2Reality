// TEMPORARY MILESTONE FIXTURE (not book content): wires a hard-coded SceneEntity
// list into the IWSDK world. Replace with generation-engine output later.
import { OneHandGrabbable, PokeInteractable } from '@iwsdk/core';
import type { World } from '@iwsdk/core';
import type { Object3D } from 'three';
import type { SceneEntity } from '@wonderpages/shared';
import { EntityIdTag } from '../components/EntityIdTag';
import type { EntityRegistry } from '../EntityRegistry';
import type { GlbLoader } from '../GlbLoader';

export interface BuiltEntity {
  entityId: string;
  slug: string;
  label: string;
  object: Object3D;
}

export interface BuiltScene {
  entities: readonly BuiltEntity[];
  /** Destroys ECS entities, disposes loader instances, deactivates registry slugs. */
  teardown(): void;
}

export interface BuildTestSceneOptions {
  world: World;
  loader: GlbLoader;
  registry: EntityRegistry;
  entities: readonly SceneEntity[];
  /** Called after each entity is created (e.g. to bind visual effects). */
  onEntity?: (built: BuiltEntity) => void;
  /** Called before an entity is destroyed during teardown. */
  onEntityRemoved?: (built: BuiltEntity) => void;
}

export async function buildTestScene(options: BuildTestSceneOptions): Promise<BuiltScene> {
  const { world, loader, registry } = options;
  const built: BuiltEntity[] = [];
  const cleanups: Array<() => void> = [];

  for (const spec of options.entities) {
    try {
      const entityId = registry.resolve(spec.slug);
      const result = await loader.load(spec.assetUrl);
      if (!result.ok) {
        console.error(`[WonderPages] skipping "${spec.slug}": ${result.url}: ${result.reason}`);
        registry.deactivate(spec.slug);
        continue;
      }

      const object = result.instance;
      const entity = world.createTransformEntity(object);
      // Transform sync is attached by createTransformEntity, so these writes
      // go through to the ECS Transform component.
      object.position.set(spec.position.x, spec.position.y, spec.position.z);
      object.rotation.set(spec.rotation.x, spec.rotation.y, spec.rotation.z);
      object.scale.setScalar(spec.scale);

      entity.addComponent(EntityIdTag, { value: entityId });
      // Both need a raycastable mesh in the object tree; GLB meshes provide it.
      entity.addComponent(spec.interactionType === 'poke' ? PokeInteractable : OneHandGrabbable);

      const record: BuiltEntity = { entityId, slug: spec.slug, label: spec.label, object };
      built.push(record);
      cleanups.push(() => {
        options.onEntityRemoved?.(record);
        // destroy() (not dispose()) so shared cached geometry/materials stay intact.
        entity.destroy();
        loader.dispose(result.instanceId);
        registry.deactivate(spec.slug);
      });
      options.onEntity?.(record);
    } catch (err) {
      console.error(`[WonderPages] failed to build "${spec.slug}":`, err);
    }
  }

  return {
    entities: built,
    teardown() {
      for (const c of cleanups.splice(0)) {
        try {
          c();
        } catch (err) {
          console.error('[WonderPages] scene teardown error:', err);
        }
      }
      built.length = 0;
    },
  };
}
