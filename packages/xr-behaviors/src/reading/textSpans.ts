// Pure text-span matching for Read & Explore. No Three.js, no IWSDK, no DOM: the same code serves
// the Quest runtime and a later phone AR app.
//
// A span is a half-open character range [start, end) over the ORIGINAL sentence text. Matching
// never rewrites the text, so capitalisation, punctuation and spacing are preserved for display.

export interface TextSpan {
  /** Inclusive UTF-16 index into the original text. */
  start: number;
  /** Exclusive UTF-16 index into the original text. */
  end: number;
}

export interface LabeledEntity {
  slug: string;
  label: string;
}

const IRREGULAR_PLURALS: ReadonlyArray<readonly [string, string]> = [
  ['man', 'men'],
  ['woman', 'women'],
  ['child', 'children'],
  ['person', 'people'],
  ['mouse', 'mice'],
  ['goose', 'geese'],
  ['foot', 'feet'],
  ['tooth', 'teeth'],
  ['ox', 'oxen'],
  ['sheep', 'sheep'],
  ['fish', 'fish'],
  ['deer', 'deer'],
];

const SIBILANT_END = /(s|x|z|ch|sh)$/;
const CONSONANT_Y_END = /[^aeiou]y$/;

/** Simple English singular and plural forms of one lowercase word, including the word itself. */
export function wordForms(word: string): string[] {
  const w = word.toLowerCase();
  const forms = new Set<string>([w]);
  if (w.length < 2) return [...forms];

  for (const [singular, plural] of IRREGULAR_PLURALS) {
    if (w === singular || w === plural) {
      forms.add(singular);
      forms.add(plural);
    }
  }

  // Plural -> singular.
  if (w.endsWith('ies') && w.length > 4) forms.add(`${w.slice(0, -3)}y`);
  if (w.endsWith('ves') && w.length > 4) {
    forms.add(`${w.slice(0, -3)}f`);
    forms.add(`${w.slice(0, -3)}fe`);
  }
  if (w.endsWith('es') && w.length > 3) forms.add(w.slice(0, -2));
  if (w.endsWith('s') && !w.endsWith('ss') && w.length > 2) forms.add(w.slice(0, -1));

  // Singular -> plural.
  if (CONSONANT_Y_END.test(w)) forms.add(`${w.slice(0, -1)}ies`);
  else if (SIBILANT_END.test(w) || w.endsWith('o')) {
    forms.add(`${w}es`);
    if (w.endsWith('o')) forms.add(`${w}s`);
  } else forms.add(`${w}s`);
  if (w.endsWith('f')) forms.add(`${w.slice(0, -1)}ves`);
  if (w.endsWith('fe')) forms.add(`${w.slice(0, -2)}ves`);
  return [...forms];
}

const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const WORD_CHAR = '\\p{L}\\p{N}';

/**
 * Finds the first match of any of `phrases` (case-insensitive, on word boundaries) in `text`.
 * Multi-word phrases match across any run of whitespace. Earlier phrases win over later ones,
 * so pass the most specific phrase first. The last word of each phrase also matches its
 * singular and plural forms. Returns a range over the original text.
 */
export function findPhraseSpan(text: string, phrases: readonly string[]): TextSpan | undefined {
  for (const phrase of phrases) {
    const words = phrase.split(/[\s-]+/).filter((w) => w.length > 0);
    if (words.length === 0) continue;
    const head = words.slice(0, -1).map(escapeRegExp);
    const lastForms = wordForms(words[words.length - 1]!).map(escapeRegExp);
    const lastGroup = lastForms.length === 1 ? lastForms[0]! : `(?:${lastForms.sort((a, b) => b.length - a.length).join('|')})`;
    const body = [...head, lastGroup].join('[\\s-]+');
    const re = new RegExp(`(?<![${WORD_CHAR}])${body}(?![${WORD_CHAR}])`, 'iu');
    const m = re.exec(text);
    if (m) return { start: m.index, end: m.index + m[0].length };
  }
  return undefined;
}

/**
 * Search phrases for an entity, most specific first: the full label, the slug as words, then the
 * last word of each (the head noun, e.g. "Little Black Bats" -> "Bats").
 */
export function entityPhrases(entity: LabeledEntity): string[] {
  const label = entity.label.trim();
  const slug = entity.slug.replace(/[-_]+/g, ' ').trim();
  const out: string[] = [];
  const push = (p: string | undefined): void => {
    if (p && !out.includes(p)) out.push(p);
  };
  push(label);
  push(slug);
  push(label.split(/\s+/).pop());
  push(slug.split(/\s+/).pop());
  return out;
}

/** The span of `text` that names the entity, or undefined when the sentence does not mention it. */
export function findEntitySpan(text: string, entity: LabeledEntity): TextSpan | undefined {
  return findPhraseSpan(text, entityPhrases(entity));
}

/** Entity slug to the span that names it. Entities the text does not mention are left out. */
export function mapEntitySpans(text: string, entities: readonly LabeledEntity[]): Map<string, TextSpan> {
  const out = new Map<string, TextSpan>();
  for (const e of entities) {
    if (out.has(e.slug)) continue;
    const span = findEntitySpan(text, e);
    if (span) out.set(e.slug, span);
  }
  return out;
}
