// Pure: which narrated word is being spoken at time `t` (seconds from the start of the audio).
import type { NarrationWord } from '@wonderpages/shared';
/** A word stays lit through a short pause after it ends, so the highlight does not flicker between words. */
export const WORD_LINGER_SECONDS = 0.3;
/**
 * Index of the last word whose start is at or before `t`, or -1 before the first word and after the
 * last word has lingered. Words are ordered by start time.
 */
export function currentWordIndex(words: readonly Pick<NarrationWord, 'start' | 'end'>[], t: number): number {
  let lo = 0;
  let hi = words.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (words[mid]!.start <= t) {
      found = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  if (found < 0) return -1;
  return t > words[found]!.end + WORD_LINGER_SECONDS ? -1 : found;
}

/** Narration speed for children: 1 is the recorded speed. Pitch is preserved by the media element. */
export const NARRATION_PLAYBACK_RATE = 1;
export const NARRATION_RATE_MIN = 0.5;
export const NARRATION_RATE_MAX = 1;
/** `?narrationRate=0.75` override for tuning, clamped to [0.5, 1]; falls back to the constant. */
export function narrationRateFromSearch(search: string): number {
  const raw = new URLSearchParams(search).get('narrationRate');
  const v = raw === null || raw.trim() === '' ? NaN : Number(raw);
  if (!Number.isFinite(v)) return NARRATION_PLAYBACK_RATE;
  return Math.min(NARRATION_RATE_MAX, Math.max(NARRATION_RATE_MIN, v));
}
/**
 * Media time to look up words at. `currentTime` is in source-media seconds; the lead is wall-clock, so
 * it covers `leadMs * rate` of media time.
 */
export const highlightTime = (currentTime: number, leadMs: number, rate: number): number => currentTime + (leadMs / 1000) * rate;
