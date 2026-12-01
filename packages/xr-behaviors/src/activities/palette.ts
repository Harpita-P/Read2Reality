import { PALETTE_COLORS, type PaletteColor } from '@wonderpages/shared';

// The palette names live in shared (planning contract); only display data lives here.
export { PALETTE_COLORS };
export type { PaletteColor };

/** Display colors for swatches and tinting (sRGB hex). */
export const PALETTE_HEX: Readonly<Record<PaletteColor, string>> = {
  red: '#e53935',
  blue: '#1e88e5',
  green: '#43a047',
  yellow: '#fdd835',
  orange: '#fb8c00',
  purple: '#8e24aa',
  black: '#212121',
  white: '#fafafa',
  brown: '#795548',
  pink: '#f48fb1',
  gray: '#9e9e9e',
};

export const isPaletteColor = (v: unknown): v is PaletteColor =>
  typeof v === 'string' && (PALETTE_COLORS as readonly string[]).includes(v);

export function isCorrectColor(choice: string, answer: string): boolean {
  return choice.trim().toLowerCase() === answer.trim().toLowerCase();
}

/**
 * Swatch order: the correct color and distractors, de-duplicated, shuffled with the injected RNG.
 * Pass the compiled `options` through unchanged when they are already ordered.
 */
export function orderColorOptions(
  correct: PaletteColor,
  distractors: readonly PaletteColor[],
  rng: () => number = Math.random,
): PaletteColor[] {
  const out = Array.from(new Set<PaletteColor>([correct, ...distractors]));
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.min(i, Math.floor(rng() * (i + 1)));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}
