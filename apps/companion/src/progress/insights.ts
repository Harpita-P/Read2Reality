// Dashboard derivations. Pure; everything comes from the real word list (lastPracticedAt, status, source).
import type { TrackedSkill } from '@wonderpages/shared';
import type { WordCard } from './wordList';
export interface Entry { word: string; label: string; skill: TrackedSkill; status: 'mastered' | 'needs-practice'; at: number; bookId: string; pageId: string }
export function entries(list: readonly WordCard[]): Entry[] {
  return list.flatMap((w) => w.skills.flatMap((s) => {
    const at = s.lastPracticedAt ? Date.parse(s.lastPracticedAt) : NaN;
    return Number.isFinite(at) ? [{ word: w.word, label: w.label, skill: s.skill, status: s.status, at, bookId: s.source.bookId, pageId: s.source.pageId }] : [];
  }));
}
const dayKey = (t: number): string => { const d = new Date(t); return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`; };
export const storiesExplored = (e: readonly Entry[]): number => new Set(e.map((x) => x.bookId)).size;
export const distinctSkills = (list: readonly WordCard[]): number => new Set(list.flatMap((w) => w.skills.map((x) => x.skill))).size;
export const recent = (e: readonly Entry[], n = 5): Entry[] => e.slice().sort((a, b) => b.at - a.at).slice(0, n);
export function relTime(at: number, now: number): string {
  const m = Math.max(0, Math.round((now - at) / 60_000));
  if (dayKey(at) === dayKey(now)) return m < 60 ? `${Math.max(m, 1)}m ago` : `${Math.floor(m / 60)}h ago`;
  const y = new Date(now); y.setDate(y.getDate() - 1);
  if (dayKey(at) === dayKey(y.getTime())) return 'Yesterday';
  return `${Math.round((now - at) / 86_400_000)} days ago`;
}
export interface StoryStat { bookId: string; words: number; mastered: number; needs: number }
export function storyStats(e: readonly Entry[], bookId: string): StoryStat {
  const mine = e.filter((x) => x.bookId === bookId);
  const mastered = mine.filter((x) => x.status === 'mastered').length;
  return { bookId, words: new Set(mine.map((x) => x.word)).size, mastered, needs: mine.length - mastered };
}
