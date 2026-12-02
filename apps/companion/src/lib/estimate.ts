// Rough local estimate shown on the Review screen. The real CostReport arrives after planning (Task 4.4).
// The parent can't know the entity count yet, so entities are guessed from the sentence and picture-note counts.
import type { FeatureToggles } from '../api/types';

const CREDITS_PER_ASSET = 30; // design.md: new asset x 30 credits
const MINUTES_PER_ASSET = 3;

export interface Estimate {
  assets: [number, number];
  credits: [number, number];
  minutes: [number, number];
  narrationLines: number;
  sounds: [number, number];
}

export function estimate(sentenceCount: number, visualCount: number, f: FeatureToggles): Estimate {
  const low = Math.max(1, Math.min(visualCount || Math.ceil(sentenceCount / 2), 12));
  const high = Math.min(12, Math.max(low + 1, Math.ceil(sentenceCount * 1.2) + visualCount));
  const sounds: [number, number] = f.activities || f.discoveries ? [Math.ceil(low / 2), Math.ceil(high * 0.8)] : [0, 0];
  const minutes = (n: number) => Math.max(3, Math.round(n * MINUTES_PER_ASSET * 0.6 + 2));
  return {
    assets: [low, high],
    credits: [low * CREDITS_PER_ASSET, high * CREDITS_PER_ASSET],
    minutes: [minutes(low), minutes(high)],
    narrationLines: f.narration ? sentenceCount : 0,
    sounds,
  };
}
