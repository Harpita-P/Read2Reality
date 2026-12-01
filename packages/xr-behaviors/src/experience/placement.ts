// Pure placement helpers for the sentence stage. No Three.js, no IWSDK.
//
// Dependency note: the zone defaults live in generation-engine's
// DEFAULT_STAGE_CONFIG.reachBox, but generation-engine already depends on
// xr-behaviors, so importing it here would create a package cycle (and break
// `tsc --build`). The helper `comfortZoneFromReachBox` takes the reach box (its
// type is in @wonderpages/shared) so there is still one definition of the
// numbers; callers pass `DEFAULT_STAGE_CONFIG.reachBox`.
import type { StageConfig, Vector3Like } from '@wonderpages/shared';

/** Stage-local box in which instances may be placed. */
export interface ComfortZone {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  maxHeight: number;
  /** Smallest centre-to-centre distance between neighbours in a row. */
  minPitchMeters: number;
}

export const DEFAULT_MIN_PITCH_METERS = 0.12;

/** Builds a ComfortZone from a StageConfig reach box (e.g. DEFAULT_STAGE_CONFIG.reachBox). */
export function comfortZoneFromReachBox(
  reachBox: StageConfig['reachBox'],
  minPitchMeters: number = DEFAULT_MIN_PITCH_METERS,
): ComfortZone {
  return {
    minX: reachBox.minX,
    maxX: reachBox.maxX,
    minZ: reachBox.minZ,
    maxZ: reachBox.maxZ,
    maxHeight: reachBox.maxHeightMeters,
    minPitchMeters,
  };
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

export interface InstanceLayoutInput {
  position: Vector3Like;
  /** widthMeters is the width of the whole row of instances. */
  footprint: { widthMeters: number; depthMeters: number };
  instanceCount: number;
}

/**
 * Positions for `instanceCount` copies, spread along x and centred on the planned
 * position. Pitch is `footprint.widthMeters / n`, raised to `minPitchMeters`, then
 * reduced if the row would not fit the zone. The row is shifted into the zone and
 * every position is clamped to it. One instance keeps the planned position (clamped).
 */
export function layoutInstances(e: InstanceLayoutInput, zone: ComfortZone): Vector3Like[] {
  const n = Math.max(1, Math.floor(Number.isFinite(e.instanceCount) ? e.instanceCount : 1));
  const zoneWidth = Math.max(0, zone.maxX - zone.minX);
  const width = Number.isFinite(e.footprint.widthMeters) ? Math.max(0, e.footprint.widthMeters) : 0;

  let pitch = Math.max(width / n, zone.minPitchMeters);
  if (n > 1 && pitch * (n - 1) > zoneWidth) pitch = zoneWidth / (n - 1);
  const span = n > 1 ? pitch * (n - 1) : 0;

  // Centre on the planned x, then slide the row so both ends are inside the zone.
  let start = e.position.x - span / 2;
  start = Math.min(start, zone.maxX - span);
  start = Math.max(start, zone.minX);

  const y = clamp(e.position.y, 0, zone.maxHeight);
  const z = clamp(e.position.z, zone.minZ, zone.maxZ);
  const out: Vector3Like[] = [];
  for (let i = 0; i < n; i++) {
    out.push({ x: clamp(start + i * pitch, zone.minX, zone.maxX), y, z });
  }
  return out;
}

export interface StagePoseConfig {
  /** Surface height below the head. Default 0.45. */
  headToSurfaceMeters: number;
  minSurfaceHeightMeters: number;
  maxSurfaceHeightMeters: number;
}

export const DEFAULT_STAGE_POSE_CONFIG: StagePoseConfig = {
  headToSurfaceMeters: 0.45,
  minSurfaceHeightMeters: 0.55,
  maxSurfaceHeightMeters: 1.0,
};

export interface StagePose {
  /** Floor-level origin under the head (y = 0). */
  origin: Vector3Like;
  /** Rotation about +Y, from head yaw projected onto the floor. */
  yawRadians: number;
  /** Surface height: clamp(headY - 0.45, 0.55, 1.0) by default. */
  surfaceOffsetY: number;
}

/** Stage origin follows the head's horizontal position and floor-projected yaw. */
export function computeStagePose(
  head: { position: Vector3Like; yawRadians: number },
  cfg: StagePoseConfig = DEFAULT_STAGE_POSE_CONFIG,
): StagePose {
  return {
    origin: { x: head.position.x, y: 0, z: head.position.z },
    yawRadians: head.yawRadians,
    surfaceOffsetY: clamp(
      head.position.y - cfg.headToSurfaceMeters,
      cfg.minSurfaceHeightMeters,
      cfg.maxSurfaceHeightMeters,
    ),
  };
}

/**
 * Yaw (rotation about +Y, 0 = facing -z) of a head orientation quaternion, using
 * only the forward vector's projection onto the floor so pitch and roll are
 * ignored. Returns `fallbackYaw` when looking straight up or down.
 */
export function yawFromQuaternion(
  q: { x: number; y: number; z: number; w: number },
  fallbackYaw = 0,
): number {
  // Forward = q * (0, 0, -1)
  const fx = -2 * (q.x * q.z + q.w * q.y);
  const fz = -(1 - 2 * (q.x * q.x + q.y * q.y));
  if (!Number.isFinite(fx) || !Number.isFinite(fz) || Math.hypot(fx, fz) < 1e-6) return fallbackYaw;
  return Math.atan2(-fx, -fz);
}
