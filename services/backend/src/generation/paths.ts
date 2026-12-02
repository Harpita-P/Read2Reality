// File layout for generation (all gitignored):
//   <root>/.generation/<bookId>/ledger.json, ledger.lock, run.json
//   <root>/.generation/<bookId>/cache/{assets,sounds,narration}/<hash>.<ext>
//   <root>/.generation/<bookId>/results/<hash>.json        (worker artifact handoff)
//   <root>/.generation/<bookId>/pages/<pageId>/{story.txt,analysis.json,plan.json}
//   <root>/experiences/<bookId>/<pageId>/                   (experience package)
import { join, resolve } from 'node:path';

const ID = /^[a-z0-9][a-z0-9-]{0,63}$/;

/** Book and page ids become path segments, so they are restricted to kebab-case. */
export function assertId(kind: string, id: string): string {
  if (!ID.test(id)) throw new GenerationError('INVALID_ID', `${kind} id must be lowercase kebab-case (1-64 chars).`);
  return id;
}

export class GenerationError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly details: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = 'GenerationError';
  }
}

export interface Paths {
  root: string;
  book: string;
  ledger: string;
  lock: string;
  runConfig: string;
  assetCache: string;
  soundCache: string;
  narrationCache: string;
  results: string;
  page(pageId: string): string;
  experience(pageId: string): string;
}

export function bookPaths(root: string, bookId: string): Paths {
  assertId('book', bookId);
  const r = resolve(root);
  const book = join(r, '.generation', bookId);
  return {
    root: r,
    book,
    ledger: join(book, 'ledger.json'),
    lock: join(book, 'ledger.lock'),
    runConfig: join(book, 'run.json'),
    assetCache: join(book, 'cache', 'assets'),
    soundCache: join(book, 'cache', 'sounds'),
    narrationCache: join(book, 'cache', 'narration'),
    results: join(book, 'results'),
    page: (pageId) => join(book, 'pages', assertId('page', pageId)),
    experience: (pageId) => join(r, 'experiences', bookId, assertId('page', pageId)),
  };
}
