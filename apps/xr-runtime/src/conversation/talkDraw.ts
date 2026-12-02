// Canvas drawing for the Talk to Me UI: the question panel, the speech bubble and the small
// "Talking on" badge. Same cream plate and ink as the sentence panel and the Discovery title.
import { wrapText } from '@wonderpages/xr-behaviors';

const FONT_FAMILY = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
const PLATE_FILL = 'rgba(255, 251, 243, 0.97)';
const PLATE_EDGE = 'rgba(222, 208, 182, 0.95)';
const INK = '#2f3a56';
const MUTED = '#7b8394';
const ACCENT = '#8a63d2';
const HIGHLIGHT = '#d9cdf5';

/** Canvas pixels per metre for the panels (matches the Discovery cards). */
export const TALK_PPM = 1800;

const plate = (ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, radius: number): void => {
  ctx.save();
  ctx.shadowColor = 'rgba(60, 70, 100, 0.25)';
  ctx.shadowBlur = 12;
  ctx.shadowOffsetY = 4;
  ctx.fillStyle = PLATE_FILL;
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, radius);
  ctx.fill();
  ctx.restore();
  ctx.strokeStyle = PLATE_EDGE;
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, radius);
  ctx.stroke();
};

/** Wraps to at most `maxLines`, ending the last line with an ellipsis when text was cut. */
function lines(ctx: CanvasRenderingContext2D, text: string, maxWidth: number, maxLines: number): Array<{ start: number; end: number; ellipsis: boolean }> {
  const spans = wrapText(text, maxWidth, (s) => ctx.measureText(s).width);
  const out = spans.slice(0, maxLines).map((s) => ({ start: s.start, end: s.end, ellipsis: false }));
  if (spans.length > maxLines && out.length > 0) out[out.length - 1]!.ellipsis = true;
  return out;
}

export interface QuestionPanelLook {
  /** Small coloured heading ("I'm listening", "Thinking..."). Empty for none. */
  header: string;
  body: string;
  /** Body is a hint, drawn muted. */
  muted?: boolean;
}

const PANEL_PAD = 40;

export function drawQuestionPanel(ctx: CanvasRenderingContext2D, w: number, h: number, look: QuestionPanelLook): void {
  plate(ctx, 14, 14, w - 28, h - 28, 56);
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  const headerH = look.header ? 46 : 0;
  ctx.font = `700 40px ${FONT_FAMILY}`;
  const body = lines(ctx, look.body, w - 2 * PANEL_PAD - 14, look.header ? 2 : 3);
  const lineH = 52;
  const total = headerH + body.length * lineH;
  let y = (h - total) / 2;
  if (look.header) {
    ctx.font = `800 34px ${FONT_FAMILY}`;
    ctx.fillStyle = ACCENT;
    ctx.fillText(look.header, PANEL_PAD + 7, y + headerH / 2);
    y += headerH;
  }
  ctx.font = `700 40px ${FONT_FAMILY}`;
  ctx.fillStyle = look.muted ? MUTED : INK;
  for (const l of body) {
    const text = look.body.slice(l.start, l.end) + (l.ellipsis ? '…' : '');
    ctx.fillText(text, PANEL_PAD + 7, y + lineH / 2 + 2);
    y += lineH;
  }
}

export const BUBBLE_PX = { width: 800, height: 440 };
const BUBBLE_FONT = 42;
const BUBBLE_LINE = 58;
const BUBBLE_PAD = 44;
const TAIL = 36;
const BUBBLE_MAX_LINES = 5;

/** Speech bubble anchored at the bottom centre of the canvas (the tail tip), with an optional lit word. */
export function drawBubble(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  text: string,
  highlight: { start: number; end: number } | undefined,
): void {
  ctx.font = `700 ${BUBBLE_FONT}px ${FONT_FAMILY}`;
  const ls = lines(ctx, text, w - 2 * BUBBLE_PAD - 20, BUBBLE_MAX_LINES);
  const plateH = ls.length * BUBBLE_LINE + 2 * 34;
  const top = h - TAIL - plateH - 10;
  plate(ctx, 14, top, w - 28, plateH, 60);
  // Tail, pointing down at the character.
  ctx.save();
  ctx.fillStyle = PLATE_FILL;
  ctx.beginPath();
  ctx.moveTo(w / 2 - 34, top + plateH - 3);
  ctx.lineTo(w / 2, h - 8);
  ctx.lineTo(w / 2 + 34, top + plateH - 3);
  ctx.closePath();
  ctx.fill();
  ctx.restore();

  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.font = `700 ${BUBBLE_FONT}px ${FONT_FAMILY}`;
  const left = BUBBLE_PAD + 10;
  ls.forEach((l, i) => {
    const cy = top + 34 + i * BUBBLE_LINE + BUBBLE_LINE / 2;
    const shown = text.slice(l.start, l.end);
    if (highlight) {
      const hs = Math.max(highlight.start, l.start);
      const he = Math.min(highlight.end, l.end);
      if (he > hs) {
        const x0 = left + ctx.measureText(text.slice(l.start, hs)).width;
        const wd = ctx.measureText(text.slice(hs, he)).width;
        ctx.fillStyle = HIGHLIGHT;
        ctx.beginPath();
        ctx.roundRect(x0 - 6, cy - BUBBLE_LINE / 2 + 6, wd + 12, BUBBLE_LINE - 12, 14);
        ctx.fill();
      }
    }
    ctx.fillStyle = INK;
    ctx.fillText(shown + (l.ellipsis ? '…' : ''), left, cy + 2);
  });
}

/** Small green "Talking on" tag: the parent has enabled conversations for this page. */
export function drawBadge(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  ctx.fillStyle = 'rgba(47, 158, 110, 0.88)';
  ctx.beginPath();
  ctx.roundRect(2, 2, w - 4, h - 4, (h - 4) / 2);
  ctx.fill();
  const fontPx = Math.round(h * 0.46);
  ctx.font = `700 ${fontPx}px ${FONT_FAMILY}`;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  const text = 'Talking on';
  const dot = h * 0.16;
  const total = dot * 2 + h * 0.18 + ctx.measureText(text).width;
  const x0 = (w - total) / 2;
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.arc(x0 + dot, h / 2, dot, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillText(text, x0 + dot * 2 + h * 0.18, h / 2 + fontPx * 0.04);
}
