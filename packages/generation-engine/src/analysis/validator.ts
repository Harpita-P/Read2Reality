import {
  AGENT_OUTPUT_SCHEMA_VERSION,
  ANALYSIS_LIMITS,
  DISCOVERY_CONFIG,
  PART_OF_SPEECH_VALUES,
  type AgentOutput,
  type SegmentedSentence,
  type ValidationIssue,
  type ValidationIssueCode,
  type VisualContext,
  VISUAL_CONTEXT_LIMITS,
} from '@wonderpages/shared';
import { validateAppearanceText } from '../planning/generationPrompt';
import { validateDiscoveries } from './discoveryValidator';

type Obj = Record<string, unknown>;

const SLUG_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;

const TOP_KEYS = ['schemaVersion', 'sentences', 'entities', 'vocabulary', 'warnings'] as const;
/** Optional Word Discovery enrichment; absent in old outputs. */
const TOP_OPTIONAL_KEYS = ['discoveries'] as const;
const SENTENCE_KEYS = ['id', 'index', 'entitySlugs', 'actions'] as const;
const ACTION_KEYS = ['id', 'verb', 'actorSlug', 'targetSlug', 'description'] as const;
const ENTITY_KEYS = [
  'slug',
  'label',
  'kind',
  'visualDescription',
  'descriptionSource',
  'firstSentenceId',
  'sentenceIds',
] as const;
/** Optional semantic flag; absent in old analyses. */
const ENTITY_OPTIONAL_KEYS = ['characterEligibility', 'appearance'] as const;
const APPEARANCE_KEYS = ['text', 'source', 'confirmed'] as const;
const ELIGIBILITY_KEYS = ['eligible', 'reason'] as const;
const MAX_ELIGIBILITY_REASON_WORDS = 15;
const VOCAB_KEYS = ['word', 'sentenceIds', 'entitySlugs'] as const;
const VOCAB_OPTIONAL = ['partOfSpeech', 'surfaceForm'] as const;

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Truncates untrusted values before they enter an issue message. */
const show = (v: unknown): string => {
  const s = typeof v === 'string' ? v : JSON.stringify(v) ?? String(v);
  return s.length > 40 ? `${s.slice(0, 40)}...` : s;
};

/** Whole-word, case-insensitive containment, using Unicode letters/digits as word characters. */
export function containsWholeWord(text: string, word: string): boolean {
  if (word.length === 0) return false;
  const t = text.toLowerCase();
  const w = word.toLowerCase();
  let from = 0;
  for (;;) {
    const i = t.indexOf(w, from);
    if (i < 0) return false;
    const before = i > 0 ? Array.from(t.slice(Math.max(0, i - 2), i)).pop() : undefined;
    const afterCp = t.codePointAt(i + w.length);
    const after = afterCp === undefined ? undefined : String.fromCodePoint(afterCp);
    const startOk = before === undefined || !LETTER_OR_DIGIT.test(before);
    const endOk = after === undefined || !LETTER_OR_DIGIT.test(after);
    if (startOk && endOk) return true;
    from = i + 1;
  }
}

class Issues {
  readonly list: ValidationIssue[] = [];
  add(path: string, code: ValidationIssueCode, message: string): void {
    this.list.push({ path, code, message });
  }
}

/** Checks the exact key set of an object. */
function checkKeys(
  out: Issues,
  path: string,
  obj: Obj,
  keys: readonly string[],
  optional: readonly string[] = [],
): void {
  for (const k of keys) {
    if (!(k in obj)) out.add(`${path}.${k}`, 'MISSING_FIELD', `Missing required field "${k}".`);
  }
  for (const k of Object.keys(obj)) {
    if (!keys.includes(k) && !optional.includes(k)) {
      out.add(`${path}.${show(k)}`, 'UNKNOWN_FIELD', `Unknown field "${show(k)}".`);
    }
  }
}

function expectArray(out: Issues, path: string, v: unknown): v is unknown[] {
  if (Array.isArray(v)) return true;
  out.add(path, 'INVALID_TYPE', 'Expected an array.');
  return false;
}

/** Returns the string when `v` is a string, otherwise reports INVALID_TYPE. */
function expectString(out: Issues, path: string, v: unknown): v is string {
  if (typeof v === 'string') return true;
  out.add(path, 'INVALID_TYPE', 'Expected a string.');
  return false;
}

function checkMaxChars(out: Issues, path: string, s: string, max: number): void {
  if (s.length > max) {
    out.add(path, 'LIMIT_EXCEEDED', `String has ${s.length} characters; the limit is ${max}.`);
  }
}

function checkEligibility(out: Issues, path: string, v: unknown): void {
  if (!isObj(v)) {
    out.add(path, 'INVALID_TYPE', 'Expected an object.');
    return;
  }
  checkKeys(out, path, v, ELIGIBILITY_KEYS);
  if ('eligible' in v && typeof v.eligible !== 'boolean') out.add(`${path}.eligible`, 'INVALID_TYPE', 'Expected a boolean.');
  if ('reason' in v && expectString(out, `${path}.reason`, v.reason)) {
    const words = v.reason.trim().split(/\s+/).filter(Boolean).length;
    if (words > MAX_ELIGIBILITY_REASON_WORDS) {
      out.add(`${path}.reason`, 'LIMIT_EXCEEDED', `Reason has ${words} words; the limit is ${MAX_ELIGIBILITY_REASON_WORDS}.`);
    }
  }
}

const NAME_STOP_WORDS = new Set(['the', 'and', 'little', 'big', 'small', 'old', 'new']);
const nameTokens = (s: string): string[] =>
  [...new Set(s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 3 && !NAME_STOP_WORDS.has(w)))];
/** The token and its simple singular/plural forms. */
const tokenForms = (w: string): string[] => [w, `${w}s`, `${w}es`, ...(w.endsWith('s') ? [w.slice(0, -1)] : [])];
const mentions = (text: string, tokens: readonly string[]): boolean =>
  tokens.some((t) => tokenForms(t).some((f) => containsWholeWord(text, f)));
/** True when the context subject and the entity share a name token (plural-tolerant). */
const subjectMatchesEntity = (subject: string, entityTokens: readonly string[]): boolean =>
  nameTokens(subject).some((t) => tokenForms(t).some((f) => entityTokens.includes(f)));

export interface AnalysisValidationOptions {
  /** The illustration notes the analyst saw. Without them no entity may carry an `appearance`. */
  illustrationContext?: VisualContext | undefined;
}

function checkSlugFormat(out: Issues, path: string, s: string): boolean {
  if (s.length > ANALYSIS_LIMITS.maxSlugChars || !SLUG_RE.test(s)) {
    out.add(path, 'INVALID_SLUG', `Invalid slug "${show(s)}".`);
    return false;
  }
  return true;
}

/**
 * An entity `appearance` is supplemental: bounded safe text, a known source, and `confirmed` only
 * when a parent-confirmed illustration entry for this entity exists. It needs an illustration context.
 */
function checkAppearance(out: Issues, path: string, e: Obj, context: VisualContext | undefined): void {
  const a = e.appearance;
  if (!isObj(a)) {
    out.add(path, 'INVALID_TYPE', 'Expected an object.');
    return;
  }
  checkKeys(out, path, a, APPEARANCE_KEYS);
  if (!context) {
    out.add(path, 'UNKNOWN_FIELD', 'An appearance is only allowed when illustration context was provided.');
    return;
  }
  if ('text' in a) {
    const r = validateAppearanceText(a.text, VISUAL_CONTEXT_LIMITS.maxAppearanceChars);
    if (!r.ok) {
      out.add(`${path}.text`, r.reasons.includes('type') ? 'INVALID_TYPE' : r.reasons.includes('length') ? 'LIMIT_EXCEEDED' : 'INVALID_ENUM', `Appearance text is not acceptable (${r.reasons.join(', ')}).`);
    }
  }
  if ('source' in a && a.source !== 'illustration' && a.source !== 'parent') {
    out.add(`${path}.source`, 'INVALID_ENUM', `Invalid appearance source ${show(a.source)}.`);
  }
  if ('confirmed' in a && typeof a.confirmed !== 'boolean') out.add(`${path}.confirmed`, 'INVALID_TYPE', 'Expected a boolean.');
  const tokens = nameTokens(`${typeof e.label === 'string' ? e.label : ''} ${typeof e.slug === 'string' ? e.slug.replace(/-/g, ' ') : ''}`);
  const matches = context.entries.filter((c) => subjectMatchesEntity(c.subject, tokens));
  if (a.confirmed === true && !matches.some((c) => c.confirmed)) {
    out.add(`${path}.confirmed`, 'INVALID_ENUM', 'An appearance is confirmed only when the parent confirmed a matching illustration entry.');
  }
  if (matches.length === 0) {
    out.add(path, 'DANGLING_REFERENCE', 'No illustration entry describes this entity.');
  }
}

/**
 * Validates a parsed agent response against the schema, the Segmenter's sentences,
 * and the authoritative sentence text. Collects every issue; never throws and never
 * returns a partially accepted value.
 */
export function validateAgentOutput(
  raw: unknown,
  sentences: readonly SegmentedSentence[],
  options: AnalysisValidationOptions = {},
): { ok: true; output: AgentOutput } | { ok: false; issues: ValidationIssue[] } {
  const out = new Issues();
  const L = ANALYSIS_LIMITS;

  if (!isObj(raw)) {
    out.add('$', 'INVALID_TYPE', 'Agent output must be a JSON object.');
    return { ok: false, issues: out.list };
  }

  checkKeys(out, '$', raw, TOP_KEYS, TOP_OPTIONAL_KEYS);
  if ('schemaVersion' in raw && raw.schemaVersion !== AGENT_OUTPUT_SCHEMA_VERSION) {
    out.add(
      'schemaVersion',
      'SCHEMA_VERSION_MISMATCH',
      `Expected schemaVersion "${AGENT_OUTPUT_SCHEMA_VERSION}", got ${show(raw.schemaVersion)}.`,
    );
  }

  const authoritativeText = new Map<string, string>(sentences.map((s) => [s.id, s.text]));
  const context = options.illustrationContext && options.illustrationContext.entries.length > 0 ? options.illustrationContext : undefined;
  const fullText = sentences.map((s) => s.text).join(' ');

  // ---- Entities (first, so references can be resolved) ----
  const entitySlugs = new Set<string>();
  const entityList: Array<{ path: string; slug: string; obj: Obj }> = [];
  if ('entities' in raw && expectArray(out, 'entities', raw.entities)) {
    const entities = raw.entities;
    if (entities.length > L.maxEntities) {
      out.add('entities', 'LIMIT_EXCEEDED', `${entities.length} entities; the limit is ${L.maxEntities}.`);
    }
    const seen = new Set<string>();
    entities.forEach((e, i) => {
      const p = `entities[${i}]`;
      if (!isObj(e)) {
        out.add(p, 'INVALID_TYPE', 'Expected an object.');
        return;
      }
      checkKeys(out, p, e, ENTITY_KEYS, ENTITY_OPTIONAL_KEYS);
      if ('characterEligibility' in e) checkEligibility(out, `${p}.characterEligibility`, e.characterEligibility);
      if ('appearance' in e) checkAppearance(out, `${p}.appearance`, e, context);
      if ('slug' in e && expectString(out, `${p}.slug`, e.slug)) {
        checkSlugFormat(out, `${p}.slug`, e.slug);
        if (seen.has(e.slug)) {
          out.add(`${p}.slug`, 'DUPLICATE_ENTITY_SLUG', `Duplicate entity slug "${show(e.slug)}".`);
        }
        seen.add(e.slug);
        entitySlugs.add(e.slug);
        entityList.push({ path: p, slug: e.slug, obj: e });
      }
      if ('label' in e && expectString(out, `${p}.label`, e.label)) {
        checkMaxChars(out, `${p}.label`, e.label, L.maxLabelChars);
      }
      if ('visualDescription' in e && expectString(out, `${p}.visualDescription`, e.visualDescription)) {
        checkMaxChars(out, `${p}.visualDescription`, e.visualDescription, L.maxDescriptionChars);
      }
      if ('kind' in e && e.kind !== 'character' && e.kind !== 'object') {
        out.add(`${p}.kind`, 'INVALID_ENUM', `Invalid kind ${show(e.kind)}.`);
      }
      if ('descriptionSource' in e && e.descriptionSource !== 'text' && e.descriptionSource !== 'generic') {
        out.add(`${p}.descriptionSource`, 'INVALID_ENUM', `Invalid descriptionSource ${show(e.descriptionSource)}.`);
      }
    });
  }

  const checkSlugRef = (path: string, v: unknown): void => {
    if (!expectString(out, path, v)) return;
    if (!checkSlugFormat(out, path, v)) return;
    if (!entitySlugs.has(v)) out.add(path, 'DANGLING_REFERENCE', `No entity with slug "${show(v)}".`);
  };
  const checkSentenceRef = (path: string, v: unknown): void => {
    if (!expectString(out, path, v)) return;
    if (!authoritativeText.has(v)) out.add(path, 'DANGLING_REFERENCE', `No sentence with id "${show(v)}".`);
  };

  // ---- Sentences ----
  // slug -> sentence ids (as listed by the output) whose entitySlugs contain it
  const listedBy = new Map<string, string[]>();
  if ('sentences' in raw && expectArray(out, 'sentences', raw.sentences)) {
    const outSentences = raw.sentences;
    if (outSentences.length > L.maxSentences) {
      out.add('sentences', 'LIMIT_EXCEEDED', `${outSentences.length} sentences; the limit is ${L.maxSentences}.`);
    }
    if (outSentences.length !== sentences.length) {
      out.add(
        'sentences',
        'SENTENCE_MISMATCH',
        `Expected ${sentences.length} sentences, got ${outSentences.length}.`,
      );
    }
    const seenIds = new Set<string>();
    const seenActionIds = new Set<string>();
    outSentences.forEach((s, i) => {
      const p = `sentences[${i}]`;
      if (!isObj(s)) {
        out.add(p, 'INVALID_TYPE', 'Expected an object.');
        return;
      }
      checkKeys(out, p, s, SENTENCE_KEYS);

      const expected = sentences[i];
      let sid: string | undefined;
      if ('id' in s && expectString(out, `${p}.id`, s.id)) {
        sid = s.id;
        if (seenIds.has(s.id)) {
          out.add(`${p}.id`, 'DUPLICATE_SENTENCE_ID', `Duplicate sentence id "${show(s.id)}".`);
        }
        seenIds.add(s.id);
        if (expected && s.id !== expected.id) {
          out.add(`${p}.id`, 'SENTENCE_MISMATCH', `Expected id "${expected.id}", got "${show(s.id)}".`);
        }
      }
      if ('index' in s) {
        if (typeof s.index !== 'number' || !Number.isInteger(s.index)) {
          out.add(`${p}.index`, 'INVALID_TYPE', 'Expected an integer.');
        } else if (expected && s.index !== expected.index) {
          out.add(`${p}.index`, 'SENTENCE_MISMATCH', `Expected index ${expected.index}, got ${s.index}.`);
        }
      }

      if ('entitySlugs' in s && expectArray(out, `${p}.entitySlugs`, s.entitySlugs)) {
        s.entitySlugs.forEach((slug, j) => {
          checkSlugRef(`${p}.entitySlugs[${j}]`, slug);
          if (typeof slug === 'string' && sid !== undefined) {
            const l = listedBy.get(slug) ?? [];
            l.push(sid);
            listedBy.set(slug, l);
          }
        });
      }

      if ('actions' in s && expectArray(out, `${p}.actions`, s.actions)) {
        if (s.actions.length > L.maxActionsPerSentence) {
          out.add(
            `${p}.actions`,
            'LIMIT_EXCEEDED',
            `${s.actions.length} actions; the limit is ${L.maxActionsPerSentence}.`,
          );
        }
        s.actions.forEach((a, j) => {
          const ap = `${p}.actions[${j}]`;
          if (!isObj(a)) {
            out.add(ap, 'INVALID_TYPE', 'Expected an object.');
            return;
          }
          checkKeys(out, ap, a, ACTION_KEYS);
          if ('id' in a && expectString(out, `${ap}.id`, a.id)) {
            // A repeated id is reported as a duplicate only (its position is necessarily wrong too).
            if (seenActionIds.has(a.id)) {
              out.add(`${ap}.id`, 'DUPLICATE_ACTION_ID', `Duplicate action id "${show(a.id)}".`);
            } else if (sid !== undefined && a.id !== `${sid}-a${j + 1}`) {
              out.add(`${ap}.id`, 'INVALID_ACTION_ID', `Expected "${sid}-a${j + 1}", got "${show(a.id)}".`);
            } else if (sid === undefined && !/^.+-a[1-9][0-9]*$/.test(a.id)) {
              out.add(`${ap}.id`, 'INVALID_ACTION_ID', `Malformed action id "${show(a.id)}".`);
            }
            seenActionIds.add(a.id);
          }
          if ('verb' in a && expectString(out, `${ap}.verb`, a.verb)) {
            checkMaxChars(out, `${ap}.verb`, a.verb, L.maxLabelChars);
          }
          if ('description' in a && expectString(out, `${ap}.description`, a.description)) {
            checkMaxChars(out, `${ap}.description`, a.description, L.maxDescriptionChars);
          }
          for (const key of ['actorSlug', 'targetSlug'] as const) {
            if (key in a && a[key] !== null) checkSlugRef(`${ap}.${key}`, a[key]);
          }
        });
      }
    });
  }

  // ---- Entity cross-references (need sentence listing) ----
  for (const { path: p, slug, obj: e } of entityList) {
    if (context || 'appearance' in e) {
      const tokens = nameTokens(`${typeof e.label === 'string' ? e.label : ''} ${slug.replace(/-/g, ' ')}`);
      const named = Array.isArray(e.sentenceIds) && e.sentenceIds.length > 0 && mentions(fullText, tokens);
      const inContext = context?.entries.some((c) => subjectMatchesEntity(c.subject, tokens)) ?? false;
      if (!named && (inContext || 'appearance' in e)) {
        out.add(p, 'ENTITY_SENTENCE_INCONSISTENT', 'This entity is not named in the story text; illustration context cannot introduce entities.');
      }
    }
    let sentenceIds: string[] | undefined;
    if ('sentenceIds' in e && expectArray(out, `${p}.sentenceIds`, e.sentenceIds)) {
      const ids: string[] = [];
      let allStrings = true;
      e.sentenceIds.forEach((id, j) => {
        checkSentenceRef(`${p}.sentenceIds[${j}]`, id);
        if (typeof id === 'string') ids.push(id);
        else allStrings = false;
      });
      if (allStrings) sentenceIds = ids;
    }
    let first: string | undefined;
    if ('firstSentenceId' in e) {
      checkSentenceRef(`${p}.firstSentenceId`, e.firstSentenceId);
      if (typeof e.firstSentenceId === 'string') first = e.firstSentenceId;
    }
    if (sentenceIds) {
      if (first !== undefined && !sentenceIds.includes(first)) {
        out.add(`${p}.firstSentenceId`, 'FIRST_SENTENCE_NOT_MEMBER', 'firstSentenceId is not in sentenceIds.');
      }
      const expected = [...new Set(listedBy.get(slug) ?? [])].sort();
      const actual = [...sentenceIds].sort();
      if (expected.length !== actual.length || expected.some((id, k) => id !== actual[k])) {
        out.add(
          `${p}.sentenceIds`,
          'ENTITY_SENTENCE_INCONSISTENT',
          'sentenceIds must equal the sentences whose entitySlugs contain this entity.',
        );
      }
    }
  }

  // ---- Vocabulary ----
  if ('vocabulary' in raw && expectArray(out, 'vocabulary', raw.vocabulary)) {
    const vocab = raw.vocabulary;
    if (vocab.length > L.maxVocabulary) {
      out.add('vocabulary', 'LIMIT_EXCEEDED', `${vocab.length} entries; the limit is ${L.maxVocabulary}.`);
    }
    const seenWords = new Set<string>();
    vocab.forEach((v, i) => {
      const p = `vocabulary[${i}]`;
      if (!isObj(v)) {
        out.add(p, 'INVALID_TYPE', 'Expected an object.');
        return;
      }
      checkKeys(out, p, v, VOCAB_KEYS, VOCAB_OPTIONAL);
      if ('partOfSpeech' in v && !(PART_OF_SPEECH_VALUES as readonly unknown[]).includes(v.partOfSpeech)) {
        out.add(`${p}.partOfSpeech`, 'INVALID_ENUM', `partOfSpeech must be one of ${PART_OF_SPEECH_VALUES.join(', ')}.`);
      }
      if ('surfaceForm' in v) {
        if (expectString(out, `${p}.surfaceForm`, v.surfaceForm) && typeof v.word === 'string' && v.surfaceForm.toLowerCase() !== v.word.toLowerCase()) {
          out.add(`${p}.surfaceForm`, 'VOCAB_NOT_IN_TEXT', 'surfaceForm must equal word (the exact form used in the story).');
        }
      }
      let word: string | undefined;
      if ('word' in v && expectString(out, `${p}.word`, v.word)) {
        word = v.word;
        checkMaxChars(out, `${p}.word`, v.word, L.maxWordChars);
        const key = v.word.toLowerCase();
        if (seenWords.has(key)) {
          out.add(`${p}.word`, 'DUPLICATE_VOCAB_WORD', `Duplicate vocabulary word "${show(v.word)}".`);
        }
        seenWords.add(key);
      }
      if ('entitySlugs' in v && expectArray(out, `${p}.entitySlugs`, v.entitySlugs)) {
        v.entitySlugs.forEach((s, j) => checkSlugRef(`${p}.entitySlugs[${j}]`, s));
      }
      if ('sentenceIds' in v && expectArray(out, `${p}.sentenceIds`, v.sentenceIds)) {
        if (v.sentenceIds.length === 0) {
          out.add(`${p}.sentenceIds`, 'EMPTY_VOCAB_SENTENCE_IDS', 'A vocabulary entry must list at least one sentence id.');
        }
        v.sentenceIds.forEach((id, j) => {
          const ip = `${p}.sentenceIds[${j}]`;
          checkSentenceRef(ip, id);
          if (word !== undefined && typeof id === 'string') {
            const text = authoritativeText.get(id);
            if (text !== undefined && !containsWholeWord(text, word)) {
              out.add(ip, 'VOCAB_NOT_IN_TEXT', `"${show(word)}" does not occur as a whole word in sentence ${id}.`);
            }
          }
        });
      }
    });
  }

  // ---- Warnings ----
  if ('warnings' in raw && expectArray(out, 'warnings', raw.warnings)) {
    if (raw.warnings.length > L.maxWarnings) {
      out.add('warnings', 'LIMIT_EXCEEDED', `${raw.warnings.length} warnings; the limit is ${L.maxWarnings}.`);
    }
    raw.warnings.forEach((w, i) => {
      if (expectString(out, `warnings[${i}]`, w)) checkMaxChars(out, `warnings[${i}]`, w, L.maxWarningChars);
    });
  }

  // ---- Discoveries (optional) ----
  if ('discoveries' in raw) {
    validateDiscoveries(
      raw.discoveries,
      'discoveries',
      {
        entities: entityList.map(({ slug, obj }) => ({
          slug,
          label: typeof obj.label === 'string' ? obj.label : '',
          kind: typeof obj.kind === 'string' ? obj.kind : '',
        })),
        sentences: sentences.map((s) => ({ id: s.id, text: s.text })),
      },
      out.list,
    );
  }

  if (out.list.length > 0) return { ok: false, issues: out.list };
  const output = raw as unknown as AgentOutput;
  // One Word Discovery per page: an over-producing analyst is trimmed, not rejected.
  if ((output.discoveries?.length ?? 0) > DISCOVERY_CONFIG.maxPerPage) {
    return { ok: true, output: { ...output, discoveries: output.discoveries!.slice(0, DISCOVERY_CONFIG.maxPerPage) } };
  }
  return { ok: true, output };
}
