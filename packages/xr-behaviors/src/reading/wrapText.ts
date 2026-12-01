// Greedy line wrapping over the original text, returning ranges instead of new strings so word
// highlights (also ranges over the original text) can be located on any line. Pure: the caller
// supplies the width measurement.
import type { TextSpan } from './textSpans';

/** Breaks `text` at whitespace so each line (ranges trimmed of edge spaces) fits `maxWidth`. */
export function wrapText(text: string, maxWidth: number, measure: (s: string) => number): TextSpan[] {
  const lines: TextSpan[] = [];
  const words: TextSpan[] = [];
  const re = /\S+/gu;
  for (let m = re.exec(text); m; m = re.exec(text)) words.push({ start: m.index, end: m.index + m[0].length });

  let line: TextSpan | undefined;
  for (const w of words) {
    if (!line) {
      line = { ...w };
      continue;
    }
    if (measure(text.slice(line.start, w.end)) <= maxWidth) line.end = w.end;
    else {
      lines.push(line);
      line = { ...w };
    }
  }
  if (line) lines.push(line);
  return lines;
}
