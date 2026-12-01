// Shared helper for in-scene labels: a canvas that is only created where a DOM exists, so the
// ui modules also run (without textures) in the node test environment.
import { CanvasTexture, SRGBColorSpace } from 'three';

export type CanvasFactory = (width: number, height: number) => HTMLCanvasElement | null;

export const defaultCanvasFactory: CanvasFactory = (width, height) => {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
};

export interface CanvasLabel {
  readonly texture: CanvasTexture | null;
  /** Clears the canvas and lets `draw` paint on it. No-op without a canvas. */
  redraw(draw: (ctx: CanvasRenderingContext2D, width: number, height: number) => void): void;
  dispose(): void;
}

export function createCanvasLabel(width: number, height: number, factory: CanvasFactory): CanvasLabel {
  const canvas = factory(width, height);
  const ctx = canvas?.getContext('2d') ?? null;
  const texture = canvas && ctx ? new CanvasTexture(canvas) : null;
  if (texture) texture.colorSpace = SRGBColorSpace;
  return {
    texture,
    redraw(draw) {
      if (!canvas || !ctx || !texture) return;
      ctx.clearRect(0, 0, width, height);
      draw(ctx, width, height);
      texture.needsUpdate = true;
    },
    dispose() {
      texture?.dispose();
    },
  };
}
