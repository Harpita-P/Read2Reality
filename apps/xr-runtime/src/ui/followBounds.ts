// Cheap "where is the top of this model" for floating labels and buttons that follow an object.
//
// The local bounding box of a model is computed ONCE (when a label attaches), in the model root's own
// frame and independent of the root's current scale. Each frame the label only transforms the 8 box
// corners by the root's world matrix: constant cost, no hierarchy traversal and no allocation, however
// large the GLB is. (The old per-frame `Box3.setFromObject` walked the whole hierarchy and refreshed
// every descendant's world matrix on every frame.)
import { Box3, Matrix4, Vector3, type Mesh, type Object3D } from 'three';

/** The union of all mesh geometry boxes below `root`, in `root`'s local frame. Empty when there is no mesh. */
export function computeLocalBounds(root: Object3D): Box3 {
  const out = new Box3();
  const tmp = new Box3();
  const visit = (node: Object3D, relative: Matrix4): void => {
    const mesh = node as Mesh;
    if (mesh.isMesh && mesh.geometry) {
      if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
      const gb = mesh.geometry.boundingBox;
      if (gb && !gb.isEmpty()) out.union(tmp.copy(gb).applyMatrix4(relative));
    }
    for (const child of node.children) {
      child.updateMatrix();
      visit(child, new Matrix4().multiplyMatrices(relative, child.matrix));
    }
  };
  visit(root, new Matrix4());
  return out;
}

const corner = new Vector3();

/**
 * Writes the world-space centre of `local` into `centre` and returns the highest world y of its eight
 * corners. `object`'s world matrix is brought up to date through its ancestors only.
 */
export function worldTopAndCentre(object: Object3D, local: Box3, centre: Vector3): number {
  object.updateWorldMatrix(true, false);
  const m = object.matrixWorld;
  let top = -Infinity;
  const { min, max } = local;
  for (let i = 0; i < 8; i++) {
    corner.set(i & 1 ? max.x : min.x, i & 2 ? max.y : min.y, i & 4 ? max.z : min.z).applyMatrix4(m);
    if (corner.y > top) top = corner.y;
  }
  local.getCenter(corner).applyMatrix4(m);
  centre.copy(corner);
  return top;
}
