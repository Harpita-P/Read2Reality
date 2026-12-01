// Pure, deterministic placement geometry. Coordinates are local-floor metres, user at the
// origin facing -z. An entity position is the point the model stands on (x/z centre, y base).
import type { SpatialRelation, StageAnchorName, StageConfig, TargetRegion, Vector3Like } from '@wonderpages/shared';

export interface Footprint {
  widthMeters: number; // x extent
  depthMeters: number; // z extent
  heightMeters: number; // y extent
}

export interface PlacedFootprint {
  position: Vector3Like;
  footprint: Footprint;
}

export type RelativeResolution =
  | { rejected: false; position: Vector3Like; targetRegion: TargetRegion }
  | { rejected: true };

/** Tolerance added to Target_Regions and the gap left between a subject and its reference. */
export const PLACEMENT_TOLERANCE_METERS = 0.05;

/** Float slack for the `below` room check, so an elevation exactly equal to the subject height passes. */
const BELOW_EPSILON_METERS = 1e-9;

export function resolveAnchor(anchor: StageAnchorName, stageConfig: StageConfig): Vector3Like {
  const a = stageConfig.anchors[anchor];
  return { x: a.x, y: stageConfig.surfaceHeightMeters, z: a.z };
}

export function deriveFootprint(heightMeters: number, stageConfig: StageConfig): Footprint {
  const side = heightMeters * stageConfig.footprintAspectRatio;
  return { widthMeters: side, depthMeters: side, heightMeters };
}

/** Horizontal (x/z) overlap with positive area; footprints that merely touch do not overlap. */
export function footprintsOverlap(a: PlacedFootprint, b: PlacedFootprint): boolean {
  const dx = Math.abs(a.position.x - b.position.x);
  const dz = Math.abs(a.position.z - b.position.z);
  return (
    dx < (a.footprint.widthMeters + b.footprint.widthMeters) / 2 &&
    dz < (a.footprint.depthMeters + b.footprint.depthMeters) / 2
  );
}

/** Inclusive bounds: the whole footprint and the entity top must lie inside the reach box. */
export function withinReachBox(position: Vector3Like, footprint: Footprint, stageConfig: StageConfig): boolean {
  const r = stageConfig.reachBox;
  const hw = footprint.widthMeters / 2;
  const hd = footprint.depthMeters / 2;
  return (
    position.x - hw >= r.minX &&
    position.x + hw <= r.maxX &&
    position.z - hd >= r.minZ &&
    position.z + hd <= r.maxZ &&
    position.y + footprint.heightMeters <= r.maxHeightMeters
  );
}

export interface PlacementViolations {
  outOfReach: string[];
  overlaps: Array<[string, string]>;
}

/** Sentence-level check used by the Compiler: which entities leave the reach box or overlap. */
export function findPlacementViolations(
  entities: ReadonlyArray<PlacedFootprint & { slug: string }>,
  stageConfig: StageConfig,
): PlacementViolations {
  const outOfReach = entities.filter((e) => !withinReachBox(e.position, e.footprint, stageConfig)).map((e) => e.slug);
  const overlaps: Array<[string, string]> = [];
  for (let i = 0; i < entities.length; i++) {
    for (let j = i + 1; j < entities.length; j++) {
      if (footprintsOverlap(entities[i]!, entities[j]!)) overlaps.push([entities[i]!.slug, entities[j]!.slug]);
    }
  }
  return { outOfReach, overlaps };
}

function box(minX: number, maxX: number, minY: number, maxY: number, minZ: number, maxZ: number): TargetRegion {
  return { minX, maxX, minY, maxY, minZ, maxZ, toleranceMeters: PLACEMENT_TOLERANCE_METERS };
}

/**
 * Resolves a relative placement and its Target_Region. Affordance checks belong to the validator;
 * this rejects only when the resulting subject placement falls outside the reach box or below the
 * stage surface. Every region spans the reference's x/z position.
 */
export function resolveRelative(
  relation: SpatialRelation,
  referencePosition: Vector3Like,
  referenceFootprint: Footprint,
  subjectFootprint: Footprint,
  stageConfig: StageConfig,
): RelativeResolution {
  const tol = PLACEMENT_TOLERANCE_METERS;
  const ref = referencePosition;
  const rw = referenceFootprint.widthMeters / 2;
  const rd = referenceFootprint.depthMeters / 2;
  const refTop = ref.y + referenceFootprint.heightMeters;
  const sw = subjectFootprint.widthMeters;
  const sd = subjectFootprint.depthMeters;
  const sh = subjectFootprint.heightMeters;
  const surface = stageConfig.surfaceHeightMeters;

  let position: Vector3Like;
  let region: TargetRegion;

  switch (relation) {
    case 'near':
      position = { x: ref.x + rw + sw / 2 + tol, y: ref.y, z: ref.z };
      region = box(ref.x - rw - sw - tol, ref.x + rw + sw + tol, ref.y, ref.y + sh, ref.z - rd - sd - tol, ref.z + rd + sd + tol);
      break;
    case 'beside':
      position = { x: ref.x + rw + sw / 2 + tol, y: ref.y, z: ref.z };
      region = box(ref.x - rw - sw - tol, ref.x + rw + sw + tol, ref.y, ref.y + sh, ref.z - rd, ref.z + rd);
      break;
    case 'in-front-of': // toward the user (+z)
      position = { x: ref.x, y: ref.y, z: ref.z + rd + sd / 2 + tol };
      region = box(ref.x - rw, ref.x + rw, ref.y, ref.y + sh, ref.z - rd, ref.z + rd + sd + tol);
      break;
    case 'behind': // away from the user (-z)
      position = { x: ref.x, y: ref.y, z: ref.z - rd - sd / 2 - tol };
      region = box(ref.x - rw, ref.x + rw, ref.y, ref.y + sh, ref.z - rd - sd - tol, ref.z + rd);
      break;
    case 'above':
      position = { x: ref.x, y: refTop + tol, z: ref.z };
      region = box(ref.x - rw, ref.x + rw, refTop + tol, refTop + tol + sh, ref.z - rd, ref.z + rd);
      break;
    case 'on':
      position = { x: ref.x, y: refTop, z: ref.z };
      region = box(ref.x - rw, ref.x + rw, refTop, refTop + sh + tol, ref.z - rd, ref.z + rd);
      break;
    case 'inside':
      position = { x: ref.x, y: ref.y, z: ref.z };
      region = box(ref.x - rw, ref.x + rw, ref.y, refTop, ref.z - rd, ref.z + rd);
      break;
    case 'under':
      position = { x: ref.x, y: surface, z: ref.z };
      region = box(ref.x - rw, ref.x + rw, surface, surface + sh + tol, ref.z - rd, ref.z + rd);
      break;
    case 'below': {
      // Rule shared with the validator (Requirement 3.4): the reference must be elevated by at least
      // the subject height, nothing more. The subject keeps a `tol` gap under the reference when
      // there is room; with less room (elevation in [h, h + tol)) it sits flush on the surface.
      const gapped = ref.y - sh - tol;
      if (gapped >= surface) {
        position = { x: ref.x, y: gapped, z: ref.z };
        region = box(ref.x - rw, ref.x + rw, gapped, ref.y - tol, ref.z - rd, ref.z + rd);
      } else if (ref.y - sh >= surface - BELOW_EPSILON_METERS) {
        position = { x: ref.x, y: surface, z: ref.z };
        region = box(ref.x - rw, ref.x + rw, surface, surface + sh, ref.z - rd, ref.z + rd);
      } else {
        return { rejected: true };
      }
      break;
    }
    case 'give-to': // within the character's reach, on the user's side
      position = { x: ref.x, y: ref.y, z: ref.z + rd + sd / 2 + tol };
      region = box(ref.x - rw - sw, ref.x + rw + sw, ref.y, ref.y + Math.max(sh, referenceFootprint.heightMeters), ref.z - rd, ref.z + rd + sd + 2 * tol);
      break;
  }

  if (position.y < surface || !withinReachBox(position, subjectFootprint, stageConfig)) return { rejected: true };
  return { rejected: false, position, targetRegion: region };
}
