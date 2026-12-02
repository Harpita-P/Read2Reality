import { describe, expect, it } from 'vitest';
import { narrationAsSounds, narrationSoundId } from './NarrationController';
import { currentWordIndex, highlightTime, narrationRateFromSearch, NARRATION_PLAYBACK_RATE, WORD_LINGER_SECONDS } from './timeline';
const words = [
  { start: 0.1, end: 0.4 },
  { start: 0.5, end: 0.9 },
  { start: 1.0, end: 1.6 },
];
describe('currentWordIndex', () => {
  it('follows the audio clock and clears before, and after the last word lingers', () => {
    expect(currentWordIndex(words, 0)).toBe(-1);
    expect(currentWordIndex(words, 0.1)).toBe(0);
    expect(currentWordIndex(words, 0.45)).toBe(0); // gap between words keeps the earlier word lit
    expect(currentWordIndex(words, 0.5)).toBe(1);
    expect(currentWordIndex(words, 1.5)).toBe(2);
    expect(currentWordIndex(words, 1.6 + WORD_LINGER_SECONDS + 0.01)).toBe(-1);
    expect(currentWordIndex([], 1)).toBe(-1);
  });
});
describe('narrationAsSounds', () => {
  it('namespaces narration so it cannot collide with sound ids, and tolerates packages without narration', () => {
    expect(narrationAsSounds({})).toEqual({});
    const m = narrationAsSounds({ narration: { s1: { url: '/f/narration/s1.mp3', durationSeconds: 2, words: [] } } });
    expect(Object.keys(m)).toEqual([narrationSoundId('s1')]);
    expect(m['narration:s1']!.url).toBe('/f/narration/s1.mp3');
  });
});
describe('narration rate', () => {
  it('scales the wall-clock lead into media time and clamps the URL override', () => {
    expect(highlightTime(1, 60, 0.5)).toBeCloseTo(1.03);
    expect(currentWordIndex(words, highlightTime(0.47, 60, 0.5))).toBe(1); // media time, rate-independent
    expect(narrationRateFromSearch('')).toBe(NARRATION_PLAYBACK_RATE);
    expect(narrationRateFromSearch('?narrationRate=0.1')).toBe(0.5);
    expect(narrationRateFromSearch('?narrationRate=3')).toBe(1);
    expect(narrationRateFromSearch('?narrationRate=0.75')).toBe(0.75);
    expect(narrationRateFromSearch('?narrationRate=abc')).toBe(NARRATION_PLAYBACK_RATE);
  });
});
