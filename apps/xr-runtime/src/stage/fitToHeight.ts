// TEMPORARY MILESTONE FIXTURE helper: normalizes a model of unknown size (for
// example a generated GLB) to a target height, standing on a given base point.
import type { Vector3Like } from '@wonderpages/shared';

export interface BoundsLike {
  min: Vector3Like;
  max: Vector3Like;
}

export interface FitResult {
  scale: number;
  position: Vector3Like;
}

/**
 * Uniform scale and root position so the model's bounding box (measured with an
 * identity transform) is `targetHeight` tall and its bottom-center sits at
 * `base`, after a yaw rotation of `yaw` radians about +Y. Returns null when the
 * bounds are empty, flat or non-finite, so the caller can fall back.
 */
export function fitToHeight(
  bounds: BoundsLike,
  targetHeight: number,
  base: Vector3Like,
  yaw = 0,
): FitResult | null {
  const height = bounds.max.y - bounds.min.y;
  if (!Number.isFinite(height) || height <= 0 || !(targetHeight > 0)) return null;
  const scale = targetHeight / height;
  // Bottom-center of the box in model space, scaled, then yawed.
  const cx = ((bounds.min.x + bounds.max.x) / 2) * scale;
  const cy = bounds.min.y * scale;
  const cz = ((bounds.min.z + bounds.max.z) / 2) * scale;
  if (![cx, cy, cz].every(Number.isFinite)) return null;
  const cos = Math.cos(yaw);
  const sin = Math.sin(yaw);
  return {
    scale,
    position: {
      x: base.x - (cx * cos + cz * sin),
      y: base.y - cy,
      z: base.z - (-cx * sin + cz * cos),
    },
  };
}
