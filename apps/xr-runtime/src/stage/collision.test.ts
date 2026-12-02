import { describe, expect, it } from 'vitest';
import { BoxGeometry, Group, Mesh, MeshBasicMaterial } from 'three';
import { skipBvh } from './collision';

describe('skipBvh', () => {
  it('replaces computeBoundsTree on every mesh geometry so IWSDK builds no BVH', () => {
    const geometry = new BoxGeometry(1, 1, 1);
    let built = 0;
    (geometry as unknown as { computeBoundsTree: () => void }).computeBoundsTree = () => void built++;
    const root = new Group();
    root.add(new Mesh(geometry, new MeshBasicMaterial()));
    skipBvh(root);
    skipBvh(root); // idempotent
    (geometry as unknown as { computeBoundsTree: () => void }).computeBoundsTree();
    expect(built).toBe(0);
  });
});
