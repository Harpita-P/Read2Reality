import { describe, expect, it } from 'vitest';
import type { JobSnapshot } from '../api/types';
import { DEFAULT_FEATURES, JOB_KEY, initialJobState, loadJobState, reducer, saveJobState } from './JobContext';

const mem = (init: Record<string, string> = {}) => {
  const m = new Map(Object.entries(init));
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
};
const snap: JobSnapshot = {
  id: 'job-1', bookId: 'story-1', pageId: 'page-1', mode: 'crew', status: 'cancelled', phase: 'generate', input: { kind: 'upload' },
  features: { narration: false, conversations: true }, createdAt: 'x', updatedAt: 'y',
};

describe('job state persistence and restore', () => {
  it('restore hydrates every identifier, the input kind, features and the snapshot', () => {
    const s = reducer({ ...initialJobState, sentences: [{ id: 'i', text: 'old' }] }, { type: 'restore', snapshot: snap });
    expect(s).toMatchObject({ jobId: 'job-1', bookId: 'story-1', pageId: 'page-1', inputKind: 'upload', snapshot: snap, sentences: [] });
    expect(s.features).toEqual({ ...DEFAULT_FEATURES, narration: false, conversations: true });
  });
  it('round-trips through localStorage and migrates an older sessionStorage value once', () => {
    const local = mem();
    const restored = reducer(initialJobState, { type: 'restore', snapshot: snap });
    saveJobState(local, restored);
    expect(loadJobState(local)).toMatchObject({ jobId: 'job-1', bookId: 'story-1', inputKind: 'upload' });
    const legacy = mem({ [JOB_KEY]: JSON.stringify({ jobId: 'old', bookId: 'b', pageId: 'p', inputKind: 'text' }) });
    const fresh = mem();
    expect(loadJobState(fresh, legacy).jobId).toBe('old');
    expect(fresh.getItem(JOB_KEY)).not.toBeNull();
    expect(legacy.getItem(JOB_KEY)).toBeNull();
    saveJobState(local, initialJobState);
    expect(local.getItem(JOB_KEY)).toBeNull();
  });
});
