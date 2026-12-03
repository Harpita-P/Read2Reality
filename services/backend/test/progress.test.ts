import fc from 'fast-check';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AttemptOutcome } from '@wonderpages/shared';
import { JobManager, type JobRunner, type StartSpec } from '../src/jobs';
import { createProgressStore, validateBatch } from '../src/progress';
import { createApiServer, type ApiServer } from '../src/server';
import { requiresAuth } from '../src/server/security';

const TOKEN = 'test-token-0123456789';
const plan = {
  sentences: [
    { sentenceId: 's1', entities: [{ slug: 'hen', label: 'Hen' }], activities: [
      { id: 's1-a1', category: 'word-building', entitySlug: 'hen', letterSequence: { letters: 'HEN' } },
    ] },
    { sentenceId: 's2', activities: [
      { id: 's2-a1', category: 'sound-association', mode: 'hear-and-find', entitySlug: 'calf' },
    ] },
  ],
};
const outcome = (n: number, over: Partial<AttemptOutcome> = {}): AttemptOutcome => ({
  id: `sess:s2-a1:${n}`, sessionId: 'sess', activityId: 's2-a1', activityType: 'sound-association', skill: 'auditory-semantic',
  wordKey: 'calf', sentenceId: 's2', correct: true, at: new Date(Date.UTC(2025, 0, 1, 0, 0, n)).toISOString(), ...over,
});

class NoRunner implements JobRunner {
  start(_s: StartSpec) { return { pid: 1 }; }
  isAlive() { return false; }
  kill() {}
  async exec() { return { code: 0, stdout: '{}' }; }
}
let root: string;
let api: ApiServer;
let base: string;
beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'progress-'));
  mkdirSync(join(root, 'experiences', 'book-1', 'page-1'), { recursive: true });
  writeFileSync(join(root, 'experiences', 'book-1', 'page-1', 'experience.json'), JSON.stringify({ plan }));
  api = createApiServer({ root, port: 0, token: TOKEN, jobs: new JobManager({ root, runner: new NoRunner(), pollMs: 0 }), lan: () => [] });
  await new Promise<void>((r) => api.server.listen(0, '127.0.0.1', r));
  const port = (api.server.address() as AddressInfo).port;
  api.deps.port = port;
  base = `http://127.0.0.1:${port}`;
});
afterEach(async () => {
  await api.close();
  rmSync(root, { recursive: true, force: true });
});
const post = (body: unknown, path = '/api/progress/book-1/page-1', headers: Record<string, string> = {}) =>
  fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
const auth = { Authorization: `Bearer ${TOKEN}` };

describe('progress routes', () => {
  it('auth: POST is open, GET and DELETE need the token', async () => {
    expect(requiresAuth('POST', '/api/progress/b/p')).toBe(false);
    expect(requiresAuth('GET', '/api/progress/b/p')).toBe(true);
    expect(requiresAuth('GET', '/api/progress')).toBe(true);
    expect(requiresAuth('DELETE', '/api/progress/b/p')).toBe(true);
    expect((await post({ outcomes: [outcome(0)] })).status).toBe(200);
    expect((await fetch(`${base}/api/progress/book-1/page-1`)).status).toBe(401);
    expect((await fetch(`${base}/api/progress`)).status).toBe(401);
    expect((await fetch(`${base}/api/progress/book-1/page-1`, { method: 'DELETE' })).status).toBe(401);
    // A foreign Origin is refused on the open POST.
    expect((await post({ outcomes: [outcome(1)] }, undefined, { Origin: 'https://evil.example' })).status).toBe(403);
  });

  it('accepts, dedupes, derives, lists and deletes', async () => {
    expect(await (await post({ outcomes: [outcome(0, { correct: false }), outcome(1)] })).json()).toEqual({ accepted: 2, duplicates: 0 });
    expect(await (await post({ outcomes: [outcome(0, { correct: false }), outcome(1)] })).json()).toEqual({ accepted: 0, duplicates: 2 });
    const got = await (await fetch(`${base}/api/progress/book-1/page-1`, { headers: auth })).json();
    expect(got.statuses.find((s: { word: string; skill: string }) => s.word === 'calf')).toMatchObject({ status: 'needs-practice' });
    expect(got.statuses.find((s: { word: string }) => s.word === 'hen')).toMatchObject({ status: 'not-practiced' });
    expect(got.summary).toMatchObject({ attempts: 2, counts: { mastered: 0, needsPractice: 1, notPracticed: 1 } });
    const list = await (await fetch(`${base}/api/progress`, { headers: auth })).json();
    expect(list.pages).toEqual([expect.objectContaining({ bookId: 'book-1', pageId: 'page-1', counts: { mastered: 0, needsPractice: 1, notPracticed: 1 } })]);
    expect(await (await fetch(`${base}/api/progress/book-1/page-1`, { method: 'DELETE', headers: auth })).json()).toEqual({ deleted: true });
    expect(existsSync(join(root, '.generation', 'book-1', 'progress', 'page-1.jsonl'))).toBe(false);
  });

  it('rejects invalid batches without writing', async () => {
    const file = join(root, '.generation', 'book-1', 'progress', 'page-1.jsonl');
    const cases: Array<[unknown, number, string?]> = [
      [{ outcomes: [outcome(0), outcome(1, { activityId: 'nope' })] }, 422],
      [{ outcomes: [outcome(0, { skill: 'spelling' })] }, 422],
      [{ outcomes: [outcome(0, { wordKey: 'cow' })] }, 422],
      [{ outcomes: [outcome(0, { sentenceId: 's1' })] }, 422],
      [{ outcomes: [outcome(0, { correct: 'yes' as unknown as boolean })] }, 400],
      [{ outcomes: [outcome(0, { detail: '<script>' })] }, 400],
      [{ outcomes: [outcome(0, { detail: 'complete' })] }, 422],
      [{ outcomes: Array.from({ length: 51 }, (_, i) => outcome(i)) }, 413],
      [{ outcomes: [outcome(0, { detail: 'x'.repeat(20_000) })] }, 413],
      [{ outcomes: [] }, 400],
    ];
    for (const [body, status] of cases) expect((await post(body)).status).toBe(status);
    expect((await post({ outcomes: [outcome(0)] }, '/api/progress/book-1/missing')).status).toBe(404);
    expect((await post({ outcomes: [outcome(0)] }, '/api/progress/Bad_Id/page-1')).status).toBe(400);
    expect(existsSync(file)).toBe(false);
  });
});

describe('word-centric aggregate (/api/progress/words)', () => {
  const plan2 = {
    sentences: [{ sentenceId: 's2', entities: [{ slug: 'calf', label: 'Calf' }], activities: [
      { id: 's2-a1', category: 'sound-association', mode: 'hear-and-find', entitySlug: 'calf' },
      { id: 's2-c1', category: 'color-and-paint', entitySlug: 'calf', correctColor: 'brown' },
    ] }],
  };
  const jobFor = (id: string, bookId: string) => {
    mkdirSync(join(root, '.generation', '_jobs', id), { recursive: true });
    writeFileSync(join(root, '.generation', '_jobs', id, 'job.json'), JSON.stringify({ id, bookId, pageId: 'page-1', status: 'ready' }));
  };
  const pkg = (book: string, p: unknown) => {
    mkdirSync(join(root, 'experiences', book, 'page-1'), { recursive: true });
    writeFileSync(join(root, 'experiences', book, 'page-1', 'experience.json'), JSON.stringify({ plan: p }));
  };
  const progressFile = (book: string) => join(root, '.generation', book, 'progress', 'page-1.jsonl');
  const words = async () => (await (await fetch(`${base}/api/progress/words`, { headers: auth })).json()).words as Array<{ word: string; label: string; skills: Array<Record<string, unknown>> }>;
  let store: ReturnType<typeof createProgressStore>;
  beforeEach(async () => {
    store = createProgressStore({ root });
    jobFor('job-a', 'book-1'); // parent-generated (book-1 package exists from the outer setup)
    jobFor('job-b', 'book-2');
    jobFor('job-failed', 'book-failed'); // failed job, no package: contributes nothing
    pkg('book-2', plan2);
    pkg('cli-fixture', plan); // no job record: excluded
    await store.append('book-1', 'page-1', [outcome(1, { correct: false }), outcome(2)]); // calf auditory: needs-practice at t=2
    await store.append('book-2', 'page-1', [outcome(10, { sessionId: 'later', id: 'later:s2-a1:0' }), outcome(11, { sessionId: 'color', id: 'color:s2-c1:0', activityId: 's2-c1', activityType: 'color-and-paint', skill: 'color-recognition', detail: 'green' })]);
    await store.append('cli-fixture', 'page-1', [outcome(50, { sessionId: 'cli', id: 'cli:s2-a1:0', correct: false })]);
  });

  it('requires the token for GET and DELETE', async () => {
    expect(requiresAuth('GET', '/api/progress/words')).toBe(true);
    expect(requiresAuth('DELETE', '/api/progress/words')).toBe(true);
    expect((await fetch(`${base}/api/progress/words`)).status).toBe(401);
    expect((await fetch(`${base}/api/progress/words`, { method: 'DELETE' })).status).toBe(401);
  });

  it('groups skills under one word, latest outcome wins across experiences, hides unattempted and excluded', async () => {
    const got = await words();
    expect(got.map((w) => w.word)).toEqual(['calf']); // hen is never practiced, so hidden; cli-fixture is excluded
    expect(got[0]!.label).toBe('Calf');
    expect(got[0]!.skills).toEqual([
      { skill: 'auditory-semantic', status: 'mastered', lastPracticedAt: new Date(Date.UTC(2025, 0, 1, 0, 0, 10)).toISOString(), source: { bookId: 'book-2', pageId: 'page-1' } },
      { skill: 'color-recognition', status: 'mastered', detail: 'brown', lastPracticedAt: new Date(Date.UTC(2025, 0, 1, 0, 0, 11)).toISOString(), source: { bookId: 'book-2', pageId: 'page-1' } },
    ]);
    expect(JSON.stringify(got)).not.toContain('cli-fixture');
  });

  it('an older experience does not override a newer one, and words sort alphabetically', async () => {
    await store.append('book-1', 'page-1', [outcome(90, { sessionId: 'hen', id: 'hen:s1-a1:0', activityId: 's1-a1', activityType: 'word-building', skill: 'spelling', wordKey: 'hen', sentenceId: 's1', correct: true, detail: 'complete' })]);
    await store.append('book-1', 'page-1', [outcome(95, { sessionId: 'newer', id: 'newer:s2-a1:0', correct: false })]);
    const got = await words();
    expect(got.map((w) => w.word)).toEqual(['calf', 'hen']);
    expect(got[0]!.skills[0]).toMatchObject({ skill: 'auditory-semantic', status: 'needs-practice', source: { bookId: 'book-1' } });
    expect(got[1]!.skills).toEqual([expect.objectContaining({ skill: 'spelling', status: 'mastered' })]);
  });

  it('DELETE clears parent-generated progress only', async () => {
    expect(await (await fetch(`${base}/api/progress/words`, { method: 'DELETE', headers: auth })).json()).toEqual({ deleted: 2 });
    expect(existsSync(progressFile('book-1'))).toBe(false);
    expect(existsSync(progressFile('book-2'))).toBe(false);
    expect(existsSync(progressFile('cli-fixture'))).toBe(true);
    expect(await words()).toEqual([]);
  });
});

describe('progress store', () => {
  it('survives a restart and ignores a corrupt trailing line', async () => {
    const a = createProgressStore({ root });
    await a.append('book-1', 'page-1', [outcome(0), outcome(1)]);
    const file = join(root, '.generation', 'book-1', 'progress', 'page-1.jsonl');
    appendFileSync(file, '{"id":"trunc'); // crash mid-write
    const b = createProgressStore({ root }); // new instance = restarted server
    expect((await b.read('book-1', 'page-1')).map((o) => o.id)).toEqual(['sess:s2-a1:0', 'sess:s2-a1:1']);
    expect(await b.append('book-1', 'page-1', [outcome(1), outcome(2)])).toEqual({ accepted: 1, duplicates: 1 });
    expect((await b.read('book-1', 'page-1')).map((o) => o.id)).toHaveLength(3);
  });

  // Feature: vocabulary-tracking, Property 2: Ingestion is idempotent
  // **Validates: Requirements 3.1, 3.4, 3.5**
  it('Property 2: ingesting a batch twice equals ingesting it once', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.record({ n: fc.nat(30), correct: fc.boolean() }), { minLength: 1, maxLength: 20 }),
        async (items) => {
          const dir = mkdtempSync(join(tmpdir(), 'p2-'));
          try {
            const batch = validateBatch({ outcomes: items.map((i) => outcome(i.n, { correct: i.correct })) }, plan as never);
            const once = createProgressStore({ root: dir });
            await once.append('b', 'p', batch);
            const twice = createProgressStore({ root: dir + '-x' });
            await twice.append('b', 'p', batch);
            await twice.append('b', 'p', batch);
            const ids = (await twice.read('b', 'p')).map((o) => o.id);
            expect(ids).toEqual((await once.read('b', 'p')).map((o) => o.id));
            expect(new Set(ids).size).toBe(ids.length);
          } finally {
            rmSync(dir, { recursive: true, force: true });
            rmSync(dir + '-x', { recursive: true, force: true });
          }
        },
      ),
      { numRuns: 40 },
    );
  });
});

describe('validateBatch with an extra verb/adjective spelling', () => {
  const extraPlan = { sentences: [{ sentenceId: 's1', activities: [{ id: 's1-a1', category: 'word-building', letterSequence: { letters: 'PECKED' }, wordType: 'verb', cue: 'The hen ____ the seeds.' }] }] };
  const o = (wordKey: string) => ({ id: 'x:s1-a1:1', sessionId: 'x', activityId: 's1-a1', sentenceId: 's1', skill: 'spelling', wordKey, correct: true, detail: 'complete', at: '2025-01-01T00:00:00Z' });
  it('accepts the surface form against the stored plan and rejects another form', () => {
    expect(validateBatch({ outcomes: [o('pecked')] }, extraPlan as never)).toHaveLength(1);
    expect(() => validateBatch({ outcomes: [o('peck')] }, extraPlan as never)).toThrow();
  });
});
