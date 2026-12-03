// Progress_Store: append-only jsonl files, one outcome per line, at
// `<root>/.generation/<book>/progress/<page>.jsonl` (gitignored with `.generation/`).
// - one in-process mutex per book/page serialises appends;
// - duplicates (same outcome id) are dropped on write;
// - a whole batch is written with one fsync'd append, so it survives a restart;
// - an unreadable or truncated line (e.g. after a crash) is skipped on read, and the next append starts on a new line.
import { mkdir, open, readFile, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import type { AttemptOutcome } from '@wonderpages/shared';
import { ApiError } from '../server/router';
import { assertId } from '../generation/paths';

export const MAX_OUTCOMES_PER_PAGE = 2000;

export interface ProgressStore {
  /** Appends the new outcomes; throws 413 (nothing written) when the page cap would be exceeded. */
  append(book: string, page: string, outcomes: readonly AttemptOutcome[]): Promise<{ accepted: number; duplicates: number }>;
  read(book: string, page: string): Promise<AttemptOutcome[]>;
  /** Removes the page's progress file; true when one existed. */
  remove(book: string, page: string): Promise<boolean>;
}

const isOutcomeLine = (v: unknown): v is AttemptOutcome => {
  const o = v as AttemptOutcome | null;
  return !!o && typeof o.id === 'string' && typeof o.wordKey === 'string' && typeof o.skill === 'string' &&
    typeof o.correct === 'boolean' && typeof o.at === 'string' && typeof o.sessionId === 'string' && typeof o.activityId === 'string';
};

export function createProgressStore(options: { root: string }): ProgressStore {
  const root = resolve(options.root);
  const file = (book: string, page: string): string =>
    join(root, '.generation', assertId('book', book), 'progress', `${assertId('page', page)}.jsonl`);
  const locks = new Map<string, Promise<unknown>>();
  const locked = <T,>(key: string, fn: () => Promise<T>): Promise<T> => {
    const run = (locks.get(key) ?? Promise.resolve()).then(fn, fn);
    const tail = run.catch(() => undefined);
    locks.set(key, tail);
    void tail.then(() => { if (locks.get(key) === tail) locks.delete(key); });
    return run;
  };

  async function readRaw(path: string): Promise<{ outcomes: AttemptOutcome[]; endsWithNewline: boolean }> {
    let text: string;
    try {
      text = await readFile(path, 'utf8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { outcomes: [], endsWithNewline: true };
      throw e;
    }
    const seen = new Set<string>();
    const outcomes: AttemptOutcome[] = [];
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      try {
        const v: unknown = JSON.parse(line);
        if (isOutcomeLine(v) && !seen.has(v.id)) {
          seen.add(v.id);
          outcomes.push(v);
        }
      } catch {
        // corrupt or truncated line: ignored
      }
    }
    return { outcomes, endsWithNewline: text === '' || text.endsWith('\n') };
  }

  return {
    read: (book, page) => {
      const path = file(book, page);
      return locked(path, async () => (await readRaw(path)).outcomes);
    },
    append(book, page, incoming) {
      const path = file(book, page);
      return locked(path, async () => {
        const { outcomes, endsWithNewline } = await readRaw(path);
        const known = new Set(outcomes.map((o) => o.id));
        const fresh: AttemptOutcome[] = [];
        for (const o of incoming) {
          if (known.has(o.id)) continue;
          known.add(o.id);
          fresh.push(o);
        }
        const duplicates = incoming.length - fresh.length;
        if (fresh.length === 0) return { accepted: 0, duplicates };
        if (outcomes.length + fresh.length > MAX_OUTCOMES_PER_PAGE) {
          throw new ApiError(413, 'PROGRESS_FULL', 'This page has reached its progress limit.');
        }
        await mkdir(dirname(path), { recursive: true });
        const data = (endsWithNewline ? '' : '\n') + fresh.map((o) => JSON.stringify(o) + '\n').join('');
        const fh = await open(path, 'a');
        try {
          await fh.appendFile(data, 'utf8');
          await fh.datasync();
        } finally {
          await fh.close();
        }
        return { accepted: fresh.length, duplicates };
      });
    },
    remove(book, page) {
      const path = file(book, page);
      return locked(path, async () => {
        try {
          await rm(path);
          return true;
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code === 'ENOENT') return false;
          throw e;
        }
      });
    },
  };
}
