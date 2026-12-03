// Small display helpers shared by the dashboard and the flashcards. No React, no I/O.
import type { TrackedSkill, WordSkillStatus } from '@wonderpages/shared';
export const SKILL_LABELS: Record<TrackedSkill, string> = {
  spelling: 'Spelling',
  'auditory-semantic': 'Auditory-Semantic Association',
  'color-recognition': 'Color Recognition',
  'spatial-understanding': 'Spatial Understanding',
};
/** The vocabulary word itself (not the plan's entity label), first character capitalised. */
export const displayWord = (s: Pick<WordSkillStatus, 'word'>): string => s.word.charAt(0).toUpperCase() + s.word.slice(1);
