// EventNormalizer, event store and SSE against small fixed fixture dirs (Crew goal dir with conductor.json and
// two items with jsonl logs, worker transcript stubs, a generation ledger). No Crew, Kiro or provider is run.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, appendFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { JobEvent } from '@wonderpages/shared';
import { EventNormalizer } from '../src/events/normalizer';
import { JobEventStore } from '../src/events/store';
import type { JobRunner, StartSpec } from '../src/jobs';
import type { JobState } from '../src/jobs/types';
import { createApiServer, type ApiServer } from '../src/server';
import { createPreviewSigner } from '../src/server/previews';

const BOOK = 'farm-book';
const PAGE = 'page-1';
const START = '2026-12-01T15:00:00.000Z'; // = 10:00:00-05:00
const SECRET = 'SECRET PROMPT TEXT do not leak';

let dir: string;
let crew: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'wp-events-'));
  crew = join(dir, 'crew');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const write = (file: string, data: unknown) => {
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, typeof data === 'string' ? data : JSON.stringify(data));
};
const jsonl = (rows: unknown[]) => rows.map((r) => JSON.stringify(r)).join('\n') + '\n';

function conductor(name: string, goal: string, createdAt: string) {
  write(join(crew, 'work-ledger', name, 'conductor.json'), { goal, created_at: createdAt, goal_id: name, schema: 1, slot_key: 'chat-1-100' });
}
function transcript(slot: string, agent: string, extra: unknown[] = [], closed = false) {
  write(join(crew, 'sessions', `dashboard_${slot}.jsonl`), jsonl([{ _type: 'metadata', agent, project: dir, closed }, ...extra]));
}

/** The fixture goal: an analysis item (closed with a report and verdict) and a planning item (open; its worker replied). */
function fixtureCrew() {
  conductor('chat-1-100-aaaa', 'Outcome: x.\nPlan the WonderPages experience for farm-book/page-1', '2026-12-01T10:00:05-05:00');
  const items = join(crew, 'work-ledger', 'chat-1-100-aaaa', 'items');
  write(
    join(items, 'it_a.jsonl'),
    jsonl([
      { id: 'a1', ts: '2026-12-01T10:00:10-05:00', item_id: 'it_a', kind: 'create', status: null, text: 'analysis' },
      { id: 'a2', ts: '2026-12-01T10:00:11-05:00', item_id: 'it_a', kind: 'bind', status: null, text: 'chat-2-200-deadbeef' },
      { id: 'a3', ts: '2026-12-01T10:00:30-05:00', item_id: 'it_a', kind: 'report', status: 'done', text: `${SECRET} /Users/me/project/.generation/farm-book/x.json` },
      { id: 'a4', ts: '2026-12-01T10:00:31-05:00', item_id: 'it_a', kind: 'verdict', status: null, text: 'pass' },
      { id: 'a5', ts: '2026-12-01T10:00:32-05:00', item_id: 'it_a', kind: 'close', status: null, text: 'accepted' },
    ]),
  );
  write(
    join(items, 'it_b.jsonl'),
    jsonl([
      { id: 'b1', ts: '2026-12-01T10:01:00-05:00', item_id: 'it_b', kind: 'create', status: null, text: 'planning' },
      { id: 'b2', ts: '2026-12-01T10:01:01-05:00', item_id: 'it_b', kind: 'bind', status: null, text: 'chat-3-300-cafef00d' },
    ]),
  );
  transcript('chat-2-200', 'storybook-analyst', [{ role: 'user', content: SECRET }, { role: 'assistant', content: 'SECRET REPLY' }], true);
  transcript('chat-3-300', 'scene-architect', [{ role: 'user', content: SECRET }, { role: 'assistant', content: 'SECRET REPLY' }]);
}

function fixtureLedger() {
  const entry = (key: string, id: string, status: string, updatedAt: string, file?: unknown) => ({
    key,
    kind: 'asset',
    inputs: { kind: 'asset', assetId: id, prompt: SECRET, heightMeters: 1 },
    status,
    attempts: 1,
    providerTaskIds: {},
    cost: status === 'succeeded' ? { meshyCredits: 30 } : {},
    pageIds: [PAGE],
    updatedAt,
    ...(file ? { file } : {}),
  });
  write(join(dir, '.generation', BOOK, 'ledger.json'), {
    schemaVersion: 'generation-ledger.v1',
    bookId: BOOK,
    entries: {
      'farm-book:asset:hen': entry('farm-book:asset:hen', 'hen', 'succeeded', '2026-12-01T14:00:00.000Z', { path: join(dir, '.generation', BOOK, 'cache', 'assets', 'hen123.glb'), sha256: 'abc', bytes: 3 }),
      'farm-book:asset:barn': entry('farm-book:asset:barn', 'barn', 'pending', '2026-12-01T15:00:20.000Z'),
    },
  });
}

const job = (over: Partial<JobState> = {}): JobState => ({
  id: 'job-fixture',
  bookId: BOOK,
  pageId: PAGE,
  mode: 'crew',
  status: 'planning',
  phase: 'plan',
  input: { kind: 'text' },
  features: {},
  createdAt: START,
  updatedAt: '2026-12-01T15:00:01.000Z',
  startedAt: START,
  ...over,
});

function run(j: JobState = job(), store = new JobEventStore(join(dir, '_jobs', j.id))) {
  const n = new EventNormalizer({ root: dir, store, crewHome: crew, now: () => new Date('2026-12-01T15:05:00.000Z') });
  n.tick(j);
  return { n, store };
}
const brief = (e: JobEvent): string => {
  switch (e.type) {
    case 'stage-changed': return `stage:${e.stage}@${e.source}`;
    case 'job-state': return `job:${e.status}/${e.mode}`;
    case 'item-created': return `item+:${e.title}${e.agent ? `:${e.agent}` : ''}`;
    case 'item-status': return `item:${e.itemId}:${e.status}${e.outcome ? `:${e.outcome}` : ''}`;
    case 'agent-started': return `start:${e.agent}`;
    case 'agent-finished': return `finish:${e.agent}:${e.outcome}@${e.source}`;
    case 'requirement-status': return `req:${e.label}:${e.status}:reused=${e.reused}`;
    case 'artifact-ready': return `artifact:${e.kind}:${e.label}`;
    case 'cost-update': return `cost:${e.meshyCredits}`;
    case 'error': return `error:${e.code}`;
  }
};

describe('EventNormalizer (fixtures)', () => {
  it('emits the exact event sequence from the Crew goal, transcripts, generation ledger and job state', () => {
    fixtureCrew();
    fixtureLedger();
    const { store } = run();
    expect(store.since(0).map(brief)).toEqual([
      'stage:planning@job',
      'job:planning/crew',
      'stage:analysis@crew-ledger',
      'item+:analysis:storybook-analyst',
      'item:it_a:bound',
      'start:storybook-analyst',
      'item:it_a:reported:done',
      'item:it_a:closed:done',
      'finish:storybook-analyst:done@crew-ledger',
      'stage:planning@crew-ledger',
      'item+:planning:scene-architect',
      'item:it_b:bound',
      'start:scene-architect',
      'finish:scene-architect:unknown@crew-transcript', // the open item's worker replied and went idle
      'req:hen:succeeded:reused=true', // succeeded before the run started
      'artifact:model:hen',
      'req:barn:pending:reused=false',
      'cost:30',
    ]);
    const ids = store.since(0).map((e) => e.id);
    expect(ids).toEqual(ids.map((_, i) => i + 1)); // monotonic from 1
  });

  it('dedupes: a second tick and a restart (new normalizer, reloaded log) add nothing; a new line adds only itself', () => {
    fixtureCrew();
    fixtureLedger();
    const { n, store } = run();
    const count = store.since(0).length;
    n.tick(job());
    expect(store.since(0)).toHaveLength(count);
    const restarted = run(job(), new JobEventStore(join(dir, '_jobs', 'job-fixture')));
    expect(restarted.store.since(0)).toHaveLength(count);
    appendFileSync(join(crew, 'work-ledger', 'chat-1-100-aaaa', 'items', 'it_b.jsonl'), JSON.stringify({ id: 'b3', ts: '2026-12-01T10:02:00-05:00', item_id: 'it_b', kind: 'close', status: null, text: 'accepted' }) + '\n');
    restarted.n.tick(job());
    // The transcript already reported the planner finished (same dedupe key), so only the item-status is new.
    expect(restarted.store.since(count).map(brief)).toEqual(['item:it_b:closed:done']);
  });

  it('Last-Event-ID resume returns only later events, in order', () => {
    fixtureCrew();
    const { store } = run();
    const all = store.since(0);
    expect(store.since(5).map((e) => e.id)).toEqual(all.slice(5).map((e) => e.id));
    expect(store.since(all.length)).toEqual([]);
  });

  it('matches the exact goal over a newer loose mention and ignores a stale older goal', () => {
    fixtureCrew();
    conductor('chat-0-50-stale', 'Plan the WonderPages experience for farm-book/page-1', '2026-11-30T10:00:00-05:00'); // before the run
    conductor('chat-9-900-loose', 'notes about farm-book and page-1', '2026-12-01T10:30:00-05:00'); // newer, but not the phase phrase
    conductor('chat-8-800-other', 'Generate the WonderPages experience for farm-book/page-1', '2026-12-01T10:40:00-05:00'); // other phase
    write(join(crew, 'work-ledger', 'chat-9-900-loose', 'items', 'it_z.jsonl'), jsonl([{ id: 'z1', ts: '2026-12-01T10:31:00-05:00', item_id: 'it_z', kind: 'create', status: null, text: 'asset wrong' }]));
    write(join(crew, 'work-ledger', 'chat-0-50-stale', 'items', 'it_y.jsonl'), jsonl([{ id: 'y1', ts: '2026-11-30T10:01:00-05:00', item_id: 'it_y', kind: 'create', status: null, text: 'asset stale' }]));
    const titles = run().store.since(0).filter((e) => e.type === 'item-created').map((e) => (e as Extract<JobEvent, { type: 'item-created' }>).title);
    expect(titles).toEqual(['analysis', 'planning']);
  });

  it('with only a loose match it still follows that goal, and with no Crew dir at all it emits job and ledger events only', () => {
    conductor('chat-9-900-loose', 'notes about farm-book and page-1', '2026-12-01T10:30:00-05:00');
    write(join(crew, 'work-ledger', 'chat-9-900-loose', 'items', 'it_z.jsonl'), jsonl([{ id: 'z1', ts: '2026-12-01T10:31:00-05:00', item_id: 'it_z', kind: 'create', status: null, text: 'asset hen' }]));
    expect(run().store.since(0).some((e) => e.type === 'item-created')).toBe(true);
    rmSync(crew, { recursive: true, force: true });
    fixtureLedger();
    const store = new JobEventStore(join(dir, '_jobs', 'other'));
    const n = new EventNormalizer({ root: dir, store, crewHome: join(dir, 'missing-crew') });
    expect(() => n.tick(job({ id: 'other' }))).not.toThrow();
    expect(store.since(0).map((e) => e.source)).not.toContain('crew-ledger');
    expect(store.since(0).some((e) => e.type === 'requirement-status')).toBe(true);
  });

  it('never leaks prompt or reply text, session ids or filesystem paths', () => {
    fixtureCrew();
    fixtureLedger();
    write(join(dir, '.generation', BOOK, 'results', 'r1.json'), { key: 'farm-book:asset:barn', status: 'skipped', code: 'APPROVAL_REQUIRED', message: `not approved for ${dir}/.generation/run.json`, updatedAt: '2026-12-01T15:00:40.000Z' });
    const { store } = run(job({ error: { code: 'CHILD_EXIT', message: `failed in ${dir}/x/y/z` } }));
    const text = JSON.stringify(store.since(0));
    for (const bad of ['SECRET', 'chat-2-200', 'chat-3-300', 'deadbeef', dir, '/Users/', '.generation', 'sessions']) expect(text).not.toContain(bad);
    expect(store.since(0).filter((e) => e.type === 'error').map((e) => (e as { message: string }).message)).toContain('not approved for [path]');
  });

  it('Direct mode emits job and generation events only: no Crew source is read and no agent event is invented', () => {
    fixtureCrew();
    fixtureLedger();
    const { store } = run(job({ mode: 'direct' }));
    const types = new Set(store.since(0).map((e) => e.type));
    for (const t of ['agent-started', 'agent-finished', 'item-created', 'item-status']) expect(types.has(t as never)).toBe(false);
    expect(store.since(0).find((e) => e.type === 'job-state')).toMatchObject({ mode: 'direct' });
    expect(types.has('requirement-status')).toBe(true);
  });

  it('artifact previewPath is a logical path the signer accepts (never a filesystem path)', async () => {
    fixtureCrew();
    fixtureLedger();
    mkdirSync(join(dir, '.generation', BOOK, 'cache', 'assets'), { recursive: true });
    writeFileSync(join(dir, '.generation', BOOK, 'cache', 'assets', 'hen123.glb'), 'glb');
    const { store } = run();
    const a = store.since(0).find((e) => e.type === 'artifact-ready') as Extract<JobEvent, { type: 'artifact-ready' }>;
    expect(a.previewPath).toBe('cache/farm-book/assets/hen123.glb');
    const signed = await createPreviewSigner({ root: dir }).sign(a.previewPath);
    expect(signed.token).toBeTruthy();
  });

  it('activity summarizes stage, active agents and counts', () => {
    fixtureCrew();
    fixtureLedger();
    const { n } = run();
    expect(n.activity()).toMatchObject({ stage: 'planning', itemsTotal: 2, itemsClosed: 1, activeAgents: [], requirementsTotal: 2, requirementsDone: 1 });
  });
});

describe('SSE endpoint', () => {
  class Runner implements JobRunner {
    start(_s: StartSpec) {
      return { pid: 4242 };
    }
    isAlive() {
      return true;
    }
    kill() {}
    async exec() {
      return { code: 0, stdout: '{}' };
    }
  }
  let api: ApiServer;
  let base: string;
  const TOKEN = 'tok-0123456789abcdef';
  beforeEach(async () => {
    fixtureCrew();
    api = createApiServer({ root: dir, port: 0, token: TOKEN, lan: () => [], jobOptions: { runner: new Runner(), pollMs: 0 }, events: { crewHome: crew, pollMs: 0, heartbeatMs: 40 } });
    await new Promise<void>((r) => api.server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(api.server.address() as AddressInfo).port}`;
    api.deps.port = (api.server.address() as AddressInfo).port;
  });
  afterEach(() => api.close());

  async function readSome(url: string, headers: Record<string, string>, until: (text: string) => boolean): Promise<string> {
    const ac = new AbortController();
    const res = await fetch(url, { headers, signal: ac.signal });
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    const reader = res.body!.getReader();
    let text = '';
    const t0 = Date.now();
    while (!until(text) && Date.now() - t0 < 3000) {
      const { value, done } = await reader.read();
      if (done) break;
      text += new TextDecoder().decode(value);
    }
    ac.abort();
    return text;
  }
  const idsOf = (text: string) => [...text.matchAll(/^id: (\d+)$/gm)].map((m) => Number(m[1]));

  it('streams stored events, resumes after Last-Event-ID, sends heartbeats, and needs the token', async () => {
    const created = api.deps.jobs.create({ bookId: BOOK, pageId: PAGE, autoStart: false });
    expect((await fetch(`${base}/api/jobs/${created.id}/events`)).status).toBe(401);
    expect((await fetch(`${base}/api/jobs/job-nope/events?token=${TOKEN}`)).status).toBe(404);
    const full = await readSome(`${base}/api/jobs/${created.id}/events?token=${TOKEN}`, {}, (t) => t.includes(': hb'));
    const all = idsOf(full);
    expect(all.length).toBeGreaterThan(0);
    expect(full).toContain('retry: 3000');
    expect(full).toContain(': hb');
    expect(full).toMatch(/data: \{"type":"job-state"/);
    const resumed = await readSome(`${base}/api/jobs/${created.id}/events`, { Authorization: `Bearer ${TOKEN}`, 'Last-Event-ID': String(all[0]) }, (t) => t.includes(': hb'));
    expect(idsOf(resumed)).toEqual(all.slice(1));
    // The snapshot carries the activity summary.
    const snap = (await (await fetch(`${base}/api/jobs/${created.id}`, { headers: { Authorization: `Bearer ${TOKEN}` } })).json()) as Record<string, any>;
    expect(snap.activity.lastEventId).toBe(all.at(-1));
    expect(snap.mode).toBe('crew');
  });
});
