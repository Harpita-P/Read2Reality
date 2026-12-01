// Canvas-drawn icons and pill buttons. Icons are shapes, not font glyphs, so they render the
// same on every device font. `size` is the icon's bounding box edge in canvas pixels.

export type GlyphName = 'arrow-left' | 'arrow-right' | 'restart' | 'speaker';

export function drawGlyph(
  ctx: CanvasRenderingContext2D,
  glyph: GlyphName,
  cx: number,
  cy: number,
  size: number,
  color: string,
): void {
  const r = size / 2;
  ctx.save();
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = size * 0.14;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  switch (glyph) {
    case 'arrow-left':
    case 'arrow-right': {
      const d = glyph === 'arrow-left' ? -1 : 1;
      ctx.moveTo(cx - d * r, cy);
      ctx.lineTo(cx + d * r, cy);
      ctx.moveTo(cx + d * (r * 0.1), cy - r * 0.8);
      ctx.lineTo(cx + d * r, cy);
      ctx.lineTo(cx + d * (r * 0.1), cy + r * 0.8);
      ctx.stroke();
      break;
    }
    case 'restart': {
      // Open circle with an arrow head at its end.
      const rad = r * 0.78;
      const start = -Math.PI * 0.35;
      const end = Math.PI * 1.45;
      ctx.arc(cx, cy, rad, start, end);
      ctx.stroke();
      const ex = cx + rad * Math.cos(end);
      const ey = cy + rad * Math.sin(end);
      ctx.beginPath();
      ctx.moveTo(ex - r * 0.1, ey - r * 0.62);
      ctx.lineTo(ex, ey);
      ctx.lineTo(ex + r * 0.62, ey - r * 0.05);
      ctx.stroke();
      break;
    }
    case 'speaker': {
      const left = cx - r * 0.95;
      ctx.moveTo(left, cy - r * 0.3);
      ctx.lineTo(left + r * 0.45, cy - r * 0.3);
      ctx.lineTo(left + r * 1.05, cy - r * 0.75);
      ctx.lineTo(left + r * 1.05, cy + r * 0.75);
      ctx.lineTo(left + r * 0.45, cy + r * 0.3);
      ctx.lineTo(left, cy + r * 0.3);
      ctx.closePath();
      ctx.fill();
      ctx.lineWidth = size * 0.11;
      for (const k of [0.55, 1.0]) {
        ctx.beginPath();
        ctx.arc(left + r * 0.8, cy, r * k, -Math.PI / 3.2, Math.PI / 3.2);
        ctx.stroke();
      }
      break;
    }
  }
  ctx.restore();
}

export interface PillOptions {
  text: string;
  glyph: GlyphName;
  glyphSide: 'left' | 'right';
  fill: string;
  ink: string;
  /** 0..1, for a button that is currently not useful (e.g. Back on the first sentence). */
  alpha?: number;
}

/** A rounded button face: icon and text centred as one group. */
export function drawPill(ctx: CanvasRenderingContext2D, w: number, h: number, o: PillOptions): void {
  ctx.save();
  ctx.globalAlpha = o.alpha ?? 1;
  ctx.fillStyle = o.fill;
  ctx.beginPath();
  ctx.roundRect(4, 4, w - 8, h - 8, (h - 8) / 2);
  ctx.fill();

  const fontSize = Math.round(h * 0.42);
  ctx.font = `700 ${fontSize}px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  const iconSize = fontSize * 0.95;
  const gap = fontSize * 0.4;
  const textWidth = ctx.measureText(o.text).width;
  const total = iconSize + gap + textWidth;
  const x0 = (w - total) / 2;
  const cy = h / 2;
  if (o.glyphSide === 'left') {
    drawGlyph(ctx, o.glyph, x0 + iconSize / 2, cy, iconSize, o.ink);
    ctx.fillStyle = o.ink;
    ctx.fillText(o.text, x0 + iconSize + gap, cy + fontSize * 0.04);
  } else {
    ctx.fillStyle = o.ink;
    ctx.fillText(o.text, x0, cy + fontSize * 0.04);
    drawGlyph(ctx, o.glyph, x0 + textWidth + gap + iconSize / 2, cy, iconSize, o.ink);
  }
  ctx.restore();
}
