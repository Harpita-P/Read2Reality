import { Raycaster, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { fitTerrain, TERRAIN_LIMITS } from './footprint';
import { resolveTerrainOptions } from './enable';
import { createTerrain, terrainOutline } from './Terrain';

describe('terrain', () => {
  it('outline is deterministic, closed (no repeated point) and non-degenerate', () => {
    const a = terrainOutline(3);
    expect(terrainOutline(3)).toEqual(a);
    expect(terrainOutline(4)).not.toEqual(a);
    expect(a[0]).not.toEqual(a[a.length - 1]);
    for (const [x, y] of a) expect(Math.hypot(x, y)).toBeGreaterThan(0.7);
  });
  it('sizes from the footprint and clamps', () => {
    expect(fitTerrain([])).toMatchObject({ radiusX: TERRAIN_LIMITS.minRadiusX, radiusZ: TERRAIN_LIMITS.minRadiusZ });
    const wide = fitTerrain([{ x: -5, z: -9, width: 1, depth: 1 }, { x: 5, z: 9, width: 1, depth: 1 }]);
    expect(wide.radiusX).toBe(TERRAIN_LIMITS.maxRadiusX);
    expect(wide.radiusZ).toBe(TERRAIN_LIMITS.maxRadiusZ);
    const mid = fitTerrain([{ x: -0.4, z: -0.5, width: 0.2, depth: 0.2 }, { x: 0.4, z: -0.5, width: 0.2, depth: 0.2 }]);
    expect(mid.cx).toBeCloseTo(0);
    expect(mid.cz).toBeCloseTo(-0.5);
    expect(mid.radiusX).toBeGreaterThan(0.6);
  });
  it('is decorative: no raycast hits, no entity data', () => {
    const g = createTerrain({ radiusX: 0.5, radiusZ: 0.4 });
    expect(g.userData.decorative).toBe(true);
    g.updateMatrixWorld(true);
    const rc = new Raycaster(new Vector3(0, 1, 0), new Vector3(0, -1, 0));
    expect(rc.intersectObject(g, true)).toHaveLength(0);
  });
  it('opt-out via package or ?terrain=0', () => {
    expect(resolveTerrainOptions(undefined, '')).toEqual({});
    expect(resolveTerrainOptions({ terrain: false }, '')).toBeUndefined();
    expect(resolveTerrainOptions(undefined, '?terrain=0')).toBeUndefined();
    expect(resolveTerrainOptions({ terrain: { seed: 2 } }, '?terrain=0')).toBeUndefined();
    expect(resolveTerrainOptions({ terrain: { seed: 2 } }, '')).toMatchObject({ seed: 2 });
  });
});
