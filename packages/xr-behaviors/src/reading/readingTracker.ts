// Pure, deterministic word-by-word reading tracker. No Three.js, no IWSDK, no LLM.
//
// Expected words come from the ORIGINAL sentence text (spans index into it), so the panel can
// highlight the original wording. Spoken words are compared after normalisation only: lowercase,
// punctuation stripped, apostrophes removed on both sides. No fuzzy matching.

import type { TextSpan } from './textSpans';

export type WordStatus = 'pending' | 'correct' | 'incorrect';

export interface TrackedWord extends TextSpan {
  /** Normalised form used for comparison. */
  norm: string;
  status: WordStatus;
}

export interface TranscriptInput {
  text: string;
  segmentId: string;
  /** True for a committed transcript, false for a partial. */
  final: boolean;
}

export type ReadingEvent =
  | { type: 'matched'; index: number }
  | { type: 'mismatch'; index: number }
  | { type: 'complete' };

export interface ReadingSnapshot {
  words: readonly TrackedWord[];
  /** Index of the word the child should read next; equals words.length when complete. */
  currentIndex: number;
  complete: boolean;
}

export interface ReadingFeedResult {
  state: ReadingSnapshot;
  events: ReadingEvent[];
}

export interface ReadingTracker {
  feed(input: TranscriptInput): ReadingFeedResult;
  snapshot(): ReadingSnapshot;
  reset(): void;
}

// A word is a run of letters/digits with in-word apostrophes ("it's"); hyphens split words.
const WORD_RE = /[\p{L}\p{N}]+(?:['\u2019][\p{L}\p{N}]+)*/gu;

const normalise = (w: string): string => w.toLowerCase().replace(/['\u2019]/g, '');

function tokenise(text: string): { norm: string; start: number; end: number }[] {
  const out: { norm: string; start: number; end: number }[] = [];
  for (const m of text.matchAll(WORD_RE)) {
    const norm = normalise(m[0]);
    if (norm) out.push({ norm, start: m.index, end: m.index + m[0].length });
  }
  return out;
}

export function createReadingTracker(sentenceText: string): ReadingTracker {
  const expected = tokenise(sentenceText);
  let statuses: WordStatus[] = [];
  let position = 0;
  let consumed = new Map<string, number>();
  let completed = false;

  const init = (): void => {
    statuses = expected.map(() => 'pending');
    position = 0;
    consumed = new Map();
    completed = false;
  };
  init();

  const snapshot = (): ReadingSnapshot => ({
    words: expected.map((w, i) => ({ norm: w.norm, start: w.start, end: w.end, status: statuses[i]! })),
    currentIndex: position,
    complete: completed,
  });

  return {
    snapshot,
    reset: init,
    feed({ text, segmentId, final }) {
      const events: ReadingEvent[] = [];
      if (!completed && expected.length > 0) {
        const spoken = tokenise(text);
        const stable = final ? spoken.length : Math.max(0, spoken.length - 1);
        const from = consumed.get(segmentId) ?? 0;
        for (let i = from; i < stable && !completed; i++) {
          if (spoken[i]!.norm === expected[position]!.norm) {
            statuses[position] = 'correct';
            events.push({ type: 'matched', index: position });
            position++;
            if (position === expected.length) {
              completed = true;
              events.push({ type: 'complete' });
            }
          } else if (statuses[position] !== 'incorrect') {
            statuses[position] = 'incorrect';
            events.push({ type: 'mismatch', index: position });
          }
        }
        // Never move the counter backwards: a shorter revision must not re-judge words.
        if (stable > from) consumed.set(segmentId, stable);
      }
      return { state: snapshot(), events };
    },
  };
}
