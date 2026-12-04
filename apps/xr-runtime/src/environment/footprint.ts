// Pure sizing of the decorative terrain from the page's laid-out entity footprint (stage-local XZ).
export interface FootprintPoint {
  x: number;
  z: number;
  /** Full width / depth of the entity (a row of instances counts as one wide footprint). */
  width: number;
  depth: number;
}
export interface TerrainFit {
  cx: number;
  cz: number;
  radiusX: number;
  radiusZ: number;
}
export const TERRAIN_LIMITS = { minRadiusX: 0.4, maxRadiusX: 0.9, minRadiusZ: 0.28, maxRadiusZ: 0.55 } as const;
/** Margin over the bounding rectangle, and sqrt(2) so an ellipse contains the rectangle's corners. */
const MARGIN = 1.22;
const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
/**
 * Ellipse around the union of all footprints. The blob outline shrinks by at most about 10 percent,
 * which the margin covers. Falls back to the minimum size when there are no usable points.
 */
export function fitTerrain(points: readonly FootprintPoint[]): TerrainFit {
  const L = TERRAIN_LIMITS;
  const ok = points.filter((p) => Number.isFinite(p.x) && Number.isFinite(p.z));
  if (ok.length === 0) return { cx: 0, cz: 0, radiusX: L.minRadiusX, radiusZ: L.minRadiusZ };
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const p of ok) {
    const hw = Math.max(0, Number.isFinite(p.width) ? p.width : 0) / 2;
    const hd = Math.max(0, Number.isFinite(p.depth) ? p.depth : 0) / 2;
    minX = Math.min(minX, p.x - hw);
    maxX = Math.max(maxX, p.x + hw);
    minZ = Math.min(minZ, p.z - hd);
    maxZ = Math.max(maxZ, p.z + hd);
  }
  return {
    cx: (minX + maxX) / 2,
    cz: (minZ + maxZ) / 2,
    radiusX: clamp(((maxX - minX) / 2) * Math.SQRT2 * MARGIN, L.minRadiusX, L.maxRadiusX),
    radiusZ: clamp(((maxZ - minZ) / 2) * Math.SQRT2 * MARGIN, L.minRadiusZ, L.maxRadiusZ),
  };
}
