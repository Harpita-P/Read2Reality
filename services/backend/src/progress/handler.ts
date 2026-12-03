// Progress routes (Spec 9).
//
//  POST   /api/progress/:book/:page   Quest outcomes. OPEN (no Pairing_Token), like /api/conversation/turn:
//                                     the headset has no token. Still behind the Origin/Host allowlist, a per-IP
//                                     rate limit, a 16 KB body limit, and strict validation against the stored plan.
//  GET    /api/progress/words         Bearer: practiced words across parent-generated experiences (latest outcome wins).
//  DELETE /api/progress/words         Bearer: deletes the progress files of parent-generated pages only.
//  GET    /api/progress               Bearer: per-page counts for every package that has a plan.
//  GET    /api/progress/:book/:page   Bearer: derived statuses plus counts.
//  DELETE /api/progress/:book/:page   Bearer: deletes the page's progress file.
//
// KNOWN LIMITATION (accepted for the MVP): because the POST is open, another device on the same LAN
// that reaches the API could post fake outcomes. They are validated against the plan, so they can only
// change labels on that page, and the parent can delete a page's progress at any time.
import { readdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { WordSkillStatus } from '@wonderpages/shared';
import { deriveProgress, type ProgressPlanLike } from '@wonderpages/xr-behaviors';
import { assertId } from '../generation/paths';
import { ApiError, sendJson, type Router } from '../server/router';
import { createProgressStore, type ProgressStore } from './store';
import { PROGRESS_BODY_LIMIT, validateBatch } from './validate';
import { aggregateWords, clearParentProgress } from './words';

export interface ProgressCounts {
  mastered: number;
  needsPractice: number;
  notPracticed: number;
}
const countOf = (statuses: readonly WordSkillStatus[]): ProgressCounts => ({
  mastered: statuses.filter((s) => s.status === 'mastered').length,
  needsPractice: statuses.filter((s) => s.status === 'needs-practice').length,
  notPracticed: statuses.filter((s) => s.status === 'not-practiced').length,
});
const latest = (statuses: readonly WordSkillStatus[]): string | undefined =>
  statuses.reduce<string | undefined>((m, s) => (s.lastPracticedAt && (!m || s.lastPracticedAt > m) ? s.lastPracticedAt : m), undefined);

async function readPlan(root: string, book: string, page: string): Promise<ProgressPlanLike | undefined> {
  try {
    const text = await readFile(join(root, 'experiences', book, page, 'experience.json'), 'utf8');
    const plan = (JSON.parse(text) as { plan?: ProgressPlanLike }).plan;
    return plan && Array.isArray(plan.sentences) ? plan : undefined;
  } catch {
    return undefined;
  }
}

async function listDirs(path: string): Promise<string[]> {
  try {
    return (await readdir(path, { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name).sort();
  } catch {
    return [];
  }
}

export function registerProgressRoutes(router: Router, deps: { root: string; store?: ProgressStore }): ProgressStore {
  const root = resolve(deps.root);
  const store = deps.store ?? createProgressStore({ root });
  const planOr404 = async (book: string, page: string): Promise<ProgressPlanLike> => {
    assertId('book', book);
    assertId('page', page);
    const plan = await readPlan(root, book, page);
    if (!plan) throw new ApiError(404, 'NOT_FOUND', 'No such page.');
    return plan;
  };

  router.post('/api/progress/:book/:page', async (c) => {
    const plan = await planOr404(c.params.book!, c.params.page!);
    const outcomes = validateBatch(await c.json(), plan); // any invalid item rejects the whole batch: nothing is written
    sendJson(c.res, 200, await store.append(c.params.book!, c.params.page!, outcomes));
  }, { maxBody: PROGRESS_BODY_LIMIT });

  // Word-centric dashboard (parent-generated experiences only; see words.ts).
  router.get('/api/progress/words', async (c) => {
    sendJson(c.res, 200, { words: await aggregateWords(root, store) });
  });
  router.delete('/api/progress/words', async (c) => {
    sendJson(c.res, 200, { deleted: await clearParentProgress(root, store) });
  });

  router.get('/api/progress', async (c) => {
    const pages: Array<{ bookId: string; pageId: string; counts: ProgressCounts; lastPracticedAt?: string }> = [];
    for (const bookId of await listDirs(join(root, 'experiences'))) {
      for (const pageId of await listDirs(join(root, 'experiences', bookId))) {
        try {
          assertId('book', bookId);
          assertId('page', pageId);
        } catch {
          continue;
        }
        const plan = await readPlan(root, bookId, pageId);
        if (!plan) continue;
        const statuses = deriveProgress(plan, await store.read(bookId, pageId));
        const at = latest(statuses);
        pages.push({ bookId, pageId, counts: countOf(statuses), ...(at ? { lastPracticedAt: at } : {}) });
      }
    }
    sendJson(c.res, 200, { pages });
  });

  router.get('/api/progress/:book/:page', async (c) => {
    const { book, page } = c.params as { book: string; page: string };
    const plan = await planOr404(book, page);
    const outcomes = await store.read(book, page);
    const statuses = deriveProgress(plan, outcomes);
    const at = latest(statuses);
    sendJson(c.res, 200, {
      bookId: book,
      pageId: page,
      statuses,
      summary: { attempts: outcomes.length, counts: countOf(statuses), ...(at ? { lastPracticedAt: at } : {}) },
    });
  });

  router.delete('/api/progress/:book/:page', async (c) => {
    const { book, page } = c.params as { book: string; page: string };
    assertId('book', book);
    assertId('page', page);
    sendJson(c.res, 200, { deleted: await store.remove(book, page) });
  });

  return store;
}
