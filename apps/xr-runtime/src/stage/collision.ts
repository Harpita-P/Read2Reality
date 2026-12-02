// Collision hygiene for generated models (farm-style GLBs are single meshes of 150k to 680k vertices).
//
// What IWSDK 1.1.0 does with a model that carries PokeInteractable (Read & Explore, Discovery):
//  - InputSystem.setupEventListeners() calls `geometry.computeBoundsTree()` (three-mesh-bvh) on every
//    mesh below the entity, synchronously, the first time a geometry is seen, and again on hover if a
//    tree is missing. For a 300k-triangle mesh that is a main-thread stall of seconds on Quest, plus
//    the tree's memory, and it reorders the geometry's index buffer.
//  - Nothing then uses the tree: touch and grab pointers are sphere pointers, and IWSDK patches
//    SphereIntersector to test the geometry's bounding box only (grab/pointer-events-patch.js); ray
//    pointers only test RayInteractable entities, and grabbables deny rays. A grab-only entity (the
//    Spatial hens) never gets a tree at all, which is one reason those felt smooth.
//
// So models opt out of the tree: `computeBoundsTree` becomes a no-op on their geometry. The bounding
// box test that the pointers really use is unaffected.
import type { Mesh, Object3D } from 'three';

type Patchable = { computeBoundsTree: unknown };
const noop = (): void => {};

/** Stops IWSDK from building a BVH for the meshes below `root`. Idempotent; geometry is shared, so this is global to it. */
export function skipBvh(root: Object3D): void {
  root.traverse((node) => {
    const mesh = node as Mesh;
    if (!mesh.isMesh || !mesh.geometry) return;
    const geometry = mesh.geometry as unknown as Patchable;
    if (geometry.computeBoundsTree !== noop) geometry.computeBoundsTree = noop;
  });
}
