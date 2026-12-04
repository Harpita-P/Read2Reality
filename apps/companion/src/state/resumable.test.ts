import { describe, expect, it } from 'vitest';
import type { JobSnapshot } from '../api/types';
import { pickLatestStory, dismissJob, loadDismissed, performResume, resumeAction, selectReady, selectResumable, statusText } from './resumable';

const job = (id: string, status: JobSnapshot['status'], over: Partial<JobSnapshot> = {}): JobSnapshot => ({
  id, bookId: `b-${id}`, pageId: 'page-1', mode: 'crew', status, phase: 'generate', input: { kind: 'text' }, features: {},
  createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', ...over,
});

describe('resumable jobs', () => {
  it('offers the six resumable statuses, newest first, and leaves out ready and unstarted jobs', () => {
    const jobs = [
      job('a', 'cancelled', { updatedAt: '2026-01-01T01:00:00Z' }),
      job('b', 'awaiting-approval', { updatedAt: '2026-01-03T00:00:00Z' }),
      job('c', 'failed', { updatedAt: '2026-01-02T00:00:00Z' }),
      job('d', 'ready'), job('e', 'review'), job('f', 'created'),
      job('g', 'generating', { updatedAt: '2026-01-04T00:00:00Z' }),
      job('h', 'packaging'), job('i', 'planning', { phase: 'plan' }),
    ];
    expect(selectResumable(jobs).map((i) => i.job.id)).toEqual(['g', 'b', 'c', 'a', 'h', 'i']);
    expect(selectReady(jobs).map((j) => j.id)).toEqual(['d']);
  });
  it('excludes dismissed jobs, missing pages and cancelled planning jobs', () => {
    const jobs = [job('a', 'cancelled'), job('b', 'failed'), job('c', 'cancelled', { phase: 'plan' }), job('d', 'planning')];
    const ids = selectResumable(jobs, { dismissed: new Set(['a']), missingPages: new Set(['b-d/page-1']) }).map((i) => i.job.id);
    expect(ids).toEqual(['b']);
  });
  it('maps each status to the right action and label', () => {
    expect(resumeAction({ status: 'cancelled', phase: 'generate' })).toEqual({ kind: 'retry', label: 'Resume', confirm: false });
    expect(resumeAction({ status: 'failed', phase: 'generate' })).toEqual({ kind: 'retry', label: 'Resume', confirm: false });
    expect(resumeAction({ status: 'failed', phase: 'plan' })).toEqual({ kind: 'retry-plan', label: 'Retry planning (uses Kiro credits)', confirm: true });
    for (const s of ['planning', 'generating', 'packaging'] as const) expect(resumeAction({ status: s, phase: 'generate' })?.kind).toBe('open');
    expect(resumeAction({ status: 'ready', phase: 'generate' })).toBeUndefined();
  });
  it('words the status for parents', () => {
    expect(statusText(job('a', 'awaiting-approval'))).toBe('Paused (ready to continue)');
    // a job an older version left awaiting approval is continued by the server through retry
    expect(resumeAction({ status: 'awaiting-approval', phase: 'plan' })?.kind).toBe('retry');
    expect(statusText(job('a', 'cancelled'))).toBe('Cancelled during generation');
    expect(statusText(job('a', 'failed', { interrupted: true }))).toBe('Stopped unexpectedly');
  });
  it('retries only for retry kinds; opening just reads the job', async () => {
    const calls: string[] = [];
    const fake = { retryJob: async (id: string) => (calls.push(`retry:${id}`), job(id, 'awaiting-approval')), getJob: async (id: string) => (calls.push(`get:${id}`), job(id, 'generating')) };
    const [c] = selectResumable([job('x', 'cancelled')]);
    const [g] = selectResumable([job('y', 'generating')]);
    expect((await performResume(c!, fake)).status).toBe('awaiting-approval');
    await performResume(g!, fake);
    expect(calls).toEqual(['retry:x', 'get:y']);
  });
  it('remembers dismissals locally per job id', () => {
    const m = new Map<string, string>();
    const store = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
    dismissJob(store, 'a'); dismissJob(store, 'b');
    expect([...loadDismissed(store)]).toEqual(['a', 'b']);
  });
});
describe('pickLatestStory', () => {
  const ready = [job('new', 'ready'), job('old', 'ready')];
  it('picks the newest ready job that has an experience, with title and cover', () => {
    const listing = [{ bookId: 'b-old', pageId: 'page-1', title: 'Old' }, { bookId: 'b-new', pageId: 'page-1', title: ' ', coverUrl: '/api/experiences/b-new/page-1/cover' }];
    expect(pickLatestStory(ready, listing)).toEqual({ bookId: 'b-new', pageId: 'page-1', title: 'My story', coverUrl: '/api/experiences/b-new/page-1/cover' });
    expect(pickLatestStory(ready, [listing[0]!])?.title).toBe('Old');
  });
  it('returns nothing when no ready job has an experience', () => {
    expect(pickLatestStory(ready, [])).toBeUndefined();
    expect(pickLatestStory([], [{ bookId: 'x', pageId: 'y' }])).toBeUndefined();
  });
});
