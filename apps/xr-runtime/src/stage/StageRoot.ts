// StageRoot: the head-anchored group that holds every sentence entity. Planned
// positions are stage-local; only the root is moved, never the entities.
//
// IWSDK parent option check (installed @iwsdk/core 1.1.0, dist/ecs/world.d.ts):
//   createTransformEntity(object?: Object3D, parentOrOptions?: Entity | { parent?: Entity; persistent?: boolean }): Entity
// RESULT: a parent IS supported, but it must be an ECS `Entity`, not an Object3D.
// CHOSEN DESIGN: the root group itself is wrapped in a transform entity
// (`StageRoot.entity`), and children are created with
// `world.createTransformEntity(object, { parent: stageRoot.entity })` (see
// `childOptions()`), so the Object3D hierarchy and the ECS hierarchy agree.
// FALLBACK (if a future SDK drops the option, or a fake world lacks it): call
// `world.createTransformEntity(object)` and `stageRoot.group.add(object)`;
// `attachChild()` does exactly that. Passthrough: no background is set here.
import type { Entity, World } from '@iwsdk/core';
import { Group, type Object3D } from 'three';

/** Structural copy of xr-behaviors' StagePose, so the runtime needs no import. */
export interface StagePoseLike {
  origin: { x: number; y: number; z: number };
  yawRadians: number;
  surfaceOffsetY: number;
}

/** The slice of IWSDK `World` the stage root needs (lets tests pass a fake). */
export type StageWorld = Pick<World, 'createTransformEntity'>;

export interface StageRootOptions {
  /**
   * Surface height the plan was compiled against (StageConfig.surfaceHeightMeters,
   * 0.9 by default). The root is shifted by `surfaceOffsetY - plannedSurfaceHeightMeters`
   * so planned entity heights land on the child's reachable surface.
   */
  plannedSurfaceHeightMeters?: number;
}

export interface StageRoot {
  readonly group: Group;
  readonly entity: Entity;
  /** Moves the root to a head-anchored pose. Entities are untouched. */
  recenter(pose: StagePoseLike): void;
  /** Options to pass as the second argument of `world.createTransformEntity`. */
  childOptions(): { parent: Entity };
  /** Fallback when a parent entity is unavailable: add an object to the group directly. */
  attachChild(object: Object3D): void;
  dispose(): void;
}

const DEFAULT_PLANNED_SURFACE_HEIGHT = 0.9;

export function createStageRoot(world: StageWorld, options: StageRootOptions = {}): StageRoot {
  const planned = options.plannedSurfaceHeightMeters ?? DEFAULT_PLANNED_SURFACE_HEIGHT;
  const group = new Group();
  group.name = 'wonderpages-stage-root';
  const entity = world.createTransformEntity(group);
  let disposed = false;
  return {
    group,
    entity,
    recenter(pose) {
      group.position.set(pose.origin.x, pose.origin.y + pose.surfaceOffsetY - planned, pose.origin.z);
      group.rotation.set(0, pose.yawRadians, 0);
      group.updateMatrixWorld(true);
    },
    childOptions: () => ({ parent: entity }),
    attachChild: (object) => void group.add(object),
    dispose() {
      if (disposed) return;
      disposed = true;
      entity.destroy();
    },
  };
}
