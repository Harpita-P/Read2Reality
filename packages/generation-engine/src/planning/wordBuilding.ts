// 3D word-building normalization. The Compiler normalizes each word once; the runtime receives an
// unambiguous uppercase A-Z letter sequence and a slot count, never letter positions or geometry.
import { SCENE_PLAN_LIMITS, type LetterSequence } from '@wonderpages/shared';

export type NormalizeWordResult = { ok: true; letters: string } | { ok: false; reason: 'char' | 'length' };

/**
 * Uppercases `word` and requires every character to be an ASCII letter (anything else, including
 * accented letters and `ß`, is rejected with `'char'`), then requires 2-10 letters (`'length'`).
 * Repeated letters are preserved. The character check runs first.
 */
export function normalizeWord(word: string): NormalizeWordResult {
  const chars = Array.from(word);
  if (chars.some((c) => !/^[A-Za-z]$/.test(c))) return { ok: false, reason: 'char' };
  const { min, max } = SCENE_PLAN_LIMITS.wordBuildingLetters;
  if (chars.length < min || chars.length > max) return { ok: false, reason: 'length' };
  return { ok: true, letters: word.toUpperCase() };
}

/** `letters` must come from `normalizeWord`. The slot count always equals the letter count. */
export function toLetterSequence(letters: string): LetterSequence {
  return Object.freeze({ letters, slotCount: letters.length });
}
