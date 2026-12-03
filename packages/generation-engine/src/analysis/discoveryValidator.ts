// Deterministic screen for analyst discoveries. No LLM, no network.
//
// Facts are model-generated and NOT externally verified. This validator screens form and phrasing
// only: count, distinctness, length, repetition of the story, unhedged generalisations and banned
// terms. It cannot judge whether a fact is true or age-appropriate beyond the word list, and the
// generalisation check is a word heuristic (it flags "all", "every", "always", "never" without a
// hedge word and without the agent's `qualifier` flag; it does not verify that flag).
import {
  DISCOVERY_CONFIG as C,
  type AnalysisDiscovery,
  type DiscoveryIssueCode,
  type ValidationIssue,
  type ValidationIssueCode,
} from '@wonderpages/shared';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

const DISCOVERY_KEYS = ['word', 'entityRef', 'facts'] as const;
const FACT_KEYS = ['text', 'visualConcept', 'qualifier', 'source'] as const;
const CONCEPT_KEYS = ['name', 'description'] as const;

export interface DiscoveryContext {
  entities: ReadonlyArray<{ slug: string; label: string; kind: string }>;
  sentences: ReadonlyArray<{ id: string; text: string }>;
}

const show = (v: unknown): string => {
  const s = typeof v === 'string' ? v : JSON.stringify(v) ?? String(v);
  return s.length > 40 ? `${s.slice(0, 40)}...` : s;
};

const words = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

const STOP = new Set<string>(C.stopWords);
const BANNED = new Set<string>(C.bannedTerms);
const HEDGES = new Set<string>(C.hedgeWords);
const ABSOLUTES = new Set<string>(C.absoluteWords);

/** Lowercase content tokens with a light plural strip, so "bats" and "bat" compare equal. */
export function contentTokens(text: string): Set<string> {
  const out = new Set<string>();
  for (const w of words(text)) {
    if (STOP.has(w)) continue;
    out.add(w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w);
  }
  return out;
}

/** Jaccard overlap and containment (share of `fact` tokens present) of a fact against one sentence. */
export function tokenOverlap(fact: string, sentence: string): { jaccard: number; containment: number; tokens: number } {
  const a = contentTokens(fact);
  const b = contentTokens(sentence);
  if (a.size === 0) return { jaccard: 0, containment: 0, tokens: 0 };
  let shared = 0;
  for (const t of a) if (b.has(t)) shared++;
  const union = a.size + b.size - shared;
  return { jaccard: union === 0 ? 0 : shared / union, containment: shared / a.size, tokens: a.size };
}

/** True for an unhedged absolute generalisation ("All X...", "every X", "X always", "X never"). */
export function isUnhedgedGeneralisation(text: string): boolean {
  const w = words(text);
  if (w.some((t) => HEDGES.has(t))) return false;
  if (w.length > 0 && (w[0] === 'all' || w[0] === 'every')) return true;
  return w.some((t) => t !== 'all' && ABSOLUTES.has(t));
}

export const normalizeFact = (text: string): string => words(text).join(' ');

const bannedIn = (text: string): string | undefined => words(text).find((t) => BANNED.has(t));

/**
 * Heuristic for a named character such as "Lily": the capitalised label occurs as a whole word
 * mid-sentence, or only ever occurs capitalised (never in lower case). Animals and objects are
 * normally written in lower case somewhere in the story, so they stay eligible. Limitation: an
 * animal mentioned only at the start of sentences is treated as named.
 */
function namedInText(label: string, texts: readonly string[]): boolean {
  if (label === '' || !/^\p{Lu}/u.test(label)) return false;
  const esc = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(?<![\\p{L}\\p{N}_])${esc}(?![\\p{L}\\p{N}_])`, 'gu');
  const reLower = new RegExp(`(?<![\\p{L}\\p{N}_])${esc.toLowerCase()}(?![\\p{L}\\p{N}_])`, 'u');
  let capitalised = false;
  for (const t of texts) {
    for (const m of t.matchAll(re)) {
      if ((m.index ?? 0) > 0) return true;
      capitalised = true;
    }
  }
  return capitalised && !texts.some((t) => reLower.test(t));
}

/**
 * Validates an optional `discoveries` value. Appends every issue to `issues`; returns the typed
 * value only when this call added none.
 */
export function validateDiscoveries(
  raw: unknown,
  path: string,
  ctx: DiscoveryContext,
  issues: ValidationIssue[],
): AnalysisDiscovery[] | undefined {
  const before = issues.length;
  const add = (p: string, code: ValidationIssueCode | DiscoveryIssueCode, message: string): void => {
    issues.push({ path: p, code: code as ValidationIssueCode, message });
  };
  const checkKeys = (p: string, obj: Obj, keys: readonly string[]): void => {
    for (const k of keys) if (!(k in obj)) add(`${p}.${k}`, 'MISSING_FIELD', `Missing required field "${k}".`);
    for (const k of Object.keys(obj)) if (!keys.includes(k)) add(`${p}.${show(k)}`, 'UNKNOWN_FIELD', `Unknown field "${show(k)}".`);
  };

  if (!Array.isArray(raw)) {
    add(path, 'INVALID_TYPE', 'Expected an array.');
    return undefined;
  }
  // Over-production is trimmed deterministically (the first `maxPerPage` entries are kept), not rejected.
  const list: unknown[] = raw.length > C.maxPerPage ? raw.slice(0, C.maxPerPage) : raw;
  const entityBySlug = new Map(ctx.entities.map((e) => [e.slug, e]));
  const seenRefs = new Set<string>();

  list.forEach((d, i) => {
    const p = `${path}[${i}]`;
    if (!isObj(d)) {
      add(p, 'INVALID_TYPE', 'Expected an object.');
      return;
    }
    checkKeys(p, d, DISCOVERY_KEYS);

    if ('word' in d) {
      if (typeof d.word !== 'string' || d.word.trim() === '') {
        add(`${p}.word`, 'INVALID_TYPE', 'Expected a non-empty string.');
      } else {
        if (d.word.length > C.maxWordChars) add(`${p}.word`, 'LIMIT_EXCEEDED', `Word exceeds ${C.maxWordChars} characters.`);
        const b = bannedIn(d.word);
        if (b) add(`${p}.word`, 'DISCOVERY_BANNED_TERM', `Word contains the banned term "${b}".`);
      }
    }

    if ('entityRef' in d) {
      if (typeof d.entityRef !== 'string') {
        add(`${p}.entityRef`, 'INVALID_TYPE', 'Expected a string.');
      } else {
        const e = entityBySlug.get(d.entityRef);
        if (!e) {
          add(`${p}.entityRef`, 'DISCOVERY_ENTITY_INVALID', `No story entity with slug "${show(d.entityRef)}".`);
        } else {
          if (seenRefs.has(d.entityRef)) {
            add(`${p}.entityRef`, 'DUPLICATE_ENTITY_SLUG', `Entity "${show(d.entityRef)}" already has a discovery.`);
          }
          seenRefs.add(d.entityRef);
          // A character the story names (capitalised, not at the start of a sentence) is a fictional
          // character, not a discoverable noun. Animals are common nouns and stay eligible.
          if (e.kind === 'character' && namedInText(e.label, ctx.sentences.map((s) => s.text))) {
            add(`${p}.entityRef`, 'DISCOVERY_ENTITY_INVALID', `"${show(e.label)}" is a named character.`);
          }
        }
      }
    }

    if (!('facts' in d)) return;
    if (!Array.isArray(d.facts)) {
      add(`${p}.facts`, 'INVALID_TYPE', 'Expected an array.');
      return;
    }
    if (d.facts.length !== C.factsPerDiscovery) {
      add(`${p}.facts`, 'DISCOVERY_FACT_COUNT', `Expected exactly ${C.factsPerDiscovery} facts, got ${d.facts.length}.`);
    }
    const seenFacts = new Set<string>();
    d.facts.forEach((f, j) => {
      const fp = `${p}.facts[${j}]`;
      if (!isObj(f)) {
        add(fp, 'INVALID_TYPE', 'Expected an object.');
        return;
      }
      checkKeys(fp, f, FACT_KEYS);
      if ('qualifier' in f && typeof f.qualifier !== 'boolean') add(`${fp}.qualifier`, 'INVALID_TYPE', 'Expected a boolean.');
      if ('source' in f && f.source !== 'supplemental') {
        add(`${fp}.source`, 'INVALID_ENUM', 'Facts must have source "supplemental".');
      }

      if ('visualConcept' in f) {
        const vp = `${fp}.visualConcept`;
        const vc = f.visualConcept;
        if (!isObj(vc)) {
          add(vp, 'INVALID_TYPE', 'Expected an object.');
        } else {
          checkKeys(vp, vc, CONCEPT_KEYS);
          const lim = { name: C.maxConceptNameChars, description: C.maxConceptDescriptionChars } as const;
          for (const k of CONCEPT_KEYS) {
            if (!(k in vc)) continue;
            const v = vc[k];
            if (typeof v !== 'string') add(`${vp}.${k}`, 'INVALID_TYPE', 'Expected a string.');
            else if (v.trim() === '') add(`${vp}.${k}`, 'DISCOVERY_VISUAL_INVALID', 'The visual concept must not be empty.');
            else if (v.length > lim[k]) add(`${vp}.${k}`, 'LIMIT_EXCEEDED', `Exceeds ${lim[k]} characters.`);
            else {
              const b = bannedIn(v);
              if (b) add(`${vp}.${k}`, 'DISCOVERY_BANNED_TERM', `Contains the banned term "${b}".`);
            }
          }
        }
      }

      if (!('text' in f)) return;
      const tp = `${fp}.text`;
      if (typeof f.text !== 'string' || f.text.trim() === '') {
        add(tp, 'INVALID_TYPE', 'Expected a non-empty string.');
        return;
      }
      const text = f.text;
      const wordCount = text.trim().split(/\s+/).length;
      if (wordCount > C.maxFactWords || text.length > C.maxFactChars) {
        add(tp, 'DISCOVERY_FACT_LENGTH', `Fact has ${wordCount} words; the limit is ${C.maxFactWords} words.`);
      }
      const norm = normalizeFact(text);
      if (seenFacts.has(norm)) add(tp, 'DISCOVERY_FACT_DUPLICATE', 'Duplicate fact.');
      seenFacts.add(norm);

      const worst = ctx.sentences.reduce<{ id: string; jaccard: number; containment: number; tokens: number } | undefined>(
        (acc, s) => {
          const o = tokenOverlap(text, s.text);
          const bad = o.jaccard > C.maxOverlapRatio || (o.tokens >= C.minTokensForContainment && o.containment > C.maxContainmentRatio);
          return bad && (!acc || o.jaccard > acc.jaccard) ? { id: s.id, ...o } : acc;
        },
        undefined,
      );
      if (worst) add(tp, 'DISCOVERY_FACT_OVERLAP', `Fact repeats sentence ${worst.id} (overlap ${worst.jaccard.toFixed(2)}).`);

      const banned = bannedIn(text);
      if (banned) add(tp, 'DISCOVERY_BANNED_TERM', `Fact contains the banned term "${banned}".`);

      if (f.qualifier !== true && isUnhedgedGeneralisation(text)) {
        add(tp, 'DISCOVERY_FACT_GENERALISATION', 'Unhedged generalisation; add a hedge word (some, many, most, usually, often) or set qualifier.');
      }
    });
  });

  return issues.length === before ? (list as unknown as AnalysisDiscovery[]) : undefined;
}
