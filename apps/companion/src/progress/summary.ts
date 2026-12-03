// Pure dashboard numbers for the Learning Dashboard. Built from the word list (practiced pairs only); no React, no I/O.
// Denominator everywhere is distinct practiced (word, skill) pairs, never attempts.
import { TRACKED_SKILLS, type TrackedSkill } from '@wonderpages/shared';
import { displayWord } from './grouping';
import type { WordCard } from './wordList';

/** Short skill names used on the dashboard (flashcards keep the long labels). */
export const DASH_LABELS: Record<TrackedSkill, string> = {
  spelling: 'Spelling',
  'auditory-semantic': 'Auditory Association',
  'color-recognition': 'Color Recognition',
  'spatial-understanding': 'Spatial Understanding',
};
/** Skill colours. Deliberately unlike the green (mastered) and amber (needs practice) status colours. */
export const SKILL_COLORS: Record<TrackedSkill, string> = {
  spelling: '#3b6fd4',
  'auditory-semantic': '#7b5ea7',
  'color-recognition': '#c2549b',
  'spatial-understanding': '#5b6b7a',
};
/** Below this many practiced pairs the insights are labelled as early results. */
export const EARLY_RESULTS_PAIRS = 8;

export interface Overview { words: number; mastered: number; needsPractice: number; pairs: number }
export interface SkillShare { skill: TrackedSkill; count: number; pct: number }
export interface SkillMastery { skill: TrackedSkill; mastered: number; needsPractice: number; total: number; /** null when unattempted */ pct: number | null }

const pairsOf = (list: readonly WordCard[]) => list.flatMap((w) => w.skills.map((s) => ({ w, s })));

export function overview(list: readonly WordCard[]): Overview {
  const all = pairsOf(list);
  const mastered = all.filter((p) => p.s.status === 'mastered').length;
  return { words: list.length, mastered, needsPractice: all.length - mastered, pairs: all.length };
}

/** Largest-remainder rounding: integer percentages that always total 100 (all zeros when there is nothing). */
export function percentages(counts: readonly number[]): number[] {
  const total = counts.reduce((a, b) => a + b, 0);
  if (total === 0) return counts.map(() => 0);
  const raw = counts.map((c) => (c / total) * 100);
  const out = raw.map(Math.floor);
  let left = 100 - out.reduce((a, b) => a + b, 0);
  const order = raw.map((r, i) => ({ i, rem: r - Math.floor(r) })).sort((a, b) => b.rem - a.rem || a.i - b.i);
  for (const { i } of order) { if (left <= 0) break; out[i]!++; left--; }
  return out;
}

/** All four skills, in fixed order, with the share of distinct practiced pairs. */
export function composition(list: readonly WordCard[]): SkillShare[] {
  const counts = TRACKED_SKILLS.map((k) => pairsOf(list).filter((p) => p.s.skill === k).length);
  const pct = percentages(counts);
  return TRACKED_SKILLS.map((skill, i) => ({ skill, count: counts[i]!, pct: pct[i]! }));
}

export function skillMastery(list: readonly WordCard[]): SkillMastery[] {
  return TRACKED_SKILLS.map((skill) => {
    const mine = pairsOf(list).filter((p) => p.s.skill === skill);
    const mastered = mine.filter((p) => p.s.status === 'mastered').length;
    return { skill, mastered, needsPractice: mine.length - mastered, total: mine.length, pct: mine.length ? Math.round((mastered / mine.length) * 100) : null };
  });
}

const PHRASE: Record<TrackedSkill, string> = { ...DASH_LABELS, spelling: 'spelling' };
const joinAnd = (xs: string[]): string => (xs.length <= 1 ? (xs[0] ?? '') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);

/** Words grouped by skill, e.g. "Hen and Fence spelling" per group. */
function groups(list: readonly WordCard[], status: 'mastered' | 'needs-practice', maxGroups: number, maxWords: number): { text: string; count: number }[] {
  const out: { text: string; count: number }[] = [];
  for (const skill of TRACKED_SKILLS) {
    const names = list.filter((w) => w.skills.some((s) => s.skill === skill && s.status === status)).map((w) => displayWord(w));
    if (names.length) out.push({ text: `${joinAnd(names.slice(0, maxWords))} ${PHRASE[skill]}`, count: Math.min(names.length, maxWords) });
  }
  return out.slice(0, maxGroups);
}

/** One or two deterministic sentences: demonstrated strengths, then specific words/skills to practise next. */
export function buildInsights(list: readonly WordCard[]): string[] {
  const o = overview(list);
  if (o.pairs === 0) return [];
  const early = o.pairs < EARLY_RESULTS_PAIRS ? 'Early results: ' : '';
  const strengths = groups(list, 'mastered', 2, 3);
  const next = groups(list, 'needs-practice', 3, 3);
  const out: string[] = [];
  if (strengths.length) {
    const n = strengths.reduce((a, g) => a + g.count, 0);
    out.push(`${early}${joinAnd(strengths.map((g) => g.text))} ${n > 1 ? 'were' : 'was'} correct on the first try.`);
  }
  if (next.length) out.push(`${strengths.length ? '' : early}Next, practice ${joinAnd(next.map((g) => g.text))}.`);
  else out.push('Everything practiced so far was correct on the first try. Try new words next.');
  return out;
}
