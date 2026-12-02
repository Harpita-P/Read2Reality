// Canvas-drawn icons and pill buttons. Icons are shapes, not font glyphs, so they render the
// same on every device font. `size` is the icon's bounding box edge in canvas pixels.

export type GlyphName = 'arrow-left' | 'arrow-right' | 'restart' | 'speaker' | 'mic' | 'star' | 'star-outline' | 'book' | 'stop' | 'chat' | 'close' | 'none';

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
    case 'star': {
      // Five-pointed star.
      for (let i = 0; i < 10; i++) {
        const rad = i % 2 === 0 ? r : r * 0.45;
        const a = -Math.PI / 2 + (i * Math.PI) / 5;
        const x = cx + rad * Math.cos(a);
        const y = cy + rad * Math.sin(a);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.closePath();
      ctx.fill();
      ctx.lineWidth = size * 0.08;
      ctx.stroke();
      break;
    }
    case 'star-outline': {
      // The same star, outline only (Fun Facts hidden).
      for (let i = 0; i < 10; i++) {
        const rad = i % 2 === 0 ? r : r * 0.45;
        const a = -Math.PI / 2 + (i * Math.PI) / 5;
        const x = cx + rad * Math.cos(a);
        const y = cy + rad * Math.sin(a);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.closePath();
      ctx.lineWidth = size * 0.12;
      ctx.stroke();
      break;
    }
    case 'book': {
      // Open book: two pages meeting at the spine.
      ctx.moveTo(cx, cy - r * 0.55);
      ctx.quadraticCurveTo(cx - r * 0.55, cy - r * 0.85, cx - r, cy - r * 0.55);
      ctx.lineTo(cx - r, cy + r * 0.7);
      ctx.quadraticCurveTo(cx - r * 0.55, cy + r * 0.4, cx, cy + r * 0.7);
      ctx.quadraticCurveTo(cx + r * 0.55, cy + r * 0.4, cx + r, cy + r * 0.7);
      ctx.lineTo(cx + r, cy - r * 0.55);
      ctx.quadraticCurveTo(cx + r * 0.55, cy - r * 0.85, cx, cy - r * 0.55);
      ctx.moveTo(cx, cy - r * 0.55);
      ctx.lineTo(cx, cy + r * 0.7);
      ctx.lineWidth = size * 0.1;
      ctx.stroke();
      break;
    }
    case 'stop': {
      // Rounded square.
      const s = r * 1.3;
      ctx.roundRect(cx - s / 2, cy - s / 2, s, s, s * 0.22);
      ctx.fill();
      break;
    }
    case 'chat': {
      // Speech bubble with a tail at the lower left.
      ctx.roundRect(cx - r, cy - r * 0.8, r * 2, r * 1.3, r * 0.4);
      ctx.moveTo(cx - r * 0.45, cy + r * 0.45);
      ctx.lineTo(cx - r * 0.7, cy + r * 0.95);
      ctx.lineTo(cx + r * 0.05, cy + r * 0.45);
      ctx.closePath();
      ctx.fill();
      break;
    }
    case 'close': {
      ctx.moveTo(cx - r * 0.7, cy - r * 0.7);
      ctx.lineTo(cx + r * 0.7, cy + r * 0.7);
      ctx.moveTo(cx + r * 0.7, cy - r * 0.7);
      ctx.lineTo(cx - r * 0.7, cy + r * 0.7);
      ctx.stroke();
      break;
    }
    case 'mic': {
      // Capsule body, a cup around it, and a stand.
      const bw = r * 0.62;
      ctx.roundRect(cx - bw / 2, cy - r * 0.95, bw, r * 1.3, bw / 2);
      ctx.fill();
      ctx.lineWidth = size * 0.11;
      ctx.beginPath();
      ctx.arc(cx, cy - r * 0.12, r * 0.62, 0, Math.PI);
      ctx.moveTo(cx, cy + r * 0.5);
      ctx.lineTo(cx, cy + r * 0.95);
      ctx.moveTo(cx - r * 0.4, cy + r * 0.95);
      ctx.lineTo(cx + r * 0.4, cy + r * 0.95);
      ctx.stroke();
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
  /** A small status dot at the top-right corner (e.g. red while audio is streaming). */
  dot?: string;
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
  const hasGlyph = o.glyph !== 'none';
  const iconSize = hasGlyph ? fontSize * 0.95 : 0;
  const gap = hasGlyph && o.text !== '' ? fontSize * 0.4 : 0;
  const textWidth = ctx.measureText(o.text).width;
  const total = iconSize + gap + textWidth;
  const x0 = (w - total) / 2;
  const cy = h / 2;
  if (!hasGlyph) {
    ctx.fillStyle = o.ink;
    ctx.fillText(o.text, x0, cy + fontSize * 0.04);
  } else if (o.glyphSide === 'left') {
    drawGlyph(ctx, o.glyph, x0 + iconSize / 2, cy, iconSize, o.ink);
    ctx.fillStyle = o.ink;
    ctx.fillText(o.text, x0 + iconSize + gap, cy + fontSize * 0.04);
  } else {
    ctx.fillStyle = o.ink;
    ctx.fillText(o.text, x0, cy + fontSize * 0.04);
    drawGlyph(ctx, o.glyph, x0 + textWidth + gap + iconSize / 2, cy, iconSize, o.ink);
  }
  if (o.dot) {
    const dr = h * 0.13;
    const dx = w - h * 0.5;
    const dy = h * 0.5;
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(dx, dy, dr * 1.35, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = o.dot;
    ctx.beginPath();
    ctx.arc(dx, dy, dr, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}
