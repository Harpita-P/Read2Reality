// Pure flashcard builder (Spec 9). Turns one Needs Practice row plus the page's package into a card model.
// Reuses existing assets only. A missing character sound is never replaced by narration or any other audio.
import type { ExperiencePackage, WordSkillStatus } from '@wonderpages/shared';
import { logicalPath, type PreviewRef } from '../ready/summary';
import { displayWord } from './grouping';
export type FlashcardPackage = Pick<ExperiencePackage, 'bookId' | 'pageId' | 'plan' | 'assets' | 'sounds'>;
export interface CardModel { label: string; model?: PreviewRef }
export type FlashcardAnswer =
  | { kind: 'letters'; letters: string[] }
  | { kind: 'word'; text: string }
  | { kind: 'color'; name: string }
  | { kind: 'relation'; text: string };
export interface Flashcard {
  skill: WordSkillStatus['skill'];
  word: string;
  label: string;
  prompt: string;
  /** Spelling of an extra verb/adjective word: the story sentence with the word blanked. */
  cue?: string;
  wordType?: 'verb' | 'adjective';
  answer: FlashcardAnswer;
  media: {
    models: CardModel[];
    /** Models are on the question side (true) or only shown with the answer (false). */
    modelsOnFront: boolean;
    /** Auditory-Semantic only. `audio` is the word's own sound effect, absent when there is none. */
    sound?: { audio?: PreviewRef };
  };
}
const humanize = (s: string): string => s.replace(/-/g, ' ');
export function buildFlashcard(pkg: FlashcardPackage, status: WordSkillStatus): Flashcard | undefined {
  if (status.status !== 'needs-practice') return undefined;
  const { plan } = pkg;
  const ref = (url: string | undefined): PreviewRef | undefined => {
    const path = url ? logicalPath(url, pkg.bookId, pkg.pageId) : undefined;
    return path ? { path } : undefined;
  };
  const labels = new Map<string, string>();
  for (const s of plan.sentences) for (const e of s.entities) if (!labels.has(e.slug)) labels.set(e.slug, e.label);
  const modelOf = (slug: string): CardModel => {
    const req = plan.assetRequirements.find((r) => r.entitySlugs.includes(slug));
    const model = ref(req ? pkg.assets[req.assetId]?.url : undefined);
    return { label: labels.get(slug) ?? humanize(slug), ...(model ? { model } : {}) };
  };
  const activities = plan.sentences.flatMap((s) => s.activities);
  const word = status.word;
  const label = displayWord(status);
  const base = { skill: status.skill, word, label };
  switch (status.skill) {
    case 'spelling': {
      const act = activities.find((a) => a.category === 'word-building' && a.letterSequence.letters.toLowerCase() === word);
      const letters = (act && act.category === 'word-building' ? act.letterSequence.letters : word).toUpperCase().split('');
      const wb = act && act.category === 'word-building' ? act : undefined;
      return {
        ...base, prompt: 'Can you spell this word?', ...(wb?.cue ? { cue: wb.cue } : {}), ...(wb?.wordType ? { wordType: wb.wordType } : {}),
        answer: { kind: 'letters', letters },
        // No entity (text-only extra word): no model, the card shows the sentence cue instead.
        media: { models: wb?.entitySlug ? [modelOf(wb.entitySlug)] : [], modelsOnFront: true },
      };
    }
    case 'auditory-semantic': {
      const act = activities.find((a) => a.category === 'sound-association' && a.entitySlug === word);
      const audio = act && act.category === 'sound-association' ? ref(pkg.sounds[act.soundId]?.url) : undefined;
      return {
        ...base, prompt: 'Which one makes this sound?', answer: { kind: 'word', text: label },
        media: { models: [modelOf(word)], modelsOnFront: false, sound: audio ? { audio } : {} },
      };
    }
    case 'color-recognition': {
      const act = activities.find((a) => a.category === 'color-and-paint' && a.entitySlug === word);
      const name = status.detail ?? (act && act.category === 'color-and-paint' ? act.correctColor : '');
      return { ...base, prompt: 'What colour is it?', answer: { kind: 'color', name }, media: { models: [modelOf(word)], modelsOnFront: true } };
    }
    case 'spatial-understanding': {
      const act = activities.find((a) => a.category === 'spatial-placement' && a.subjectSlugs.includes(word));
      const spatial = act && act.category === 'spatial-placement' ? act : undefined;
      const text = status.detail ?? (spatial ? `${humanize(spatial.relation)} ${humanize(spatial.referenceSlug)}` : '');
      return {
        ...base, prompt: 'Where does it go?', answer: { kind: 'relation', text },
        media: { models: [modelOf(word), ...(spatial ? [modelOf(spatial.referenceSlug)] : [])], modelsOnFront: true },
      };
    }
  }
}
export function buildDeck(pkg: FlashcardPackage, statuses: readonly WordSkillStatus[]): Flashcard[] {
  return statuses.map((s) => buildFlashcard(pkg, s)).filter((c): c is Flashcard => c !== undefined);
}
