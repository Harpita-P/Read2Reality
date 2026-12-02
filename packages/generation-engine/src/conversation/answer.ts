import { CONVERSATION_CONFIG as C } from '@wonderpages/shared';

export type AnswerRejectReason =
  | 'EMPTY'
  | 'TOO_LONG'
  | 'URL'
  | 'BANNED_TERM'
  | 'PERSONAL_INFO'
  | 'NOT_FIRST_PERSON';

export type AnswerResult =
  | { ok: true; answer: string; truncated: boolean }
  | { ok: false; reason: AnswerRejectReason };

const URL_RE =
  /(?:\b(?:https?|ftp):|\bwww\.|@|\b[a-z0-9-]+\.(?:com|org|net|io|edu|gov|co|app|dev|ly|me|info|biz|xyz|tv|uk)\b)/i;
const FIRST_PERSON_RE = /(?:^|[^\p{L}\p{N}])(?:i|i'm|i\u2019m|i'll|i've|i'd|me|my|mine|myself|we|our|us)(?![\p{L}\p{N}])/iu;
const TOKEN_RE = /[\p{L}\p{N}']+/gu;

const wordsOf = (s: string): string[] => s.split(' ').filter(Boolean);

/** True when `text` contains a banned term as a whole word (multi-word terms as a phrase). */
export function containsBannedTerm(text: string): boolean {
  const lower = ` ${(text.toLowerCase().match(TOKEN_RE) ?? []).join(' ')} `;
  return C.bannedTerms.some((t) => lower.includes(` ${t.toLowerCase()} `));
}

export const containsUrl = (text: string): boolean => URL_RE.test(text);
export const asksPersonalInfo = (text: string): boolean => C.personalInfoPatterns.some((p) => p.test(text));

/** Last sentence-ending position (exclusive) in `text`, or -1. */
function lastSentenceEnd(text: string): number {
  const re = /[.!?]+["')\]\u201d\u2019]*(?=\s|$)/g;
  let end = -1;
  for (let m = re.exec(text); m; m = re.exec(text)) end = m.index + m[0].length;
  return end;
}

/**
 * Pure answer check for a Conversation_Agent answer. Trims and collapses whitespace, truncates an
 * over-long answer at the last sentence boundary within the word limit (else rejects), then rejects
 * URLs and emails, banned terms, requests for personal information, and answers that are not in
 * first person. The caller returns the fallback answer for any rejection.
 */
export function validateAnswer(text: unknown): AnswerResult {
  if (typeof text !== 'string') return { ok: false, reason: 'EMPTY' };
  let answer = text.replace(/\s+/g, ' ').trim();
  if (answer.length === 0) return { ok: false, reason: 'EMPTY' };
  let truncated = false;
  if (wordsOf(answer).length > C.maxAnswerWords) {
    const head = wordsOf(answer).slice(0, C.maxAnswerWords).join(' ');
    const end = lastSentenceEnd(head);
    if (end <= 0) return { ok: false, reason: 'TOO_LONG' };
    answer = head.slice(0, end).trim();
    truncated = true;
  }
  if (containsUrl(answer)) return { ok: false, reason: 'URL' };
  if (containsBannedTerm(answer)) return { ok: false, reason: 'BANNED_TERM' };
  if (asksPersonalInfo(answer)) return { ok: false, reason: 'PERSONAL_INFO' };
  if (!FIRST_PERSON_RE.test(answer)) return { ok: false, reason: 'NOT_FIRST_PERSON' };
  return { ok: true, answer, truncated };
}
