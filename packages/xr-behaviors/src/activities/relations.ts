import type { SpatialRelation, Vector3Like } from '@wonderpages/shared';

/** The planned relation vocabulary, plus `grouped-with` (judged like `near`, one subject per reference). */
export type ActivityRelation = SpatialRelation | 'grouped-with';

/** Axis-aligned world-space bounds (y up; the viewer looks toward -z, so "in front" is +z). */
export interface Box {
  min: Vector3Like;
  max: Vector3Like;
}

export interface Placed {
  id: string;
  box: Box;
}

const size = (b: Box) => ({ x: b.max.x - b.min.x, y: b.max.y - b.min.y, z: b.max.z - b.min.z });
const center = (b: Box): Vector3Like => ({
  x: (b.min.x + b.max.x) / 2,
  y: (b.min.y + b.max.y) / 2,
  z: (b.min.z + b.max.z) / 2,
});
const maxDim = (b: Box) => {
  const s = size(b);
  return Math.max(s.x, s.y, s.z);
};

/** Fraction of the smaller object's largest dimension that still counts as "touching". */
export const PROXIMITY_FRACTION = 0.4;
/** Smallest forgiving gap (metres), so tiny objects stay easy to associate. */
export const MIN_PROXIMITY = 0.05;
/** Directional relations are accepted over a wider gap than plain contact. */
export const DIRECTIONAL_REACH = 1.5;
/** A directional centre offset must exceed this fraction of the summed half-extents. */
const DIRECTION_FRACTION = 0.2;

/** Forgiving contact tolerance: 40% of the smaller object's largest dimension, at least 5 cm. */
export function toleranceFor(subject: Box, reference: Box): number {
  return Math.max(MIN_PROXIMITY, PROXIMITY_FRACTION * Math.min(maxDim(subject), maxDim(reference)));
}

/** Per-axis gap between boxes; 0 when they overlap on that axis. */
function gaps(a: Box, b: Box) {
  const g = (amin: number, amax: number, bmin: number, bmax: number) => Math.max(0, bmin - amax, amin - bmax);
  return {
    x: g(a.min.x, a.max.x, b.min.x, b.max.x),
    y: g(a.min.y, a.max.y, b.min.y, b.max.y),
    z: g(a.min.z, a.max.z, b.min.z, b.max.z),
  };
}

/** Distance between the boxes' surfaces; 0 when they touch or overlap. */
export function boxGap(a: Box, b: Box): number {
  const g = gaps(a, b);
  return Math.hypot(g.x, g.y, g.z);
}

/** True when the boxes touch, overlap, or are within the forgiving tolerance of each other. */
export function isAssociated(subject: Box, reference: Box, reach = 1): boolean {
  return boxGap(subject, reference) <= reach * toleranceFor(subject, reference);
}

/**
 * Contact / proximity based, for every relation. Directional relations additionally need the
 * subject to be broadly on the right side of the reference (centre offset of the right sign and
 * more than a small fraction of the sizes), so touching from the wrong side does nothing. There is
 * no alignment requirement: "above" means higher and close, not exactly over.
 */
export function checkRelation(relation: ActivityRelation, subject: Box, reference: Box): boolean {
  const sc = center(subject);
  const rc = center(reference);
  const d = { x: sc.x - rc.x, y: sc.y - rc.y, z: sc.z - rc.z };
  const s = size(subject);
  const r = size(reference);
  const sum = { x: (s.x + r.x) / 2, y: (s.y + r.y) / 2, z: (s.z + r.z) / 2 };
  const near = isAssociated(subject, reference);
  const directional = isAssociated(subject, reference, DIRECTIONAL_REACH);

  switch (relation) {
    case 'on':
      return near && d.y > DIRECTION_FRACTION * 0.5 * sum.y;
    case 'inside': {
      const tol = toleranceFor(subject, reference);
      const within = (c: number, min: number, max: number) => c >= min - tol && c <= max + tol;
      return near && within(sc.x, reference.min.x, reference.max.x) &&
        within(sc.z, reference.min.z, reference.max.z) && sc.y <= reference.max.y + tol;
    }
    case 'near':
    case 'give-to':
    case 'grouped-with':
      return near;
    case 'beside':
      return directional && Math.hypot(d.x, d.z) > 0.3 * Math.hypot(sum.x, sum.z) && Math.abs(d.y) <= sum.y;
    case 'above':
      return directional && d.y > DIRECTION_FRACTION * sum.y;
    case 'below':
    case 'under':
      return directional && d.y < -DIRECTION_FRACTION * sum.y;
    case 'in-front-of':
      return directional && d.z > DIRECTION_FRACTION * sum.z;
    case 'behind':
      return directional && d.z < -DIRECTION_FRACTION * sum.z;
  }
}

/** Gap below which a failed release counts as "tried this reference" (for a gentle hint). */
export function isTrying(subject: Box, reference: Box): boolean {
  return isAssociated(subject, reference, 3);
}

/**
 * Where the subject's center should snap for a correct placement.
 * `on`: top-center of the reference. `inside`: interior (center of the reference, subject resting on its floor).
 * `slotIndex` offsets side-by-side targets so several subjects do not overlap.
 */
export function snapTarget(
  relation: ActivityRelation,
  reference: Box,
  subject: Box,
  slotIndex = 0,
): Vector3Like {
  const rc = center(reference);
  const s = size(subject);
  const gap = 0.1 * Math.max(s.x, s.z);
  const floorY = reference.min.y + s.y / 2;

  switch (relation) {
    case 'on':
      return { x: rc.x, y: reference.max.y + s.y / 2, z: rc.z };
    case 'inside':
      return { x: rc.x, y: floorY, z: rc.z };
    case 'above':
      return { x: rc.x, y: reference.max.y + s.y / 2 + gap, z: rc.z };
    case 'under':
    case 'below':
      return { x: rc.x, y: reference.min.y - s.y / 2 - gap, z: rc.z };
    case 'in-front-of':
      return { x: rc.x + slotIndex * (s.x + gap), y: floorY, z: reference.max.z + s.z / 2 + gap };
    case 'behind':
      return { x: rc.x + slotIndex * (s.x + gap), y: floorY, z: reference.min.z - s.z / 2 - gap };
    case 'beside':
    case 'near':
    case 'give-to':
    case 'grouped-with':
    default:
      return {
        x: reference.max.x + gap + s.x / 2 + slotIndex * (s.x + gap),
        y: floorY,
        z: rc.z,
      };
  }
}

export interface Assignment {
  subjectId: string;
  referenceId: string;
}

export interface GroupingResult {
  assignments: Assignment[];
  unassignedSubjectIds: string[];
  /** True when every subject holds a reference. */
  complete: boolean;
}

/**
 * Pairs subjects with references that satisfy `relation`, nearest pairs first. By default each
 * reference receives at most one subject (3 hens go onto 3 distinct nests). Pass `exclusive: false`
 * for a single shared reference such as "put the toys in the box".
 */
export function assignToReferences(
  subjects: readonly Placed[],
  references: readonly Placed[],
  relation: ActivityRelation,
  options: { exclusive?: boolean } = {},
): GroupingResult {
  const exclusive = options.exclusive ?? true;
  const pairs: { s: Placed; r: Placed; d: number }[] = [];
  for (const s of subjects) {
    for (const r of references) {
      if (!checkRelation(relation, s.box, r.box)) continue;
      const a = center(s.box);
      const b = center(r.box);
      pairs.push({ s, r, d: Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) });
    }
  }
  pairs.sort((p, q) => p.d - q.d);

  const usedSubjects = new Set<string>();
  const usedReferences = new Set<string>();
  const assignments: Assignment[] = [];
  for (const { s, r } of pairs) {
    if (usedSubjects.has(s.id)) continue;
    if (exclusive && usedReferences.has(r.id)) continue;
    usedSubjects.add(s.id);
    usedReferences.add(r.id);
    assignments.push({ subjectId: s.id, referenceId: r.id });
  }
  const unassignedSubjectIds = subjects.filter((s) => !usedSubjects.has(s.id)).map((s) => s.id);
  return { assignments, unassignedSubjectIds, complete: unassignedSubjectIds.length === 0 };
}
