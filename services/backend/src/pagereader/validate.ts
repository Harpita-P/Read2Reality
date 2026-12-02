// Deterministic validator for PageReader output (no LLM, no I/O). Sentences are strict: a problem is
// reported and nothing is accepted. Illustration notes and warnings are cleaned: unsafe or surplus
// items are dropped and the parent is told in `notes`.
import { CONVERSATION_CONFIG, PAGE_READ_LIMITS as L, type PageReadResult, type PageReadVisual } from '@wonderpages/shared';
import { validateAppearanceText } from '@wonderpages/generation-engine';

export type PageReadIssueCode =
  | 'INVALID_SHAPE'
  | 'EMPTY_PAGE'
  | 'TOO_MANY_SENTENCES'
  | 'SENTENCE_TOO_LONG'
  | 'BANNED_CONTENT';

export interface PageReadIssue {
  code: PageReadIssueCode;
  message: string;
  /** e.g. `sentences[2]`. */
  path?: string;
}

export type PageReadValidation =
  | { ok: true; result: PageReadResult; notes: string[] }
  | { ok: false; issues: PageReadIssue[] };

/** At most this many issues are returned. */
export const MAX_PAGE_READ_ISSUES = 10;

// Controls, DEL/C1, line and paragraph separators, zero-width and bidi override characters.
// eslint-disable-next-line no-control-regex
const UNSAFE_CHARS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/gu;

/** Removes control characters and collapses whitespace. Line breaks become spaces. */
export function sanitizeText(s: string): string {
  return s
    .replace(/[\t\n\r\u2028\u2029]+/gu, ' ')
    .replace(UNSAFE_CHARS, '')
    .replace(/\s+/gu, ' ')
    .trim();
}

const escapeRe = (t: string): string => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const BANNED = CONVERSATION_CONFIG.bannedTerms.map((t) => new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(t)}(?![\\p{L}\\p{N}])`, 'iu'));

export const containsBannedTerm = (text: string): boolean => BANNED.some((re) => re.test(text));

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const clip = (s: string, max: number): string => (s.length > max ? s.slice(0, max).trimEnd() : s);

function cleanList(v: unknown, maxItems: number, maxChars: number): string[] {
  if (!Array.isArray(v)) return [];
  return v
    .filter((x): x is string => typeof x === 'string')
    .map((x) => clip(sanitizeText(x), maxChars))
    .filter((x) => x.length > 0)
    .slice(0, maxItems);
}

function cleanVisual(v: unknown): PageReadVisual | undefined {
  if (!isObj(v) || typeof v.subject !== 'string') return undefined;
  if (v.kind !== 'character' && v.kind !== 'object' && v.kind !== 'environment') return undefined;
  const subject = clip(sanitizeText(v.subject), L.maxSubjectChars);
  if (!subject) return undefined;
  const a = isObj(v.attributes) ? v.attributes : {};
  const colors = cleanList(a.colors, L.maxListItems, L.maxAttributeChars);
  const features = cleanList(a.features, L.maxListItems, L.maxAttributeChars);
  const size = typeof a.size === 'string' ? clip(sanitizeText(a.size), L.maxAttributeChars) : '';
  const setting = typeof v.setting === 'string' ? clip(sanitizeText(v.setting), L.maxSettingChars) : '';
  const all = [subject, ...colors, size, ...features, setting].filter(Boolean).join(' ');
  if (containsBannedTerm(all) || !validateAppearanceText(all, 1000).ok) return undefined;
  const confidence = typeof v.confidence === 'number' && Number.isFinite(v.confidence) ? Math.min(1, Math.max(0, v.confidence)) : 0;
  return {
    subject,
    kind: v.kind,
    attributes: { ...(colors.length ? { colors } : {}), ...(size ? { size } : {}), ...(features.length ? { features } : {}) },
    ...(setting ? { setting } : {}),
    confidence,
  };
}

/** Validates (and cleans) a page read. Accepts unknown input so a malformed provider reply is reported, not thrown. */
export function validatePageRead(input: unknown, opts: { maxSentences?: number } = {}): PageReadValidation {
  const maxSentences = opts.maxSentences ?? L.maxSentences;
  if (!isObj(input) || !Array.isArray(input.sentences)) {
    return { ok: false, issues: [{ code: 'INVALID_SHAPE', message: 'The page read is not in the expected shape.' }] };
  }
  const issues: PageReadIssue[] = [];
  const add = (i: PageReadIssue): void => {
    if (issues.length < MAX_PAGE_READ_ISSUES) issues.push(i);
  };

  const sentences: PageReadResult['sentences'] = [];
  input.sentences.forEach((s, i) => {
    if (!isObj(s) || typeof s.text !== 'string') {
      add({ code: 'INVALID_SHAPE', message: 'A sentence is not text.', path: `sentences[${i}]` });
      return;
    }
    const text = sanitizeText(s.text);
    if (!text) return;
    if (text.length > L.maxSentenceChars) {
      add({ code: 'SENTENCE_TOO_LONG', message: `A sentence is longer than ${L.maxSentenceChars} characters.`, path: `sentences[${i}]` });
    }
    if (containsBannedTerm(text)) {
      add({ code: 'BANNED_CONTENT', message: 'A sentence contains words that are not allowed.', path: `sentences[${i}]` });
    }
    const b = s.blockIndex;
    sentences.push({ text, ...(typeof b === 'number' && Number.isInteger(b) && b >= 0 ? { blockIndex: b } : {}) });
  });
  if (sentences.length === 0 && issues.length === 0) {
    add({ code: 'EMPTY_PAGE', message: 'No readable text was found on the page.' });
  }
  if (sentences.length > maxSentences) {
    add({ code: 'TOO_MANY_SENTENCES', message: `The page has ${sentences.length} sentences; at most ${maxSentences} are supported.` });
  }
  if (issues.length > 0) return { ok: false, issues };

  const notes: string[] = [];
  const rawVisuals = Array.isArray(input.visuals) ? input.visuals : [];
  const visuals = rawVisuals.map(cleanVisual).filter((v): v is PageReadVisual => v !== undefined);
  if (visuals.length < rawVisuals.length) notes.push('Some illustration notes were dropped because they were unusable.');
  const capped = visuals.slice(0, L.maxVisuals);
  if (capped.length < visuals.length) notes.push(`Only the first ${L.maxVisuals} illustration notes were kept.`);

  const warnings = [...cleanList(input.warnings, L.maxWarnings, L.maxWarningChars), ...notes].slice(0, L.maxWarnings);
  return { ok: true, result: { sentences, visuals: capped, warnings }, notes };
}
