import type { SegmentedSentence } from '@wonderpages/shared';

/**
 * Builds the single-string agent prompt. Sentences are embedded as JSON records
 * `{id, index, text}` with `<`, `>`, `&` escaped as JSON unicode escapes, so the literal
 * `</story_text>` can only appear as the closing tag.
 */
export function buildPrompt(sentences: readonly SegmentedSentence[]): string {
  const records = sentences.map((s) => ({ id: s.id, index: s.index, text: s.text }));
  const json = JSON.stringify(records)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026');
  return `<story_text>\n${json}\n</story_text>`;
}
