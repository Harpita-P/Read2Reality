// Vocabulary expansion: extra action (verb) and descriptive (adjective) words for the existing 3D Word
// Building activity. Deterministic and pure; the Storybook Analyst only tags words (`partOfSpeech`), and
// this module owns every filter and cap. Nothing here requests a model, animation or sound: an extra word
// reuses a story entity's existing model (when one is relevant) plus a sentence cue, or is text-only.
import { PAGE_EXTRA_LIMITS as L, type StorybookAnalysis } from '@wonderpages/shared';
import { normalizeWord } from './wordBuilding';
/** Function and very common words that are never spelling targets, even if tagged as a verb or adjective. */
export const FUNCTION_WORDS: ReadonlySet<string> = new Set([
  'the', 'and', 'but', 'for', 'nor', 'yet', 'its', 'not', 'are', 'was', 'were', 'been', 'being', 'has', 'have', 'had', 'having',
  'does', 'did', 'done', 'can', 'could', 'will', 'would', 'shall', 'should', 'may', 'might', 'must', 'get', 'got', 'gets',
  'very', 'too', 'also', 'just', 'some', 'any', 'all', 'each', 'every', 'more', 'most', 'much', 'many', 'other', 'another',
  'such', 'own', 'same', 'few', 'less', 'least', 'one', 'two', 'three', 'this', 'that', 'these', 'those', 'there', 'then',
  'than', 'with', 'from', 'into', 'onto', 'upon', 'over', 'under', 'about', 'after', 'before', 'who', 'whom', 'what', 'when',
  'where', 'why', 'how', 'which', 'let', 'lets', 'say', 'said', 'put', 'make', 'made', 'went', 'come', 'came',
]);
export interface ExtraWord {
  /** Lowercase surface form as used in the story: the spelling target and vocabulary word key. */
  word: string;
  wordType: 'verb' | 'adjective';
  /** A visible story entity whose existing model is reused; absent means a text-only cue. */
  entitySlug?: string;
  /** The sentence with the word blanked. */
  cue: string;
}
export interface ExtraWordSentence {
  sentenceId: string;
  visibleEntitySlugs: readonly string[];
}
export interface ExtraWordInput {
  analysis: Pick<StorybookAnalysis, 'sentences' | 'entities' | 'vocabulary'>;
  sentences: readonly ExtraWordSentence[];
  /** Lowercase letters of the noun spellings already planned (they count toward the page cap and are not repeated). */
  existingWords: readonly string[];
  /** Entity slugs that have a story model (an asset requirement visible somewhere). */
  slugsWithModel: ReadonlySet<string>;
}
const BOUNDARY = (w: string): RegExp => new RegExp(`(?<![\\p{L}\\p{N}'\u2019])${w}(?![\\p{L}\\p{N}'\u2019])`, 'giu');
/** The sentence with every whole-word occurrence of `word` replaced by a blank; undefined when it does not occur. */
export function blankWord(text: string, word: string): string | undefined {
  if (!/^[a-z]+$/i.test(word)) return undefined;
  const re = BOUNDARY(word);
  if (!re.test(text)) return undefined;
  return text.replace(BOUNDARY(word), '____');
}
const commonPrefix = (a: string, b: string): number => {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return i;
};
/** Up to `extraWordsPerSentence` words per sentence and `spellingPerPage` spellings per page in total, in sentence order. */
export function planExtraWords(input: ExtraWordInput): Map<string, ExtraWord[]> {
  const { analysis, sentences } = input;
  const out = new Map<string, ExtraWord[]>();
  const taken = new Set(input.existingWords.map((w) => w.toLowerCase()));
  let room = L.spellingPerPage - input.existingWords.length;
  if (room <= 0) return out;
  const entityNames = new Set(analysis.entities.flatMap((e) => [e.slug, e.label.toLowerCase()]));
  const candidates = analysis.vocabulary.filter(
    (v) => (v.partOfSpeech === 'verb' || v.partOfSpeech === 'adjective') && typeof v.word === 'string',
  );
  const sentenceById = new Map(analysis.sentences.map((s) => [s.id, s]));
  for (const sen of sentences) {
    if (room <= 0) break;
    const analyzed = sentenceById.get(sen.sentenceId);
    if (!analyzed) continue;
    const visible = new Set(sen.visibleEntitySlugs);
    const modelled = [...sen.visibleEntitySlugs].filter((slug) => input.slugsWithModel.has(slug));
    const found: Array<{ at: number; word: string; type: 'verb' | 'adjective'; entry: (typeof candidates)[number]; cue: string }> = [];
    for (const v of candidates) {
      if (!v.sentenceIds.includes(sen.sentenceId)) continue;
      const word = (v.surfaceForm ?? v.word).trim().toLowerCase();
      if (taken.has(word) || FUNCTION_WORDS.has(word) || entityNames.has(word)) continue;
      const n = normalizeWord(word);
      if (!n.ok || word.length < L.extraWordLetters.min || word.length > L.extraWordLetters.max) continue;
      const cue = blankWord(analyzed.text, word);
      if (cue === undefined) continue;
      // A word is planned in the first sentence that holds it (page-wide uniqueness is enforced by `taken`).
      found.push({ at: analyzed.text.toLowerCase().search(BOUNDARY(word)), word, type: v.partOfSpeech as 'verb' | 'adjective', entry: v, cue });
    }
    found.sort((a, b) => a.at - b.at || a.word.localeCompare(b.word));
    for (const f of found) {
      if (room <= 0 || (out.get(sen.sentenceId)?.length ?? 0) >= L.extraWordsPerSentence) break;
      const related = f.entry.entitySlugs.find((s) => visible.has(s) && input.slugsWithModel.has(s));
      const acted = analyzed.actions.find((a) => {
        const verb = a.verb.toLowerCase();
        return f.type === 'verb' && (f.word.startsWith(verb) || verb.startsWith(f.word) || commonPrefix(f.word, verb) >= Math.max(3, verb.length - 2));
      });
      const actor = [acted?.actorSlug, acted?.targetSlug].find((s): s is string => !!s && visible.has(s) && input.slugsWithModel.has(s));
      const entitySlug = related ?? actor ?? (modelled.length === 1 ? modelled[0] : undefined);
      taken.add(f.word);
      room--;
      const list = out.get(sen.sentenceId) ?? [];
      list.push({ word: f.word, wordType: f.type, ...(entitySlug ? { entitySlug } : {}), cue: f.cue });
      out.set(sen.sentenceId, list);
    }
  }
  return out;
}
