// Word-centric aggregate for the parent dashboard (GET/DELETE /api/progress/words).
// Reuses `deriveProgress` and the progress store; this file only selects pages, merges and orders.
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { TRACKED_SKILLS, type TrackedSkill, type WordSkillStatus } from '@wonderpages/shared';
import { deriveProgress, type ProgressPlanLike } from '@wonderpages/xr-behaviors';
import { assertId } from '../generation/paths';
import type { ProgressStore } from './store';

export interface WordSkillEntry {
  skill: TrackedSkill;
  status: 'mastered' | 'needs-practice';
  detail?: string;
  lastPracticedAt?: string;
  /** Only so the client can fetch the right package for a flashcard. Never shown in the UI. */
  source: { bookId: string; pageId: string };
}
export interface WordEntry { word: string; label: string; skills: WordSkillEntry[]; /** Extra action/descriptive Word Building words only; absent for nouns and older plans. */ wordType?: 'verb' | 'adjective' }

/** Book ids that have at least one companion job record (`.generation/_jobs/<job>/job.json`). */
export async function loadJobBookIds(root: string): Promise<Set<string>> {
  const ids = new Set<string>();
  let dirs: string[] = [];
  try {
    dirs = (await readdir(join(root, '.generation', '_jobs'), { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name);
  } catch {
    return ids;
  }
  for (const d of dirs) {
    try {
      const job = JSON.parse(await readFile(join(root, '.generation', '_jobs', d, 'job.json'), 'utf8')) as { bookId?: unknown };
      if (typeof job.bookId === 'string') ids.add(job.bookId);
    } catch {
      // unreadable job record: ignored
    }
  }
  return ids;
}

/**
 * The "parent-generated" rule: a book counts only if the companion app created it, i.e. it has a job record.
 * Books made by CLI fixtures or Crew probes (e.g. farm-fixture, farm-crew-probe) have no job record, so the
 * parent never sees their words. Change this one function to change the rule.
 */
export const isParentGeneratedBook = (bookId: string, jobBookIds: ReadonlySet<string>): boolean => jobBookIds.has(bookId);

async function readPlan(root: string, book: string, page: string): Promise<ProgressPlanLike | undefined> {
  try {
    const plan = (JSON.parse(await readFile(join(root, 'experiences', book, page, 'experience.json'), 'utf8')) as { plan?: ProgressPlanLike }).plan;
    return plan && Array.isArray(plan.sentences) ? plan : undefined;
  } catch {
    return undefined;
  }
}

const subdirs = async (path: string): Promise<string[]> => {
  try {
    return (await readdir(path, { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name).sort();
  } catch {
    return [];
  }
};

/** Pages of parent-generated books that have a package (and a plan). */
export async function listParentPages(root: string): Promise<Array<{ bookId: string; pageId: string; plan: ProgressPlanLike }>> {
  const jobBooks = await loadJobBookIds(root);
  const out: Array<{ bookId: string; pageId: string; plan: ProgressPlanLike }> = [];
  for (const bookId of await subdirs(join(root, 'experiences'))) {
    if (!isParentGeneratedBook(bookId, jobBooks)) continue;
    for (const pageId of await subdirs(join(root, 'experiences', bookId))) {
      try {
        assertId('book', bookId);
        assertId('page', pageId);
      } catch {
        continue;
      }
      const plan = await readPlan(root, bookId, pageId);
      if (plan) out.push({ bookId, pageId, plan });
    }
  }
  return out;
}

const sourceKey = (e: WordSkillEntry): string => `${e.source.bookId}/${e.source.pageId}`;
/** Newer wins; on an exact tie the lexicographically larger source wins, so the result is deterministic. */
const beats = (a: WordSkillEntry, b: WordSkillEntry): boolean => {
  const x = a.lastPracticedAt ?? '';
  const y = b.lastPracticedAt ?? '';
  return x !== y ? x > y : sourceKey(a) > sourceKey(b);
};

/** Merges per-page statuses: attempted pairs only, one entry per word and skill (the latest outcome). */
export function mergeWords(pages: ReadonlyArray<{ bookId: string; pageId: string; statuses: readonly WordSkillStatus[] }>): WordEntry[] {
  const best = new Map<string, { label: string; entry: WordSkillEntry }>();
  for (const p of pages) {
    for (const s of p.statuses) {
      if (s.status === 'not-practiced') continue;
      const entry: WordSkillEntry = {
        skill: s.skill, status: s.status, source: { bookId: p.bookId, pageId: p.pageId },
        ...(s.detail ? { detail: s.detail } : {}), ...(s.lastPracticedAt ? { lastPracticedAt: s.lastPracticedAt } : {}),
      };
      const key = `${s.word}\u0000${s.skill}`;
      const cur = best.get(key);
      if (!cur || beats(entry, cur.entry)) best.set(key, { label: s.label?.trim() ? s.label : s.word, entry });
    }
  }
  const words = new Map<string, { label: string; at: string; skills: WordSkillEntry[] }>();
  for (const [key, { label, entry }] of best) {
    const word = key.split('\u0000')[0]!;
    const w = words.get(word) ?? { label, at: '', skills: [] };
    if ((entry.lastPracticedAt ?? '') >= w.at) { w.at = entry.lastPracticedAt ?? ''; w.label = label; }
    w.skills.push(entry);
    words.set(word, w);
  }
  return [...words.entries()]
    .map(([word, w]) => ({ word, label: w.label, skills: w.skills.sort((a, b) => TRACKED_SKILLS.indexOf(a.skill) - TRACKED_SKILLS.indexOf(b.skill)) }))
    .sort((a, b) => a.label.localeCompare(b.label) || a.word.localeCompare(b.word));
}

export async function aggregateWords(root: string, store: ProgressStore): Promise<WordEntry[]> {
  const pages = await listParentPages(root);
  const withStatuses = [];
  const types = new Map<string, 'verb' | 'adjective'>();
  for (const p of pages) {
    withStatuses.push({ bookId: p.bookId, pageId: p.pageId, statuses: deriveProgress(p.plan, await store.read(p.bookId, p.pageId)) });
    for (const s of p.plan.sentences) {
      for (const a of s.activities as Array<{ category: string; wordType?: string; letterSequence?: { letters: string } }>) {
        if (a.category === 'word-building' && (a.wordType === 'verb' || a.wordType === 'adjective') && a.letterSequence) types.set(a.letterSequence.letters.toLowerCase(), a.wordType);
      }
    }
  }
  return mergeWords(withStatuses).map((w) => (types.has(w.word) ? { ...w, wordType: types.get(w.word)! } : w));
}

/** Deletes the progress files of parent-generated pages only. Returns how many files were removed. */
export async function clearParentProgress(root: string, store: ProgressStore): Promise<number> {
  let deleted = 0;
  for (const p of await listParentPages(root)) if (await store.remove(p.bookId, p.pageId)) deleted++;
  return deleted;
}
