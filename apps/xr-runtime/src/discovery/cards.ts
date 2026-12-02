// Canvas drawing for the Discovery_View: the fact cards (pastel plates sized to their text, dark
// charcoal text, a soft shadow and an offset backing plate for depth) and the title plate (same
// cream plate as the sentence panel).
import { wrapText } from '@wonderpages/xr-behaviors';
import type { CanvasFactory } from '../ui/canvasLabel';
import { drawGlyph } from '../ui/glyphs';
import { CARD_INK } from './carousel';

const FONT_FAMILY = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
/** Canvas pixels per metre for cards and the title. */
export const CARD_PPM = 1800;
const FONT_PX = 60;
const LINE_HEIGHT = 78;
const PAD_X = 46;
const PAD_Y = 36;
const MAX_TEXT_PX = 640;
const MIN_WIDTH_PX = 420;
/** Transparent margin around the plate so the glow and the backing plate are not cut off. */
const MARGIN = 30;
/** How far the backing plate peeks out below the card (px). */
const BACKING_DROP = 11;
const CORNER = 56;
const GOLD = '#f2b84a';

export type TextMeasure = (text: string) => number;

/** A measuring function for the card font; a rough width estimate where no canvas exists (node). */
export function createMeasure(createCanvas: CanvasFactory, fontPx = FONT_PX): TextMeasure {
  const ctx = createCanvas(8, 8)?.getContext('2d') ?? null;
  if (!ctx) return (s) => s.length * fontPx * 0.56;
  ctx.font = `700 ${fontPx}px ${FONT_FAMILY}`;
  return (s) => ctx.measureText(s).width;
}

export interface CardLayout {
  lines: string[];
  widthPx: number;
  heightPx: number;
  widthMeters: number;
  heightMeters: number;
}

/** Wraps `text` and sizes the card to it. */
export function layoutCard(text: string, measure: TextMeasure): CardLayout {
  const spans = wrapText(text, MAX_TEXT_PX, measure);
  const lines = spans.map((s) => text.slice(s.start, s.end));
  if (lines.length === 0) lines.push('');
  const widest = Math.max(...lines.map((l) => measure(l)));
  const widthPx = Math.round(Math.max(MIN_WIDTH_PX, widest + 2 * PAD_X) + 2 * MARGIN);
  const heightPx = Math.round(lines.length * LINE_HEIGHT + 2 * PAD_Y + 2 * MARGIN + BACKING_DROP);
  return { lines, widthPx, heightPx, widthMeters: widthPx / CARD_PPM, heightMeters: heightPx / CARD_PPM };
}

export interface CardLook {
  /** The pair in front: a soft white glow. */
  active: boolean;
  /** The child is touching or holding its object: a warm gold glow. */
  highlighted: boolean;
}

export function drawCard(ctx: CanvasRenderingContext2D, layout: CardLayout, fill: string, state: CardLook): void {
  const { widthPx: w, heightPx: h } = layout;
  const x = MARGIN;
  const y = MARGIN;
  const pw = w - 2 * MARGIN;
  const ph = h - 2 * MARGIN - BACKING_DROP;
  ctx.save();

  // Backing plate: a darker copy of the card peeking out below it.
  ctx.fillStyle = 'rgba(70, 60, 100, 0.22)';
  ctx.beginPath();
  ctx.roundRect(x + 4, y + BACKING_DROP, pw - 8, ph, CORNER);
  ctx.fill();

  // The card, with a soft shadow, or a glow while active or touched.
  if (state.highlighted) {
    ctx.shadowColor = 'rgba(242, 184, 74, 0.95)';
    ctx.shadowBlur = MARGIN - 4;
  } else if (state.active) {
    ctx.shadowColor = 'rgba(255, 255, 255, 0.95)';
    ctx.shadowBlur = MARGIN - 6;
  } else {
    ctx.shadowColor = 'rgba(60, 60, 90, 0.28)';
    ctx.shadowBlur = 12;
    ctx.shadowOffsetY = 3;
  }
  ctx.fillStyle = fill;
  ctx.beginPath();
  ctx.roundRect(x, y, pw, ph, CORNER);
  ctx.fill();
  ctx.shadowColor = 'transparent';
  ctx.shadowBlur = 0;
  ctx.shadowOffsetY = 0;

  // Gentle sheen on the top half and a thin edge.
  ctx.save();
  ctx.clip();
  const sheen = ctx.createLinearGradient(0, y, 0, y + ph);
  sheen.addColorStop(0, 'rgba(255, 255, 255, 0.55)');
  sheen.addColorStop(0.5, 'rgba(255, 255, 255, 0)');
  ctx.fillStyle = sheen;
  ctx.fillRect(x, y, pw, ph);
  ctx.restore();
  ctx.lineWidth = state.highlighted ? 9 : 4;
  ctx.strokeStyle = state.highlighted ? GOLD : 'rgba(80, 70, 110, 0.18)';
  ctx.beginPath();
  ctx.roundRect(x, y, pw, ph, CORNER);
  ctx.stroke();

  ctx.font = `700 ${FONT_PX}px ${FONT_FAMILY}`;
  ctx.fillStyle = CARD_INK;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'center';
  const textHeight = layout.lines.length * LINE_HEIGHT;
  const top = y + (ph - textHeight) / 2;
  layout.lines.forEach((line, i) => {
    ctx.fillText(line, w / 2, top + i * LINE_HEIGHT + LINE_HEIGHT / 2 + FONT_PX * 0.04);
  });
  ctx.restore();
}

export const TITLE_WIDTH_PX = 1250;
export const TITLE_HEIGHT_PX = 270;
export const TITLE_WIDTH = TITLE_WIDTH_PX / CARD_PPM;
export const TITLE_HEIGHT = TITLE_HEIGHT_PX / CARD_PPM;

/** The word as a large title on a rounded plate, a gold star on each side. */
export function drawTitle(ctx: CanvasRenderingContext2D, w: number, h: number, word: string): void {
  ctx.save();
  ctx.shadowColor = 'rgba(60, 70, 100, 0.25)';
  ctx.shadowBlur = 12;
  ctx.shadowOffsetY = 4;
  ctx.fillStyle = 'rgba(255, 251, 243, 0.97)';
  ctx.strokeStyle = 'rgba(222, 208, 182, 0.95)';
  ctx.lineWidth = 8;
  ctx.beginPath();
  ctx.roundRect(16, 16, w - 32, h - 32, 84);
  ctx.fill();
  ctx.shadowColor = 'transparent';
  ctx.stroke();

  const text = word.trim();
  const maxText = w - 2 * 230;
  let px = 150;
  ctx.font = `800 ${px}px ${FONT_FAMILY}`;
  while (px > 60 && ctx.measureText(text).width > maxText) {
    px -= 6;
    ctx.font = `800 ${px}px ${FONT_FAMILY}`;
  }
  const tw = ctx.measureText(text).width;
  ctx.fillStyle = '#2f3a56';
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'center';
  ctx.fillText(text, w / 2, h / 2 + px * 0.04);
  const starX = tw / 2 + 80;
  drawGlyph(ctx, 'star', w / 2 - starX, h / 2, 74, GOLD);
  drawGlyph(ctx, 'star', w / 2 + starX, h / 2, 74, GOLD);
  ctx.restore();
}
