import { describe, expect, it, vi } from 'vitest';
import type { AttemptOutcome } from '@wonderpages/shared';
import { createProgressReporter, PROGRESS_QUEUE_KEY } from './reporter';

const mem = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
};
const o = (n: number): AttemptOutcome => ({
  id: `s:a:${n}`, sessionId: 's', activityId: 'a', activityType: 'word-building', skill: 'spelling', wordKey: 'hen',
  sentenceId: 's1', correct: true, at: new Date(0).toISOString(),
});

describe('progress reporter', () => {
  it('keeps the queue on failure, dedupes by id and clears it after a 2xx', async () => {
    const storage = mem();
    let ok = false;
    const fetch = vi.fn(async () => { if (!ok) throw new Error('offline'); return { ok: true, status: 200 }; });
    const r = createProgressReporter({ bookId: 'b', pageId: 'p', storage, fetch, events: undefined, debounceMs: 10_000, retryMs: 10_000 });
    r.add(o(0)); r.add(o(0)); r.add(o(1));
    await r.flush();
    expect(JSON.parse(storage.getItem(PROGRESS_QUEUE_KEY)!)).toHaveLength(2);
    ok = true;
    await r.flush();
    expect(storage.getItem(PROGRESS_QUEUE_KEY)).toBeNull();
    const [url, init] = fetch.mock.calls.at(-1) as unknown as [string, RequestInit];
    expect(url).toBe('/api/progress/b/p');
    expect(init.keepalive).toBe(true);
    r.dispose();
  });

  it('drops permanently rejected outcomes and never throws', async () => {
    const storage = mem();
    const r = createProgressReporter({ bookId: 'b', pageId: 'p', storage, fetch: async () => ({ ok: false, status: 422 }), debounceMs: 10_000 });
    r.add(o(0));
    await expect(r.flush()).resolves.toBeUndefined();
    expect(storage.getItem(PROGRESS_QUEUE_KEY)).toBeNull();
    r.dispose();
  });
});
