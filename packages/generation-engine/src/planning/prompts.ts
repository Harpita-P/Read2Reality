// Child-facing string templates. Every string a child sees or hears (other than sentence text) is
// built here from fixed templates; parameters are limited to entity labels, the target word, the
// structured hint fields and the activity id. Agent free text never reaches these functions.
// There is deliberately no template for sound or asset generation prompts: those are Agent-written
// and validated (see `validateGenerationPrompt`).
import type { ColorQuestionTemplate, SeeAndSpeakHint, SpatialRelation } from '@wonderpages/shared';
import { normalizeSpoken } from '@wonderpages/xr-behaviors';

/**
 * Independent-recall template text (Requirement 6.1). The validator uses this as the single source.
 * "Who" is used only for entities flagged `properName`; animals and objects get "What".
 */
export const INDEPENDENT_RECALL_PROMPTS = { common: 'What is this?', properName: 'Who is this?' } as const;

export const NONVERBAL_PROMPT = 'Can you tap the word that matches?';
export const HEAR_AND_FIND_PROMPT = 'Which of these makes this sound?';

/** An entity as it appears inside a child-facing sentence. */
export interface PromptEntity {
  label: string;
  properName: boolean;
}

/** "Lily" for a proper name; "the orange kitten" (lowercased common-noun label) otherwise. */
export function referToEntity(e: PromptEntity): string {
  return e.properName ? e.label : `the ${e.label.toLowerCase()}`;
}

/** Phrase inserted between the subjects and the reference. `give-to` has its own template. */
export const RELATION_PHRASE: Record<Exclude<SpatialRelation, 'give-to'>, string> = {
  near: 'near',
  beside: 'beside',
  inside: 'inside',
  on: 'on',
  under: 'under',
  above: 'above',
  below: 'below',
  'in-front-of': 'in front of',
  behind: 'behind',
};

export function independentRecallPrompt(properName: boolean): string {
  return properName ? INDEPENDENT_RECALL_PROMPTS.properName : INDEPENDENT_RECALL_PROMPTS.common;
}

export function hintPrompt(hint: SeeAndSpeakHint, word: string): string {
  if (hint.type === 'phonetic') {
    const first = Array.from(word)[0] ?? '';
    return `It starts with the letter ${first.toUpperCase()}.`;
  }
  return `It's a kind of ${hint.category}.${hint.soundId !== undefined ? ' Listen to the sound it makes.' : ''}`;
}

const VOWELS = new Set(['a', 'e', 'i', 'o', 'u']);

/**
 * A proper name is drilled by its label only when the target word is that name; otherwise (and for
 * every common noun) the target word is drilled with an article.
 */
export function guidedRepetitionPrompt(word: string, label: string, properName: boolean): string {
  if (properName && normalizeSpoken(word).join(' ') === normalizeSpoken(label).join(' ')) {
    return `This is ${label}. Can you say ${label}?`;
  }
  const article = VOWELS.has((Array.from(word)[0] ?? '').toLowerCase()) ? 'an' : 'a';
  return `This is ${article} ${word}. Can you say ${word}?`;
}

export function nonverbalPrompt(): string {
  return NONVERBAL_PROMPT;
}

/** 32-bit FNV-1a over UTF-16 code units. */
export function fnv1a32(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** mulberry32 PRNG; returns floats in [0, 1). */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Seeded Fisher-Yates shuffle. Returns a new array; the same inputs always give the same order. */
export function cardWordOrder(activityId: string, words: readonly string[]): string[] {
  const out = [...words];
  const rand = mulberry32(fnv1a32(activityId));
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    const tmp = out[i]!;
    out[i] = out[j]!;
    out[j] = tmp;
  }
  return out;
}

export function placementPrompt(subjects: readonly PromptEntity[], relation: SpatialRelation, reference: PromptEntity): string {
  const who = subjects.map(referToEntity).join(' and ');
  if (relation === 'give-to') return `Can you give ${who} to ${referToEntity(reference)}?`;
  return `Can you put ${who} ${RELATION_PHRASE[relation]} ${referToEntity(reference)}?`;
}

export function touchToHearPrompt(entity: PromptEntity): string {
  return `Touch ${referToEntity(entity)} to hear its sound.`;
}

/** Story comprehension question for a placement activity, e.g. "Where do the hens sleep?". */
export function placementQuestion(subjects: readonly PromptEntity[], verb: string): string {
  return `Where do ${subjects.map(referToEntity).join(' and ')} ${verb}?`;
}

export function hearAndFindPrompt(): string {
  return HEAR_AND_FIND_PROMPT;
}

/**
 * Names the word the letter tiles spell (not the entity label, which may differ:
 * the "orange kitten" entity can be the target of the word CAT). Proper names keep
 * their capitalised label when the word is that name.
 */
export function wordBuildingPrompt(word: string, entity: PromptEntity): string {
  const spelled = entity.properName && word.toLowerCase() === entity.label.toLowerCase() ? entity.label : word.toLowerCase();
  return `Can you spell ${spelled}?`;
}

export const pluralOf = (noun: string): string =>
  /(?:s|x|z|ch|sh)$/.test(noun) ? `${noun}es` : /[^aeiou]y$/.test(noun) ? `${noun.slice(0, -1)}ies` : `${noun}s`;

/**
 * Color & Paint question. `noun` is the lowercase head noun of the entity (never the whole label,
 * which may contain the answer, e.g. "Little Black Bats"). The agent picks only the fixed frame.
 *   what-color   -> "What color is the bat?" / "What color are the bats?"
 *   recall-color -> "Think about the bat you saw. What color was it?" / "... the bats you saw. What color were they?"
 */
export function colorQuestion(template: ColorQuestionTemplate, noun: string, plural: boolean): string {
  const n = plural ? pluralOf(noun) : noun;
  if (template === 'recall-color') {
    return plural
      ? `Think about the ${n} you saw. What color were they?`
      : `Think about the ${n} you saw. What color was it?`;
  }
  return plural ? `What color are the ${n}?` : `What color is the ${n}?`;
}

const lastToken = (text: string): string => text.toLowerCase().split(/[^\p{L}']+/u).filter(Boolean).pop() ?? '';

/**
 * Head noun of an entity for Color & Paint wording. Uses the slug's last word as the singular and
 * the label's last word to detect a plural label ("Little Black Bats" -> bat, plural).
 */
export function colorEntityNoun(label: string, slug: string, instanceCount: number): { singular: string; plural: boolean } {
  const slugHead = slug.split('-').pop() ?? slug;
  const labelHead = lastToken(label);
  if (labelHead !== '' && labelHead !== slugHead && labelHead === pluralOf(slugHead)) return { singular: slugHead, plural: true };
  return { singular: labelHead || slugHead, plural: instanceCount > 1 };
}

/** Singular and plural word forms that name an entity in story text (for grounding checks). */
export function entityNameForms(label: string, slug: string, vocabWords: readonly string[]): Set<string> {
  const forms = new Set<string>();
  for (const base of [lastToken(label), slug.split('-').pop() ?? slug, ...vocabWords.map(lastToken)]) {
    if (base === '') continue;
    forms.add(base);
    forms.add(pluralOf(base));
    if (base.endsWith('s')) forms.add(base.slice(0, -1));
  }
  return forms;
}
