// Pure maths for grabbing the experience anchor (the stage root) by its terrain. The anchor only ever
// translates and turns about the vertical axis: it is never pitched, rolled or scaled.
import { Quaternion, Vector3 } from 'three';

export type Hand = 'left' | 'right';

/** Terrain surface height limits above the floor (world metres), and the closest it may come to the head. */
export const ANCHOR_LIMITS = { minSurfaceY: 0.3, maxSurfaceY: 1.6, minHeadDistance: 0.3 } as const;

const TAU = Math.PI * 2;
/** Wraps an angle to (-PI, PI]. */
export const wrapAngle = (a: number): number => {
  const w = ((((a + Math.PI) % TAU) + TAU) % TAU) - Math.PI;
  return w === -Math.PI ? Math.PI : w;
};

/** Twist of `q` about world +Y (swing-twist split): pitch and roll are discarded. 0 for a pure flip. */
export function yawOfQuaternion(q: Quaternion): number {
  if (Math.hypot(q.y, q.w) < 1e-6) return 0;
  return wrapAngle(2 * Math.atan2(q.y, q.w));
}

/** The upright quaternion for a yaw angle. */
export const yawQuaternion = (yaw: number, out = new Quaternion()): Quaternion => out.setFromAxisAngle(new Vector3(0, 1, 0), yaw);

/** Angle of a horizontal vector about +Y, same sign convention as `Object3D.rotation.y`. */
const angleOf = (x: number, z: number): number => Math.atan2(-z, x);

export interface PointerSample {
  point: Vector3;
  quaternion: Quaternion;
}
export interface AnchorPose {
  position: Vector3;
  yaw: number;
}
export interface AnchorBaseline {
  pose: AnchorPose;
  samples: PointerSample[];
}
/** Copies the pointer data so a baseline never aliases the SDK's live vectors. */
export function snapshotBaseline(pose: AnchorPose, samples: readonly PointerSample[]): AnchorBaseline {
  return {
    pose: { position: pose.position.clone(), yaw: pose.yaw },
    samples: samples.map((s) => ({ point: s.point.clone(), quaternion: s.quaternion.clone() })),
  };
}

const MIN_HAND_SPAN = 0.03;
/**
 * New anchor pose for one or two grabbing pointers. The anchor follows the pivot (the pointer, or the
 * midpoint of two) and turns by the yaw part of the hand's rotation (one hand) or of the line between
 * the hands (two hands), about the vertical axis through the pivot.
 */
export function solveAnchor(base: AnchorBaseline, now: readonly PointerSample[]): AnchorPose {
  const n = Math.min(base.samples.length, now.length, 2);
  if (n === 0) return { position: base.pose.position.clone(), yaw: base.pose.yaw };
  const pivot0 = new Vector3();
  const pivot = new Vector3();
  for (let i = 0; i < n; i++) {
    pivot0.add(base.samples[i]!.point);
    pivot.add(now[i]!.point);
  }
  pivot0.divideScalar(n);
  pivot.divideScalar(n);
  let delta = 0;
  if (n === 1) {
    const dq = now[0]!.quaternion.clone().multiply(base.samples[0]!.quaternion.clone().invert());
    delta = yawOfQuaternion(dq);
  } else {
    const a0 = base.samples[1]!.point.clone().sub(base.samples[0]!.point);
    const a1 = now[1]!.point.clone().sub(now[0]!.point);
    if (Math.hypot(a0.x, a0.z) > MIN_HAND_SPAN && Math.hypot(a1.x, a1.z) > MIN_HAND_SPAN) {
      delta = wrapAngle(angleOf(a1.x, a1.z) - angleOf(a0.x, a0.z));
    }
  }
  const offset = base.pose.position.clone().sub(pivot0).applyAxisAngle(new Vector3(0, 1, 0), delta);
  return { position: pivot.add(offset), yaw: wrapAngle(base.pose.yaw + delta) };
}

/** Clamps the anchor's y so the terrain surface (`surfaceLocalY` above the anchor origin) stays in the allowed band. */
export function clampAnchorY(y: number, surfaceLocalY: number, limits = ANCHOR_LIMITS): number {
  const lo = limits.minSurfaceY - surfaceLocalY;
  const hi = limits.maxSurfaceY - surfaceLocalY;
  return Math.min(hi, Math.max(lo, y));
}

/**
 * Pushes the anchor horizontally so the terrain centre (stage-local `centre`) stays at least `minDistance`
 * from the head. Returns the (possibly new) anchor position.
 */
export function keepClearOfHead(
  position: Vector3,
  yaw: number,
  centre: { x: number; z: number },
  head: { x: number; z: number },
  minDistance = ANCHOR_LIMITS.minHeadDistance,
): Vector3 {
  const c = new Vector3(centre.x, 0, centre.z).applyAxisAngle(new Vector3(0, 1, 0), yaw).add(position);
  const dx = c.x - head.x;
  const dz = c.z - head.z;
  const d = Math.hypot(dx, dz);
  if (d >= minDistance) return position;
  const out = position.clone();
  if (d < 1e-6) return out.setZ(out.z - minDistance); // exactly on the head: any direction; away along -z
  const push = (minDistance - d) / d;
  out.x += dx * push;
  out.z += dz * push;
  return out;
}

/** True when `hand` may start a terrain grab: it holds no object. */
export const terrainGrabAllowed = (hand: Hand | undefined, objectHands: ReadonlySet<Hand>): boolean =>
  hand !== undefined && !objectHands.has(hand);

/** True when a terrain grab held by `terrainHands` must be dropped because one of those hands now holds an object. */
export const terrainMustRelease = (terrainHands: ReadonlySet<Hand>, objectHands: ReadonlySet<Hand>): boolean => {
  for (const h of terrainHands) if (objectHands.has(h)) return true;
  return false;
};
