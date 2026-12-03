// Camera framing for the NON-immersive preview (the page with the Enter VR button). Pure maths, no three.js:
// given the bounds of what is visible, the camera's vertical field of view and the viewport aspect ratio, find
// the camera position that shows all eight bounding-box corners with a margin around them. Never used in an
// immersive session, where the headset owns the camera.
export type Vec3 = readonly [number, number, number];
export interface Bounds {
  min: Vec3;
  max: Vec3;
}
export interface Framing {
  position: Vec3;
  target: Vec3;
  distance: number;
}
export const PREVIEW_MARGIN = 0.14;
/** Camera looks along -Z toward the scene, a little from above (radians). */
export const PREVIEW_ELEVATION = (10 * Math.PI) / 180;
const MIN_DISTANCE = 0.6;
const MIN_EXTENT = 0.05;
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a: Vec3): Vec3 => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};
/**
 * @param fovDegrees vertical field of view of the camera
 * @param aspect     viewport width / height
 * @param margin     extra room around the content as a fraction of its projected size (0.14 = 14%)
 */
export function computeFraming(bounds: Bounds, fovDegrees: number, aspect: number, margin: number = PREVIEW_MARGIN, elevation: number = PREVIEW_ELEVATION): Framing {
  const target: Vec3 = [0, 1, 2].map((i) => (bounds.min[i]! + bounds.max[i]!) / 2) as unknown as Vec3;
  const tanV = Math.tan((Math.min(Math.max(fovDegrees, 1), 170) * Math.PI) / 360);
  const tanH = tanV * (Number.isFinite(aspect) && aspect > 0 ? aspect : 1);
  // Viewing direction from the target to the camera: +Z (the side the content faces), raised by `elevation`.
  const toCam: Vec3 = norm([0, Math.sin(elevation), Math.cos(elevation)]);
  const forward: Vec3 = [-toCam[0], -toCam[1], -toCam[2]];
  const right = norm(cross(forward, [0, 1, 0]));
  const up = cross(right, forward);
  const scale = 1 + Math.max(0, margin);
  let distance = MIN_DISTANCE;
  for (const x of [bounds.min[0], bounds.max[0]]) {
    for (const y of [bounds.min[1], bounds.max[1]]) {
      for (const z of [bounds.min[2], bounds.max[2]]) {
        const r = sub([x, y, z], target);
        // A corner at depth d + dz from the camera must satisfy |lateral| * scale <= (d + dz) * tan(half fov).
        const need = Math.max((Math.abs(dot(r, right)) * scale) / tanH, (Math.abs(dot(r, up)) * scale) / tanV);
        distance = Math.max(distance, need - dot(r, forward));
      }
    }
  }
  // A flat or tiny box would otherwise put the camera on top of it.
  const size = Math.max(bounds.max[0] - bounds.min[0], bounds.max[1] - bounds.min[1], bounds.max[2] - bounds.min[2], MIN_EXTENT);
  distance = Math.max(distance, size * 0.5);
  return { position: [target[0] + toCam[0] * distance, target[1] + toCam[1] * distance, target[2] + toCam[2] * distance], target, distance };
}
/** True when every corner of `bounds` lies inside the view (with no margin). Used by tests. */
export function fits(bounds: Bounds, framing: Framing, fovDegrees: number, aspect: number): boolean {
  const tanV = Math.tan((fovDegrees * Math.PI) / 360);
  const tanH = tanV * aspect;
  const forward = norm(sub(framing.target, framing.position));
  const right = norm(cross(forward, [0, 1, 0]));
  const up = cross(right, forward);
  for (const x of [bounds.min[0], bounds.max[0]]) {
    for (const y of [bounds.min[1], bounds.max[1]]) {
      for (const z of [bounds.min[2], bounds.max[2]]) {
        const r = sub([x, y, z], framing.position);
        const depth = dot(r, forward);
        if (depth <= 0 || Math.abs(dot(r, right)) > depth * tanH + 1e-9 || Math.abs(dot(r, up)) > depth * tanV + 1e-9) return false;
      }
    }
  }
  return true;
}
