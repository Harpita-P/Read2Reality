// Discovery_View layout: pure arithmetic in stage-local metres, three depth layers from the back:
//   1. the three fact cards on a shallow arc (the active card centred, high and behind the model),
//   2. the reference (centre) model, stationary at x = 0,
//   3. the active fact's 3D object in front of it, near the child at grab height.
// The title sits above the cards, the arrows beside the arc ends and Back to Story low at one side,
// all outside the lane between the child and the models. Everything is derived from the comfort
// zone, the measured sizes and the card sizes; nothing is a fixed number for one book.
import { DEFAULT_CAROUSEL, type CarouselConfig } from './carousel';

export interface LayoutZone {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  maxHeight: number;
}

export interface Size3 {
  width: number;
  depth: number;
  height: number;
}

export interface PairInput {
  /** Footprint and height of the object at full (foreground) scale. */
  width: number;
  depth: number;
  height: number;
  cardWidth: number;
  cardHeight: number;
}

export interface LayoutInput {
  zone: LayoutZone;
  /** Stage-local y of the table surface. */
  surface: number;
  centre: Size3;
  pairs: readonly PairInput[];
  titleHeight: number;
}

export interface Point3 {
  x: number;
  y: number;
  z: number;
}

export interface Layout {
  carousel: CarouselConfig;
  /** Stage-local z of the active (apex) card. */
  cardZ: number;
  /** Height (above the surface) of the bottom of a full-size card. */
  cardBase: number;
  /** Foreground slot of the active fact object (x = 0, y = surface). */
  foreground: { x: number; z: number };
  centre: { x: number; z: number; scale: number };
  title: Point3;
  back: Point3;
  /** Fun Facts toggle: directly below Back to Story. */
  toggle: Point3;
  previous: Point3;
  next: Point3;
  /** Pointer range (m) around Back to Story and an arrow, for the swipe exclusion. */
  backRange: number;
  arrowRange: number;
  toggleRange: number;
  /** Box (stage-local) in which a swipe is recognised. */
  swipeZone: { minX: number; maxX: number; minY: number; maxY: number; minZ: number; maxZ: number };
}

/** Vertical gap between the reference model's top and the bottom of the cards. */
export const CARD_CLEARANCE = 0.05;
/** Display height limit of the reference model. */
export const CENTRE_MAX_HEIGHT = 0.24;
/** Display height limits of a carousel object. */
export const OBJECT_MIN_HEIGHT = 0.1;
export const OBJECT_MAX_HEIGHT = 0.26;
/** Preferred depth gaps (card to reference, reference to foreground); shrunk to fit, never below the floor. */
export const DEPTH_MARGIN = 0.1;
export const DEPTH_MARGIN_MIN = 0.04;
/** Gap between neighbouring cards and between an arrow and a card. */
export const CARD_MARGIN = 0.05;
export const BACK_WIDTH = 0.3;
export const BACK_HEIGHT = 0.075;
export const TOGGLE_WIDTH = 0.12;
export const TOGGLE_HEIGHT = 0.065;
const TOGGLE_GAP = 0.012;
export const ARROW_WIDTH = 0.11;
export const ARROW_HEIGHT = 0.07;

const clamp = (v: number, lo: number, hi: number): number => (lo > hi ? (lo + hi) / 2 : Math.min(hi, Math.max(lo, v)));

export function computeDiscoveryLayout(input: LayoutInput): Layout {
  const { zone, surface, centre, pairs } = input;
  const maxCardW = Math.max(0.2, ...pairs.map((p) => p.cardWidth));
  const maxCardH = Math.max(0.1, ...pairs.map((p) => p.cardHeight));
  const fgW = Math.max(0.1, ...pairs.map((p) => p.width));
  const fgD = Math.max(0.1, ...pairs.map((p) => p.depth));

  // Reference model: scaled to its height limit, stationary at x = 0.
  const centreScale = centre.height > CENTRE_MAX_HEIGHT ? CENTRE_MAX_HEIGHT / centre.height : 1;
  const refW = centre.width * centreScale;
  const refD = centre.depth * centreScale;
  const refH = centre.height * centreScale;

  // Card arc: the radius makes the active and a side card clear each other horizontally by CARD_MARGIN.
  const { arcAngle, sideScale } = DEFAULT_CAROUSEL;
  const sideW = maxCardW * sideScale;
  const needX = maxCardW / 2 + (sideW * Math.cos(arcAngle)) / 2 + CARD_MARGIN;
  const arcRadius = needX / Math.sin(arcAngle);
  const carousel: CarouselConfig = { ...DEFAULT_CAROUSEL, arcRadius };
  const sideX = arcRadius * Math.sin(arcAngle);
  const sag = arcRadius * (1 - Math.cos(arcAngle));

  // Depth layers, back to front, with margins shrunk to fit the reach box.
  const cardZ = zone.minZ + 0.02;
  const frontLimit = zone.maxZ - 0.02;
  const margin = clamp((frontLimit - cardZ - refD - fgD) / 2, DEPTH_MARGIN_MIN, DEPTH_MARGIN);
  const centreZ = cardZ + margin + refD / 2;
  const fgZ = Math.min(centreZ + refD / 2 + margin + fgD / 2, Math.max(centreZ, frontLimit - fgD / 2));

  // Cards stand above the reference model's top; the title above the cards.
  const cardBase = refH + CARD_CLEARANCE;
  const cardCentreY = surface + cardBase + maxCardH / 2;
  const titleY = surface + cardBase + maxCardH + 0.04 + input.titleHeight / 2;

  // Arrows just outside the side cards (clear of every model), a little forward so a hand reaches them.
  const sideCardZ = cardZ + sag;
  const arrowZ = clamp(sideCardZ + 0.35 * (fgZ - sideCardZ), zone.minZ, zone.maxZ - 0.05);
  const modelHalf = Math.max(refW, fgW) / 2;
  const arrowX = clamp(
    Math.max(sideX + (sideW * Math.cos(arcAngle)) / 2 + CARD_MARGIN + ARROW_WIDTH / 2, modelHalf + ARROW_WIDTH / 2 + 0.08),
    0,
    zone.maxX - ARROW_WIDTH / 2,
  );

  // Back to Story: lower left, beside the arc end, below the left arrow and out of the models' lane.
  const backX = clamp(-Math.max(arrowX, modelHalf + BACK_WIDTH / 2 + 0.08), zone.minX + BACK_WIDTH / 2, 0);
  // The Fun Facts toggle takes the lowest slot (just above the table); Back to Story sits directly above it.
  const toggleY = surface + TOGGLE_HEIGHT / 2 + 0.03;
  const backY = surface + 0.03 + TOGGLE_HEIGHT + TOGGLE_GAP + BACK_HEIGHT / 2;
  const backZ = clamp(fgZ + fgD / 2 + 0.02, zone.minZ, zone.maxZ - 0.05);

  return {
    carousel,
    cardZ,
    cardBase,
    foreground: { x: 0, z: fgZ },
    centre: { x: 0, z: centreZ, scale: centreScale },
    title: { x: 0, y: titleY, z: cardZ },
    back: { x: backX, y: backY, z: backZ },
    toggle: { x: backX, y: toggleY, z: backZ },
    previous: { x: -arrowX, y: cardCentreY, z: arrowZ },
    next: { x: arrowX, y: cardCentreY, z: arrowZ },
    backRange: BACK_WIDTH / 2 + 0.06,
    arrowRange: 0.11,
    toggleRange: TOGGLE_WIDTH / 2 + 0.06,
    swipeZone: {
      minX: -Math.min(zone.maxX, arrowX + 0.1),
      maxX: Math.min(zone.maxX, arrowX + 0.1),
      minY: surface + 0.1,
      maxY: surface + 0.8,
      minZ: centreZ - 0.05,
      maxZ: zone.maxZ + 0.15,
    },
  };
}
