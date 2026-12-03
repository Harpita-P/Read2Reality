// Progress reporter (Spec 9): queues attempt outcomes in localStorage and posts them to
// `/api/progress/<book>/<page>`. Debounced flush (~1.5 s), retry every 30 s while anything is
// queued, flush on visibilitychange / pagehide / XR session end. Deduped by outcome id, bounded queue.
// Failures are silent and nothing is ever logged about outcome contents: it never throws into
// the activity flow.
import type { AttemptOutcome } from '@wonderpages/shared';
import type { StorageLike } from '@wonderpages/xr-behaviors';

export const PROGRESS_QUEUE_KEY = 'wonderpages.progress.queue';
export const PROGRESS_BATCH = 50; // the backend accepts at most 50 per batch
const MAX_QUEUE = 500;

interface QueuedOutcome {
  book: string;
  page: string;
  o: AttemptOutcome;
}
export interface ProgressReporter {
  /** Queues an outcome and schedules a flush. Never throws. */
  add(outcome: AttemptOutcome): void;
  /** Sends what is queued now (keepalive). Never rejects. */
  flush(): Promise<void>;
  dispose(): void;
}
export interface ProgressReporterOptions {
  bookId: string;
  pageId: string;
  storage?: StorageLike;
  fetch?: (url: string, init: RequestInit) => Promise<{ ok: boolean; status: number }>;
  debounceMs?: number;
  retryMs?: number;
  maxQueue?: number;
  /** Event target for visibilitychange / pagehide (default: the window). */
  events?: { addEventListener(t: string, l: () => void): void; removeEventListener(t: string, l: () => void): void };
  hidden?: () => boolean;
}

function browserStorage(): StorageLike | undefined {
  try {
    return typeof localStorage === 'undefined' ? undefined : localStorage;
  } catch {
    return undefined;
  }
}

const isQueued = (v: unknown): v is QueuedOutcome => {
  const q = v as QueuedOutcome | null;
  return !!q && typeof q.book === 'string' && typeof q.page === 'string' && !!q.o && typeof q.o.id === 'string';
};

export function createProgressReporter(options: ProgressReporterOptions): ProgressReporter {
  const storage = options.storage ?? browserStorage();
  const doFetch = options.fetch ?? ((url, init) => globalThis.fetch(url, init));
  const debounceMs = options.debounceMs ?? 1500;
  const retryMs = options.retryMs ?? 30_000;
  const maxQueue = options.maxQueue ?? MAX_QUEUE;
  let disposed = false;
  let debounce: ReturnType<typeof setTimeout> | undefined;
  let retry: ReturnType<typeof setInterval> | undefined;
  let sending: Promise<void> | undefined;

  const read = (): QueuedOutcome[] => {
    try {
      const raw = storage?.getItem(PROGRESS_QUEUE_KEY);
      if (!raw) return [];
      const parsed: unknown = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.filter(isQueued) : [];
    } catch {
      try { storage?.removeItem(PROGRESS_QUEUE_KEY); } catch { /* ignore */ }
      return [];
    }
  };
  let memory: QueuedOutcome[] | undefined; // used when storage is unavailable
  const load = (): QueuedOutcome[] => (storage ? read() : (memory ??= []));
  const store = (q: QueuedOutcome[]): void => {
    if (!storage) { memory = q; return; }
    try {
      if (q.length === 0) storage.removeItem(PROGRESS_QUEUE_KEY);
      else storage.setItem(PROGRESS_QUEUE_KEY, JSON.stringify(q));
    } catch {
      memory = q; // quota or privacy mode: keep the queue in memory for this page
    }
  };

  const sendAll = async (): Promise<void> => {
    let queue = load();
    if (queue.length === 0) return stopRetry();
    // Group by book/page and send in batches of PROGRESS_BATCH.
    const groups = new Map<string, QueuedOutcome[]>();
    for (const q of queue) (groups.get(`${q.book}/${q.page}`) ?? groups.set(`${q.book}/${q.page}`, []).get(`${q.book}/${q.page}`)!).push(q);
    for (const [path, items] of groups) {
      for (let i = 0; i < items.length; i += PROGRESS_BATCH) {
        const batch = items.slice(i, i + PROGRESS_BATCH);
        try {
          const res = await doFetch(`/api/progress/${path}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ outcomes: batch.map((b) => b.o) }),
            keepalive: true,
          });
          // 2xx: done. Permanent rejections (400-499 except 408/429) would never succeed: drop them.
          const permanent = res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429;
          if (!res.ok && !permanent) return;
          const done = new Set(batch.map((b) => b.o.id));
          queue = load().filter((q) => !done.has(q.o.id));
          store(queue);
        } catch {
          return; // offline or backend down: keep the queue, retry later
        }
      }
    }
    if (load().length === 0) stopRetry();
  };

  function stopRetry(): void {
    if (retry !== undefined) clearInterval(retry);
    retry = undefined;
  }
  const flush = (): Promise<void> => {
    if (disposed) return Promise.resolve();
    if (debounce !== undefined) { clearTimeout(debounce); debounce = undefined; }
    sending = (sending ?? Promise.resolve()).then(sendAll).catch(() => undefined);
    return sending;
  };
  const ensureRetry = (): void => {
    if (retry === undefined) retry = setInterval(() => void flush(), retryMs);
  };

  const events = options.events ?? (typeof window !== 'undefined' ? window : undefined);
  const hidden = options.hidden ?? (() => typeof document !== 'undefined' && document.visibilityState === 'hidden');
  const onVisibility = (): void => { if (hidden()) void flush(); };
  const onPageHide = (): void => void flush();
  events?.addEventListener('visibilitychange', onVisibility);
  events?.addEventListener('pagehide', onPageHide);

  // Anything left from an earlier page load goes out now.
  if (load().length > 0) { ensureRetry(); debounce = setTimeout(() => void flush(), debounceMs); }

  return {
    add(outcome) {
      if (disposed) return;
      try {
        const queue = load();
        if (!queue.some((q) => q.o.id === outcome.id)) queue.push({ book: options.bookId, page: options.pageId, o: outcome });
        store(queue.slice(-maxQueue)); // oldest dropped first
        ensureRetry();
        if (debounce !== undefined) clearTimeout(debounce);
        debounce = setTimeout(() => void flush(), debounceMs);
      } catch {
        // never throws into the activity flow
      }
    },
    flush,
    dispose() {
      if (disposed) return;
      void flush(); // best effort before shutting down
      disposed = true;
      if (debounce !== undefined) clearTimeout(debounce);
      stopRetry();
      events?.removeEventListener('visibilitychange', onVisibility);
      events?.removeEventListener('pagehide', onPageHide);
    },
  };
}
