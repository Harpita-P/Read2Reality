// Deterministic story segmenter. Pure: no I/O, no clock, no randomness.
import type { SegmentedSentence } from '@wonderpages/shared';

const WS = /\s/u;
const LOWERCASE = /^\p{Ll}/u;
const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;
const UPPERCASE = /^\p{Lu}$/u;

const LATIN_TERMINALS = new Set(['.', '!', '?', '\u2026']);
const CJK_TERMINALS = new Set(['\u3002', '\uFF01', '\uFF1F']);
const CLOSERS = new Set([
  '"', "'", '\u201D', '\u2019', '\u00BB', ')', ']', '}', '\u300D', '\u300F',
]);

const ABBREVIATIONS = ['mr', 'mrs', 'ms', 'dr', 'prof', 'sr', 'jr', 'st', 'vs', 'e.g', 'i.e'];

export function normalizeWhitespace(s: string): string {
  return s.replace(/\s+/gu, ' ');
}

function isTerminal(c: string): boolean {
  return LATIN_TERMINALS.has(c) || CJK_TERMINALS.has(c);
}

function isLineBreak(c: string): boolean {
  return c === '\n' || c === '\r' || c === '\u2028' || c === '\u2029';
}

/** End index (exclusive) of the whitespace run starting at `from`, and its line-break count. */
function scanWhitespace(source: string, from: number): { end: number; breaks: number } {
  let i = from;
  let breaks = 0;
  while (i < source.length && WS.test(source[i]!)) {
    const c = source[i]!;
    if (c === '\r' && source[i + 1] === '\n') {
      breaks++;
      i += 2;
      continue;
    }
    if (isLineBreak(c)) breaks++;
    i++;
  }
  return { end: i, breaks };
}

/** True when the single period at `periodIndex` ends an abbreviation or a single-letter initial. */
function followsAbbreviation(source: string, periodIndex: number): boolean {
  const before = source.slice(0, periodIndex);
  const lower = before.toLowerCase();
  for (const abbr of ABBREVIATIONS) {
    if (!lower.endsWith(abbr)) continue;
    const startIdx = before.length - abbr.length;
    if (startIdx === 0 || !LETTER_OR_DIGIT.test(before[startIdx - 1]!)) return true;
  }
  const last = before[before.length - 1];
  if (last !== undefined && UPPERCASE.test(last)) {
    return before.length === 1 || !LETTER_OR_DIGIT.test(before[before.length - 2]!);
  }
  return false;
}

export function segmentStory(source: string): SegmentedSentence[] {
  const sentences: SegmentedSentence[] = [];
  const n = source.length;
  let start = -1; // start of the pending sentence, -1 when none
  let lastEnd = -1; // exclusive end of the last non-whitespace char in the pending sentence

  const emit = (): void => {
    const n1 = sentences.length + 1;
    sentences.push({
      id: `s${n1}`,
      index: n1 - 1,
      text: normalizeWhitespace(source.slice(start, lastEnd)),
      sourceRange: { start, end: lastEnd },
    });
    start = -1;
    lastEnd = -1;
  };

  let i = 0;
  while (i < n) {
    const c = source[i]!;

    if (WS.test(c)) {
      const ws = scanWhitespace(source, i);
      if (start >= 0 && ws.breaks >= 2) emit();
      i = ws.end;
      continue;
    }

    if (start < 0) start = i;

    if (!isTerminal(c)) {
      lastEnd = i + 1;
      i++;
      continue;
    }

    // Terminal run, then closers.
    const runStart = i;
    let t = i;
    while (t < n && isTerminal(source[t]!)) t++;
    const run = source.slice(runStart, t);
    let e = t;
    while (e < n && CLOSERS.has(source[e]!)) e++;
    lastEnd = e;
    i = e;

    let boundary: boolean;
    if ([...run].some((ch) => CJK_TERMINALS.has(ch))) {
      boundary = true;
    } else if (e >= n) {
      boundary = true;
    } else if (!WS.test(source[e]!)) {
      boundary = false;
    } else {
      const ws = scanWhitespace(source, e);
      if (ws.breaks >= 2 || ws.end >= n) {
        boundary = true;
      } else if (run === '.' && e === t && followsAbbreviation(source, runStart)) {
        boundary = false;
      } else {
        const softTerminal = /[!?\u2026]|\.\.\./u.test(run);
        boundary = !(softTerminal && LOWERCASE.test(source.slice(ws.end, ws.end + 2)));
      }
    }

    if (boundary) emit();
  }

  if (start >= 0) emit();
  return sentences;
}
