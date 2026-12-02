// Placement of the Talk to Me UI in the Discovery_View (pure arithmetic, stage-local metres).
//
// The Talk pill stands beside the reference character on the side opposite Back to Story (Back is
// lower left, so Talk is on the right), at chest height and at the character's depth, clear of the
// foreground object (x = 0, in front), the cards (high and behind) and the right arrow (at card
// height). The Cancel pill sits under it and the "Talking on" badge above it. The question panel
// stands on the left, above Back to Story. The speech bubble sits above the character, tail down.
import { ARROW_HEIGHT, ARROW_WIDTH, BACK_HEIGHT, type Layout, type LayoutZone, type Point3 } from '../discovery/layout';

export const TALK_WIDTH = 0.26;
export const TALK_HEIGHT = 0.075;
export const CANCEL_WIDTH = 0.2;
export const CANCEL_HEIGHT = 0.06;
export const BADGE_WIDTH = 0.14;
export const BADGE_HEIGHT = 0.036;
export const QUESTION_WIDTH = 0.36;
export const QUESTION_HEIGHT = 0.13;
export const BUBBLE_WIDTH = 0.44;
export const BUBBLE_HEIGHT = 0.24;

const GAP = 0.06;
const MIN_TALK_ABOVE_SURFACE = 0.115;

export interface TalkLayoutInput {
  layout: Layout;
  zone: LayoutZone;
  surface: number;
  /** Reference model size at display scale. */
  centre: { width: number; depth: number; height: number };
  /** Widest foreground object. */
  foregroundWidth: number;
  /** True when the carousel arrows exist (more than one fact). */
  hasArrows: boolean;
}

export interface TalkLayout {
  talk: Point3;
  cancel: Point3;
  badge: Point3;
  question: Point3;
  /** Bottom centre of the bubble (the tail tip); the plane extends upward from here. */
  bubbleBottom: Point3;
}

const clamp = (v: number, lo: number, hi: number): number => (lo > hi ? (lo + hi) / 2 : Math.min(hi, Math.max(lo, v)));

export function computeTalkLayout(input: TalkLayoutInput): TalkLayout {
  const { layout, zone, surface, centre } = input;
  const half = Math.max(centre.width, input.foregroundWidth) / 2;
  const z = clamp(layout.centre.z, zone.minZ, zone.maxZ - 0.05);

  const x = clamp(half + GAP + TALK_WIDTH / 2, 0, zone.maxX - TALK_WIDTH / 2);
  let y = surface + Math.max(MIN_TALK_ABOVE_SURFACE, centre.height * 0.5);
  if (input.hasArrows) {
    const arrow = layout.next;
    const overlapsX = x - TALK_WIDTH / 2 < arrow.x + ARROW_WIDTH / 2 && x + TALK_WIDTH / 2 > arrow.x - ARROW_WIDTH / 2;
    if (overlapsX) {
      // Keep the pill and the badge above it below the arrow.
      const ceiling = arrow.y - ARROW_HEIGHT / 2 - 0.02 - (BADGE_HEIGHT + 0.012) - TALK_HEIGHT / 2;
      y = Math.min(y, ceiling);
    }
  }
  y = Math.max(y, surface + MIN_TALK_ABOVE_SURFACE);

  // The question panel clears the top of Back to Story (which stands on the Fun Facts toggle).
  const backTop = layout.back.y - surface + BACK_HEIGHT / 2;
  const qx = clamp(-(centre.width / 2 + 0.05 + QUESTION_WIDTH / 2), zone.minX + QUESTION_WIDTH / 2, 0);
  const forward = clamp(layout.centre.z + centre.depth / 2 + 0.03, zone.minZ, zone.maxZ - 0.05);
  return {
    talk: { x, y, z },
    cancel: { x, y: y - TALK_HEIGHT / 2 - 0.012 - CANCEL_HEIGHT / 2, z },
    badge: { x, y: y + TALK_HEIGHT / 2 + 0.012 + BADGE_HEIGHT / 2, z },
    question: { x: qx, y: surface + backTop + 0.02 + QUESTION_HEIGHT / 2, z: forward },
    bubbleBottom: { x: 0, y: surface + centre.height + 0.03, z: clamp(forward + 0.02, zone.minZ, zone.maxZ - 0.05) },
  };
}
