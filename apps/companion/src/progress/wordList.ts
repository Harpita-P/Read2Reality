// Pure model for the word-centric Vocabulary progress screen. Built from GET /api/progress/words.
// `source` is carried only so flashcards can load the right package; the UI never shows it.
import { TRACKED_SKILLS, type WordSkillStatus } from '@wonderpages/shared';
import type { ProgressWords, WordSkill } from '../api/client';
import { SKILL_LABELS, displayWord } from './grouping';

export const STATUS_TEXT = { mastered: 'Mastered', 'needs-practice': 'Needs Practice' } as const;

export interface WordCard { word: string; label: string; skills: WordSkill[]; wordType?: 'verb' | 'adjective' }

/** Practiced words only: unattempted pairs are dropped, a word left with no skills is hidden, one card per word. */
export function buildWordList(res: ProgressWords | null | undefined): WordCard[] {
  const byWord = new Map<string, WordCard>();
  for (const w of res?.words ?? []) {
    const skills = (w.skills ?? []).filter((s) => (s.status === 'mastered' || s.status === 'needs-practice') && s.skill in SKILL_LABELS);
    if (skills.length === 0) continue;
    const card = byWord.get(w.word) ?? { word: w.word, label: w.label?.trim() ? w.label : w.word, skills: [], ...(w.wordType ? { wordType: w.wordType } : {}) };
    for (const s of skills) if (!card.skills.some((x) => x.skill === s.skill)) card.skills.push(s);
    byWord.set(w.word, card);
  }
  return [...byWord.values()]
    .map((c) => ({ ...c, skills: c.skills.slice().sort((a, b) => TRACKED_SKILLS.indexOf(a.skill) - TRACKED_SKILLS.indexOf(b.skill)) }))
    .sort((a, b) => displayWord(a).localeCompare(displayWord(b)) || a.word.localeCompare(b.word));
}

export interface PracticePair { status: WordSkillStatus; source: WordSkill['source'] }

/** Every Needs Practice (word, skill) across all words, in display order. */
export function needsPracticePairs(list: readonly WordCard[]): PracticePair[] {
  return list.flatMap((c) =>
    c.skills
      .filter((s) => s.status === 'needs-practice')
      .map((s): PracticePair => ({
        source: s.source,
        status: { word: c.word, label: c.label, skill: s.skill, status: 'needs-practice', ...(s.detail ? { detail: s.detail } : {}), ...(s.lastPracticedAt ? { lastPracticedAt: s.lastPracticedAt } : {}) },
      })),
  );
}
