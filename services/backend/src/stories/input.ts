// Validation of parent-supplied text and visual context. Pure; throws HttpError(400) with a reason.
import { segmentStory, validateAppearanceText } from '@wonderpages/generation-engine';
import { PAGE_READ_LIMITS as L, VISUAL_CONTEXT_LIMITS, type VisualContext, type VisualContextEntry } from '@wonderpages/shared';
import { containsBannedTerm, sanitizeText } from '../pagereader/validate';
import { HttpError } from './http';

export const TEXT_INPUT_LIMITS = { maxSentences: 40, maxSentenceChars: 500, maxTotalChars: 10_000, maxTitleChars: 100, maxBodyBytes: 64 * 1024 } as const;
export const CONTEXT_BODY_MAX_BYTES = VISUAL_CONTEXT_LIMITS.maxBytes;

const ENDS_SENTENCE = /[.!?\u2026\u3002\uFF01\uFF1F]["'\u201D\u2019\u00BB)\]}\u300D\u300F]*$/u;
const bad = (code: string, message: string) => new HttpError(400, code, message);

// eslint-disable-next-line no-control-regex
const UNSAFE_KEEP_NEWLINE = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u2028\u2029\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/gu;

export interface CleanStory {
  /** The text stored through `recordStory`: what the pipeline segments. */
  text: string;
  sentences: string[];
  title?: string;
}

/** Accepts `{ sentences: string[] }` or `{ text: string }` plus an optional `title`. */
export function cleanStoryInput(body: Record<string, unknown>): CleanStory {
  const T = TEXT_INPUT_LIMITS;
  let text: string;
  let listed: string[] | undefined;
  if (Array.isArray(body.sentences)) {
    if (body.sentences.some((s) => typeof s !== 'string')) throw bad('INVALID_REQUEST', 'Each sentence must be text.');
    listed = (body.sentences as string[]).map(sanitizeText).filter(Boolean).map((t) => (ENDS_SENTENCE.test(t) ? t : `${t}.`));
    // One sentence per line: the segmenter splits at a line break that follows end punctuation.
    text = listed.join('\n');
  } else if (typeof body.text === 'string') {
    text = body.text.replace(/\r\n?/g, '\n').replace(UNSAFE_KEEP_NEWLINE, '').trim();
  } else {
    throw bad('INVALID_REQUEST', 'Send "sentences" (a list) or "text".');
  }
  if (text.length === 0) throw bad('EMPTY_STORY', 'The story text is empty.');
  if (text.length > T.maxTotalChars) throw bad('STORY_TOO_LONG', `The story is longer than ${T.maxTotalChars} characters.`);
  const sentences = segmentStory(text).map((s) => s.text);
  if (sentences.length === 0) throw bad('EMPTY_STORY', 'The story text is empty.');
  if (listed && sentences.length !== listed.length) {
    throw bad('SENTENCE_BOUNDARY', 'A sentence could not be kept separate from the next one. End each sentence with . ! or ?');
  }
  if (sentences.length > T.maxSentences) throw bad('TOO_MANY_SENTENCES', `The story has ${sentences.length} sentences; at most ${T.maxSentences} are supported.`);
  if (sentences.some((s) => s.length > T.maxSentenceChars)) throw bad('SENTENCE_TOO_LONG', `A sentence is longer than ${T.maxSentenceChars} characters.`);
  let title: string | undefined;
  if (body.title !== undefined) {
    if (typeof body.title !== 'string') throw bad('INVALID_REQUEST', 'The title must be text.');
    title = sanitizeText(body.title).slice(0, T.maxTitleChars) || undefined;
  }
  return { text, sentences, ...(title ? { title } : {}) };
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function cleanField(v: unknown, max: number, what: string): string {
  if (typeof v !== 'string') throw bad('INVALID_CONTEXT', `${what} must be text.`);
  const t = sanitizeText(v);
  if (t.length > max) throw bad('INVALID_CONTEXT', `${what} is longer than ${max} characters.`);
  return t;
}

function cleanStrings(v: unknown, what: string): string[] | undefined {
  if (v === undefined || v === null) return undefined;
  if (!Array.isArray(v) || v.length > L.maxListItems) throw bad('INVALID_CONTEXT', `${what} must be a short list.`);
  const out = v.map((x) => cleanField(x, L.maxAttributeChars, what)).filter(Boolean);
  return out.length ? out : undefined;
}

/** Validates and sanitizes a `PUT .../context` body: `{ entries: VisualContextEntry[] }`. */
export function cleanVisualContext(body: Record<string, unknown>): VisualContext {
  if (!Array.isArray(body.entries)) throw bad('INVALID_CONTEXT', 'Send "entries" as a list.');
  if (body.entries.length > VISUAL_CONTEXT_LIMITS.maxEntries) throw bad('INVALID_CONTEXT', `At most ${VISUAL_CONTEXT_LIMITS.maxEntries} entries are supported.`);
  const entries: VisualContextEntry[] = body.entries.map((raw, i) => {
    if (!isObj(raw)) throw bad('INVALID_CONTEXT', `Entry ${i + 1} is not an object.`);
    const subject = cleanField(raw.subject, L.maxSubjectChars, 'The subject');
    if (!subject) throw bad('INVALID_CONTEXT', `Entry ${i + 1} needs a subject.`);
    if (raw.kind !== 'character' && raw.kind !== 'object' && raw.kind !== 'environment') throw bad('INVALID_CONTEXT', `Entry ${i + 1} has an unknown kind.`);
    if (raw.source !== 'illustration' && raw.source !== 'parent') throw bad('INVALID_CONTEXT', `Entry ${i + 1} has an unknown source.`);
    if (typeof raw.confirmed !== 'boolean') throw bad('INVALID_CONTEXT', `Entry ${i + 1} needs "confirmed" as true or false.`);
    const a = raw.attributes === undefined || raw.attributes === null ? {} : raw.attributes;
    if (!isObj(a)) throw bad('INVALID_CONTEXT', `Entry ${i + 1} attributes must be an object.`);
    const colors = cleanStrings(a.colors, 'Colors');
    const features = cleanStrings(a.features, 'Features');
    const size = a.size === undefined || a.size === null ? '' : cleanField(a.size, L.maxAttributeChars, 'The size');
    const setting = raw.setting === undefined || raw.setting === null ? '' : cleanField(raw.setting, L.maxSettingChars, 'The setting');
    const all = [subject, ...(colors ?? []), size, ...(features ?? []), setting].filter(Boolean).join(' ');
    if (containsBannedTerm(all)) throw bad('INVALID_CONTEXT', `Entry ${i + 1} contains words that are not allowed.`);
    if (!validateAppearanceText(all, 1000).ok) throw bad('INVALID_CONTEXT', `Entry ${i + 1} must be plain descriptive text.`);
    return {
      subject,
      kind: raw.kind,
      attributes: { ...(colors ? { colors } : {}), ...(size ? { size } : {}), ...(features ? { features } : {}) },
      ...(setting ? { setting } : {}),
      source: raw.source,
      confirmed: raw.confirmed,
    };
  });
  return { entries };
}
