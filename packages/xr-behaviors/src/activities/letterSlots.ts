export type Rng = () => number; // [0, 1)

export interface ScrambledLetter {
  /** Index of this letter in the solved word. */
  index: number;
  letter: string;
}

const norm = (s: string) => s.toLowerCase();

/**
 * Shuffles the word's letters (Fisher-Yates with the injected RNG). For length > 1 the result is
 * never the solved order: when the shuffle lands on it, the arrangement is rotated by one.
 * A word of one repeated letter cannot look different, so only the index order changes.
 */
export function scrambleLetters(word: string, rng: Rng = Math.random): ScrambledLetter[] {
  const solved = Array.from(word, (letter, index) => ({ index, letter }));
  const out = solved.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.min(i, Math.floor(rng() * (i + 1)));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  if (out.length > 1) {
    const sameAsSolved = () => out.every((l, i) => l.letter === solved[i]!.letter);
    const identityOrder = () => out.every((l, i) => l.index === i);
    if (sameAsSolved() || identityOrder()) out.push(out.shift()!);
  }
  return out;
}

// --- Occupancy model: any letter may sit in any empty slot; each slot is judged by its letter. -----

export type SlotStatus = 'empty' | 'correct' | 'incorrect';

export interface WordState {
  readonly word: string;
  /** The letter held by each slot (undefined = empty). Judged by letter, never by block identity. */
  readonly slots: readonly (string | undefined)[];
}

export function emptySlots(word: string): WordState {
  return { word, slots: Array.from({ length: word.length }, () => undefined) };
}

export function slotStatus(state: WordState, slot: number): SlotStatus {
  const held = state.slots[slot];
  if (held === undefined) return 'empty';
  return norm(held) === norm(state.word[slot] ?? '') ? 'correct' : 'incorrect';
}

export function slotStatuses(state: WordState): SlotStatus[] {
  return state.slots.map((_, i) => slotStatus(state, i));
}

/** Puts `letter` in an empty slot (right or wrong). A full or unknown slot leaves the state as is. */
export function placeInSlot(state: WordState, slot: number, letter: string): WordState {
  if (slot < 0 || slot >= state.slots.length || state.slots[slot] !== undefined) return state;
  const slots = state.slots.slice();
  slots[slot] = letter;
  return { word: state.word, slots };
}

/** Empties a slot (the child picked the block out). */
export function removeFromSlot(state: WordState, slot: number): WordState {
  if (slot < 0 || slot >= state.slots.length || state.slots[slot] === undefined) return state;
  const slots = state.slots.slice();
  slots[slot] = undefined;
  return { word: state.word, slots };
}

/** True when every slot holds its correct letter. */
export function isWordComplete(state: WordState): boolean {
  return state.word.length > 0 && state.slots.every((_, i) => slotStatus(state, i) === 'correct');
}

/** First empty slot that expects `letter`, or undefined. Repeated letters are interchangeable. */
export function assignLetter(state: WordState, letter: string): number | undefined {
  for (let i = 0; i < state.word.length; i++) {
    if (state.slots[i] === undefined && norm(state.word[i]!) === norm(letter)) return i;
  }
  return undefined;
}

/** Slot a gentle hint should point at: the first incorrect slot, else the first empty one. */
export function hintSlot(state: WordState): number | undefined {
  const incorrect = state.slots.findIndex((_, i) => slotStatus(state, i) === 'incorrect');
  if (incorrect >= 0) return incorrect;
  const empty = state.slots.findIndex((s) => s === undefined);
  return empty >= 0 ? empty : undefined;
}
