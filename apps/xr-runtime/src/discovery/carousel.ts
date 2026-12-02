// Pure carousel arithmetic for the Word Discovery view: which pair sits in which slot, how a slot
// maps to a pose along a shallow arc, and the easing of a rotation. No Three.js, no IWSDK.
//
// A carousel has up to three pairs (a fact card plus its 3D object). Each pair has a signed slot
// OFFSET from the active one: 0 is the active pair in front, -1 the left slot and +1 the right slot.
// While rotating, offsets are fractional; a pair that wraps around leaves through the outer side
// (|offset| up to 2, fading out) and re-enters from the other side.

export type CarouselDirection = 'next' | 'previous';

/**
 * Hand swipe direction -> rotation. Swiping LEFT drags the carousel left, like a phone carousel, so
 * the item on the right comes forward ('next'); swiping right brings the left item forward.
 */
export const SWIPE_DIRECTION_MAP = { left: 'next', right: 'previous' } as const satisfies Record<
  'left' | 'right',
  CarouselDirection
>;

/** Cards are assigned a pastel by fact index (wraps). */
export const CARD_PALETTE = [
  '#FFE3C7', // light orange
  '#EBD9F7', // soft lavender
  '#CDEFEA', // light teal
  '#FFF1B8', // butter yellow
  '#D8EBC4', // soft green
  '#FAD4E1', // blush pink
] as const;

export const CARD_INK = '#2b2f38';

export const ROTATION_MS = 450;

export interface CarouselConfig {
  /** Radius (m) of the horizontal card arc; its centre lies toward the child. */
  arcRadius: number;
  /** Angle (rad) between neighbouring cards on the arc; also the inward yaw of a side card. */
  arcAngle: number;
  sideScale: number;
  sideOpacity: number;
}

export const DEFAULT_CAROUSEL: CarouselConfig = {
  arcRadius: 0.8,
  arcAngle: 0.5,
  sideScale: 0.8,
  sideOpacity: 0.6,
};

export interface SlotPose {
  /** x, and z relative to the active (apex) card (>= 0: nearer the child). */
  x: number;
  z: number;
  yaw: number;
  scale: number;
  opacity: number;
}

export const wrapIndex = (i: number, count: number): number => (count <= 0 ? 0 : ((i % count) + count) % count);

/** Slot offset of pair `pair` when `active` is in front: always -1, 0 or 1 for up to three pairs. */
export function slotOffset(pair: number, active: number, count: number): number {
  if (count <= 1) return 0;
  const d = wrapIndex(pair - active, count); // 0 = active, 1 = next, ... count-1 = previous
  if (d === 0) return 0;
  return d === 1 ? 1 : -1;
}

/** The active index after one rotation step. */
export function stepActive(active: number, direction: CarouselDirection, count: number): number {
  return wrapIndex(active + (direction === 'next' ? 1 : -1), count);
}

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

/** Ease-in-out (cubic). */
export const easeInOutCubic = (t: number): number => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

/** The pose for a (possibly fractional) slot offset: a point on the circular arc, inward yaw, smaller and dimmer. */
export function poseAt(offset: number, cfg: CarouselConfig = DEFAULT_CAROUSEL): SlotPose {
  const a = Math.abs(offset);
  const near = Math.min(a, 1);
  const phi = offset * cfg.arcAngle;
  return {
    x: cfg.arcRadius * Math.sin(phi),
    z: cfg.arcRadius * (1 - Math.cos(phi)),
    yaw: -clamp(offset, -1.5, 1.5) * cfg.arcAngle,
    scale: lerp(1, cfg.sideScale, near),
    opacity: a <= 1 ? lerp(1, cfg.sideOpacity, near) : cfg.sideOpacity * clamp(2 - a, 0, 1),
  };
}

/**
 * The fractional offset at eased progress `e` (0..1) of a step from `from` to `to`. A step longer than
 * one slot is a wrap: the pair leaves outward, then re-enters from the other side.
 */
export function offsetAt(from: number, to: number, e: number): number {
  if (Math.abs(to - from) <= 1) return lerp(from, to, e);
  const out = Math.sign(from); // side it leaves through
  if (e < 0.5) return from + out * (e * 2); // |offset| 1 -> 2
  return -2 * out + (to + 2 * out) * ((e - 0.5) * 2); // from the far side into `to`
}

/** The rotation a swipe of the given direction triggers (see SWIPE_DIRECTION_MAP). */
export function directionForSwipe(swipe: 'left' | 'right'): CarouselDirection {
  return SWIPE_DIRECTION_MAP[swipe];
}
