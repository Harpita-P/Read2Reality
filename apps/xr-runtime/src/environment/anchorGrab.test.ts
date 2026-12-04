import { Euler, Quaternion, Raycaster, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import {
  ANCHOR_LIMITS,
  clampAnchorY,
  keepClearOfHead,
  snapshotBaseline,
  solveAnchor,
  terrainGrabAllowed,
  terrainMustRelease,
  yawOfQuaternion,
  type Hand,
} from './anchorGrab';
import { outlineRadius } from './Terrain';
import { createRimCollider } from './TerrainGrab';

const q = (x: number, y: number, z: number): Quaternion => new Quaternion().setFromEuler(new Euler(x, y, z, 'YXZ'));

describe('anchor grab maths', () => {
  it('extracts yaw only, ignoring pitch and roll', () => {
    expect(yawOfQuaternion(q(0, 0.7, 0))).toBeCloseTo(0.7);
    expect(yawOfQuaternion(q(0.5, -1.1, 0))).toBeCloseTo(-1.1);
    expect(yawOfQuaternion(q(Math.PI / 2 - 0.05, 0.3, 0))).toBeCloseTo(0.3, 1);
    expect(yawOfQuaternion(q(0, 0, 0.9))).toBeCloseTo(0);
  });
  it('one hand: translates freely and turns about the vertical through the grab point', () => {
    const base = snapshotBaseline({ position: new Vector3(0, 1, -1), yaw: 0.2 }, [{ point: new Vector3(1, 1, -1), quaternion: q(0, 0, 0) }]);
    const moved = solveAnchor(base, [{ point: new Vector3(1.5, 1.3, -1), quaternion: q(0.6, 0, 0) }]); // pitch only
    expect(moved.yaw).toBeCloseTo(0.2);
    expect(moved.position.toArray()).toEqual([0.5, 1.3, -1].map((v) => expect.closeTo(v, 5)));
    const turned = solveAnchor(base, [{ point: new Vector3(1, 1, -1), quaternion: q(0, Math.PI / 2, 0) }]);
    expect(turned.yaw).toBeCloseTo(0.2 + Math.PI / 2);
    expect(turned.position.y).toBeCloseTo(1);
    expect(turned.position.distanceTo(new Vector3(1, 1, -1))).toBeCloseTo(1); // radius about the grab point is kept
  });
  it('two hands: yaw follows the line between them', () => {
    const base = snapshotBaseline({ position: new Vector3(0, 1, 0), yaw: 0 }, [
      { point: new Vector3(-0.3, 1, 0), quaternion: q(0, 0, 0) },
      { point: new Vector3(0.3, 1, 0), quaternion: q(0, 0, 0) },
    ]);
    const r = solveAnchor(base, [
      { point: new Vector3(0, 1, 0.3), quaternion: q(0, 0, 0) },
      { point: new Vector3(0, 1, -0.3), quaternion: q(0, 0, 0) },
    ]);
    expect(Math.abs(r.yaw)).toBeCloseTo(Math.PI / 2);
  });
  it('clamps surface height and keeps the terrain off the head', () => {
    expect(clampAnchorY(-5, 0.9)).toBeCloseTo(ANCHOR_LIMITS.minSurfaceY - 0.9);
    expect(clampAnchorY(5, 0.9)).toBeCloseTo(ANCHOR_LIMITS.maxSurfaceY - 0.9);
    expect(clampAnchorY(0.2, 0.9)).toBe(0.2);
    const p = keepClearOfHead(new Vector3(0.1, 0, 0), 0, { x: 0, z: 0 }, { x: 0, z: 0 });
    expect(Math.hypot(p.x, p.z)).toBeGreaterThanOrEqual(ANCHOR_LIMITS.minHeadDistance - 1e-6);
    const far = new Vector3(0, 0, -1);
    expect(keepClearOfHead(far, 0, { x: 0, z: 0 }, { x: 0, z: 0 })).toBe(far);
  });
  it('terrain and object grabs exclude each other per hand', () => {
    const none = new Set<Hand>();
    const right = new Set<Hand>(['right']);
    expect(terrainGrabAllowed('left', none)).toBe(true);
    expect(terrainGrabAllowed('right', right)).toBe(false);
    expect(terrainGrabAllowed('left', right)).toBe(true);
    expect(terrainGrabAllowed(undefined, none)).toBe(false);
    expect(terrainMustRelease(new Set<Hand>(['left', 'right']), right)).toBe(true);
    expect(terrainMustRelease(new Set<Hand>(['left']), right)).toBe(false);
  });
  it('rim collider is a ring: raycastable at the rim, empty in the middle', () => {
    const g = createRimCollider(7, 0.6, 0.4);
    g.updateMatrixWorld(true);
    const down = (x: number, z: number): number => {
      const rc = new (require('three').Raycaster)(new Vector3(x, 1, z), new Vector3(0, -1, 0));
      return rc.intersectObject(g, true).length;
    };
    expect(down(0, 0)).toBe(0);
    expect(down(0.2, 0.1)).toBe(0);
    let hits = 0;
    for (let i = 0; i < 16; i++) {
      const t = (i / 16) * Math.PI * 2;
      hits += down(Math.cos(t) * 0.6 * outlineRadius(t, 7) * 0.97, -Math.sin(t) * 0.4 * outlineRadius(t, 7) * 0.97) > 0 ? 1 : 0;
    }
    expect(hits).toBeGreaterThanOrEqual(14);
  });
});
