import type { ActivityResult, ActivityResultType } from '@wonderpages/shared';

/** The subset of the Web Storage API the store needs; inject any implementation. */
export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface ResultItemInfo {
  activityId: string;
  activityType: ActivityResultType;
  sentenceId: string;
  targetWord: string;
}

export interface StoredPageSession {
  bookId: string;
  pageId: string;
  results: ActivityResult[];
  savedAt: string;
}

export interface ResultsStoreOptions {
  storage?: StorageLike;
  now?: () => Date;
  /** Mints the session id of an item start (default: random). */
  newSessionId?: () => string;
}

/** Extra context a controller may attach to a judged answer. */
export interface AttemptInfo {
  /** Colour word or spatial relation text (bounded plain text). */
  detail?: string;
  /** Overrides the item's default word (e.g. the subject that was dropped). */
  wordKey?: string;
}

/** One logged judged answer (or the completion marker) of an item, in order. */
export interface ItemAttempt {
  activityId: string;
  sessionId: string;
  /** 0-based position within the session. */
  n: number;
  correct: boolean;
  /** ISO 8601 */
  at: string;
  detail?: string;
  wordKey?: string;
}

export interface ResultsStore {
  /** Begin (or restart) tracking an item. Discards any open record for the same id. */
  start(info: ResultItemInfo): void;
  /**
   * Counts an attempt. A boolean `correct` also appends to the outcome log (and returns the entry);
   * without it only the count changes, as before.
   */
  attempt(activityId: string, correct?: boolean, info?: AttemptInfo): ItemAttempt | undefined;
  /** Appends a log entry that is not an attempt (the Word Building completion marker). */
  note(activityId: string, correct: boolean, detail: string): ItemAttempt | undefined;
  /** The outcome log since the last `clear()`, in order (not persisted). */
  log(): ItemAttempt[];
  /** Subscribes to new log entries. Returns the unsubscribe. */
  onLog(listener: (entry: ItemAttempt) => void): () => void;
  hint(activityId: string): void;
  replay(activityId: string): void;
  /** Finalise as completed and record the result. */
  complete(activityId: string): ActivityResult | undefined;
  /** Finalise as not completed (skips + 1) and record the result. */
  skip(activityId: string): ActivityResult | undefined;
  /** Finished results, in the order they were recorded; the latest record per activity id wins. */
  all(): ActivityResult[];
  clear(): void;
  save(bookId: string, pageId: string): void;
  /** Replaces the in-memory results with the stored session; corrupt data is removed and yields []. */
  load(bookId: string, pageId: string): ActivityResult[];
}

export const resultsStorageKey = (bookId: string, pageId: string): string =>
  `wonderpages.activities.${bookId}.${pageId}`;

interface OpenRecord {
  info: ResultItemInfo;
  attempts: number;
  hints: number;
  replays: number;
  startedAt: string;
  sessionId: string;
  logged: number;
  firstCorrect?: boolean;
  incorrect: number;
}

const isNonNegInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0;

export function isActivityResult(v: unknown): v is ActivityResult {
  if (typeof v !== 'object' || v === null) return false;
  const r = v as Record<string, unknown>;
  const a = r.assistance as Record<string, unknown> | undefined;
  return (
    typeof r.activityId === 'string' &&
    typeof r.activityType === 'string' &&
    typeof r.sentenceId === 'string' &&
    typeof r.targetWord === 'string' &&
    isNonNegInt(r.attempts) &&
    typeof r.completed === 'boolean' &&
    typeof a === 'object' && a !== null &&
    isNonNegInt(a.skips) && isNonNegInt(a.hints) && isNonNegInt(a.replays) &&
    typeof r.startedAt === 'string' &&
    typeof r.endedAt === 'string'
  );
}

export function createResultsStore(options: ResultsStoreOptions = {}): ResultsStore {
  const now = options.now ?? (() => new Date());
  const newSessionId =
    options.newSessionId ??
    (() => Array.from({ length: 12 }, () => Math.floor(Math.random() * 36).toString(36)).join(''));
  const open = new Map<string, OpenRecord>();
  const logged: ItemAttempt[] = [];
  const listeners = new Set<(e: ItemAttempt) => void>();
  const append = (rec: OpenRecord, correct: boolean, detail?: string, wordKey?: string): ItemAttempt => {
    const entry: ItemAttempt = {
      activityId: rec.info.activityId,
      sessionId: rec.sessionId,
      n: rec.logged++,
      correct,
      at: now().toISOString(),
      ...(detail !== undefined ? { detail } : {}),
      ...(wordKey !== undefined ? { wordKey } : {}),
    };
    logged.push(entry);
    for (const l of [...listeners]) {
      try { l(entry); } catch { /* a listener never breaks the activity */ }
    }
    return entry;
  };
  let results: ActivityResult[] = [];

  const finish = (activityId: string, completed: boolean): ActivityResult | undefined => {
    const rec = open.get(activityId);
    if (!rec) return undefined;
    open.delete(activityId);
    const result: ActivityResult = {
      activityId,
      activityType: rec.info.activityType,
      sentenceId: rec.info.sentenceId,
      targetWord: rec.info.targetWord,
      attempts: rec.attempts,
      completed,
      assistance: { skips: completed ? 0 : 1, hints: rec.hints, replays: rec.replays },
      startedAt: rec.startedAt,
      endedAt: now().toISOString(),
      sessionId: rec.sessionId,
      ...(rec.firstCorrect !== undefined ? { firstAttemptCorrect: rec.firstCorrect } : {}),
      ...(rec.incorrect > 0 ? { incorrectAttempts: rec.incorrect } : {}),
    };
    results = results.filter((r) => r.activityId !== activityId);
    results.push(result);
    return result;
  };

  const bump = (id: string, key: 'attempts' | 'hints' | 'replays') => {
    const rec = open.get(id);
    if (rec) rec[key] += 1;
  };

  return {
    start(info) {
      open.set(info.activityId, {
        info, attempts: 0, hints: 0, replays: 0, startedAt: now().toISOString(),
        sessionId: newSessionId(), logged: 0, incorrect: 0,
      });
    },
    attempt(id, correct, info) {
      const rec = open.get(id);
      if (!rec) return undefined;
      rec.attempts += 1;
      if (typeof correct !== 'boolean') return undefined;
      rec.firstCorrect ??= correct;
      if (!correct) rec.incorrect += 1;
      return append(rec, correct, info?.detail, info?.wordKey);
    },
    note(id, correct, detail) {
      const rec = open.get(id);
      return rec ? append(rec, correct, detail) : undefined;
    },
    log: () => logged.map((e) => ({ ...e })),
    onLog(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    hint: (id) => bump(id, 'hints'),
    replay: (id) => bump(id, 'replays'),
    complete: (id) => finish(id, true),
    skip: (id) => finish(id, false),
    all: () => results.map((r) => ({ ...r, assistance: { ...r.assistance } })),
    clear() {
      open.clear();
      logged.length = 0;
      results = [];
    },
    save(bookId, pageId) {
      const storage = options.storage;
      if (!storage) return;
      const session: StoredPageSession = { bookId, pageId, results, savedAt: now().toISOString() };
      try {
        storage.setItem(resultsStorageKey(bookId, pageId), JSON.stringify(session));
      } catch {
        // Quota or privacy-mode failure: results stay in memory only.
      }
    },
    load(bookId, pageId) {
      results = [];
      open.clear();
      const storage = options.storage;
      if (!storage) return [];
      const key = resultsStorageKey(bookId, pageId);
      try {
        const raw = storage.getItem(key);
        if (raw === null) return [];
        const parsed: unknown = JSON.parse(raw);
        const s = parsed as Partial<StoredPageSession> | null;
        if (
          !s || typeof s !== 'object' ||
          s.bookId !== bookId || s.pageId !== pageId ||
          !Array.isArray(s.results) || !s.results.every(isActivityResult)
        ) {
          throw new Error('corrupt');
        }
        results = s.results;
        return results.map((r) => ({ ...r, assistance: { ...r.assistance } }));
      } catch {
        try { storage.removeItem(key); } catch { /* ignore */ }
        results = [];
        return [];
      }
    },
  };
}
