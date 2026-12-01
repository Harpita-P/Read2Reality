import type { AnalysisError } from '@wonderpages/shared';
import { makeError } from './errors';

export const MAX_EXCERPT_CHARS = 200;

export type FinalTextResult =
  | { ok: true; value: Record<string, unknown> }
  | { ok: false; error: AnalysisError };

function excerptOf(text: string): string {
  let s = text.slice(0, MAX_EXCERPT_CHARS);
  // Do not end on half of a surrogate pair.
  const last = s.charCodeAt(s.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) s = s.slice(0, -1);
  return s;
}

function malformed(reason: string, excerpt: string): FinalTextResult {
  return {
    ok: false,
    error: makeError('MALFORMED_JSON', 'Agent final text is not a single JSON object.', {
      reason: excerptOf(reason),
      excerpt,
    }),
  };
}

/**
 * Strict `JSON.parse` of the agent's final text. No fence stripping, no substring
 * extraction, no repair. The result must be a non-array object.
 */
export function parseFinalText(text: unknown): FinalTextResult {
  if (text === undefined) return malformed('finalText is absent', '');
  if (typeof text !== 'string') return malformed(`finalText is ${text === null ? 'null' : typeof text}, not a string`, '');
  const excerpt = excerptOf(text);
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (err) {
    return malformed(`not valid JSON: ${err instanceof Error ? err.message : 'parse error'}`, excerpt);
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return malformed('JSON value is not an object', excerpt);
  }
  return { ok: true, value: value as Record<string, unknown> };
}
