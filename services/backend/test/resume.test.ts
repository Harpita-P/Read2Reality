// Retry/resume of a generate phase, the concurrency cap in the Crew seeds and the plan-based requirement queue.
// Fake runner and temp-dir fixtures only: nothing paid, no Crew, no network.
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CharacterPersona, ScenePlan, StorybookAnalysis } from '@wonderpages/shared';
import { conductorSeed } from '../src/generation/crew';
import { requirementQueue } from '../src/generation/completion';
import { buildCostReport } from '../src/generation/costReport';
import { PERSONAS_SCHEMA_VERSION } from '../src/generation/conversationRequirements';
import { Ledger } from '../src/generation/ledger';
import { pageRequirements } from '../src/generation/narration';
import { recordAnalysis, recordPlan, recordStory } from '../src/generation/page';
import { bookPaths } from '../src/generation/paths';
import { assertGenerateApprovals } from '../src/generation/resume';
import { defaultRunConfig, effectiveConcurrency, readRunConfig, revokeAllApprovals, setConversationApproval, setConversationEnabled, writeRunConfig } from '../src/generation/runConfig';
import { JobManager, type JobRunner, type StartSpec } from '../src/jobs';
import { pipelineOptions, type PipelineRef } from '../src/jobs/pipeline';

const repo = join(__dirname, '..', '..', '..');
const fx = (n: string) => join(repo, 'packages/generation-engine/test/fixtures/live-pipeline', n);
const farmPlan = JSON.parse(readFileSync(fx('farm-scene-plan.json'), 'utf8')) as ScenePlan;
const farmAnalysis = JSON.parse(readFileSync(fx('farm-analysis.json'), 'utf8')) as StorybookAnalysis;
const BOOK = 'farm-book';
const PAGE = 'page-1';

class FakeRunner implements JobRunner {
  started: StartSpec[] = [];
  alive = new Set<number>();
  private next = 1000;
  start(spec: StartSpec) {
    this.started.push(spec);
    this.alive.add(this.next);
    return { pid: this.next++ };
  }
  isAlive(pid: number) {
    return this.alive.has(pid);
  }
  kill(pid: number) {
    this.alive.delete(pid);
  }
  async exec() {
    return { code: 0, stdout: '{}' };
  }
}

const persona = (slug: string): CharacterPersona => ({
  entityRef: slug,
  storyContext: `The ${slug} is in the story.`,
  attributes: ['small'],
  personality: 'gentle',
  style: 'short',
  knowledgeDomains: ['farm'],
  boundaries: ['none'],
  voice: { voiceId: 'v-1', modelId: 'eleven_multilingual_v2', description: 'soft', settings: { speed: 0.95, stability: 0.5, similarityBoost: 0.75, style: 0.3 } },
  greeting: `Hi, I am the ${slug}!`,
});

let dir: string;
let runner: FakeRunner;
let jobs: JobManager;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'wp-resume-'));
  runner = new FakeRunner();
  const ref: PipelineRef = {};
  jobs = new JobManager({ root: dir, runner, pollMs: 0, ...pipelineOptions(dir, ref) });
  ref.manager = jobs;
});
afterEach(() => {
  jobs.close();
  rmSync(dir, { recursive: true, force: true });
});

function setup(o: { conversations?: boolean } = {}) {
  const paths = bookPaths(dir, BOOK);
  const ledger = new Ledger(paths.ledger, paths.lock, BOOK);
  const c = defaultRunConfig(BOOK);
  c.budget = { ...c.budget, maxMeshyCredits: 150, maxSounds: 1, maxNarrationCharacters: 0 };
  writeRunConfig(paths, c);
  recordStory(paths, PAGE, 'The hens were sleeping on their nests.');
  recordAnalysis(paths, PAGE, farmAnalysis);
  recordPlan(paths, PAGE, farmPlan, ledger);
  if (o.conversations) {
    writeFileSync(join(paths.page(PAGE), 'features.json'), JSON.stringify({ narration: false, discoveries: false, activities: true, conversations: true }));
    writeFileSync(join(paths.page(PAGE), 'personas.json'), JSON.stringify({ schemaVersion: PERSONAS_SCHEMA_VERSION, bookId: BOOK, pageId: PAGE, voiceListHash: 'x', personas: [persona('bat')] }));
    setConversationEnabled(paths, BOOK, PAGE, true);
  }
  return { paths, ledger };
}

/** Marks one requirement as finished with a real cached file. */
function succeed(paths: ReturnType<typeof bookPaths>, ledger: Ledger, key: string, credits = 30) {
  const f = join(paths.book, 'cache', `${key.split(':').pop()}.bin`);
  mkdirSync(join(f, '..'), { recursive: true });
  writeFileSync(f, 'done');
  ledger.update((l) => {
    const e = l.entries[key]!;
    e.status = 'succeeded';
    e.attempts = 1;
    e.cost = e.kind === 'asset' ? { meshyCredits: credits } : e.kind === 'sound' ? { sounds: 1 } : { narrationCharacters: 5 };
    e.file = { path: f, sha256: createHash('sha256').update('done').digest('hex'), bytes: 4 };
  });
}

const assetKeys = (paths: ReturnType<typeof bookPaths>) => pageRequirements(paths, BOOK, PAGE, farmPlan).filter((r) => r.inputs.kind === 'asset').map((r) => r.key);

function failedGenerateJob(status: 'failed' | 'cancelled') {
  const job = jobs.create({ bookId: BOOK, pageId: PAGE, autoStart: false });
  return jobs.transition(job.id, status, { phase: 'generate' });
}

describe('retry of a generate phase', () => {
  it.each(['failed', 'cancelled'] as const)('%s with revoked approvals returns to awaiting-approval and spawns nothing', (status) => {
    const { paths, ledger } = setup();
    const [a, b, c] = assetKeys(paths);
    succeed(paths, ledger, a!);
    ledger.update((l) => {
      Object.assign(l.entries[b!]!, { status: 'submitted', phase: 'refine', attempts: 1, providerTaskIds: { preview: 'p-1', refine: 'r-1' }, reservation: { meshyCredits: 30 } });
      Object.assign(l.entries[c!]!, { status: 'submitted', phase: 'preview', attempts: 1, providerTaskIds: { preview: 'p-2' }, reservation: { meshyCredits: 30 } });
    });
    const before = readFileSync(paths.ledger, 'utf8');
    const job = failedGenerateJob(status);
    const out = jobs.retry(job.id);
    expect(out.status).toBe('awaiting-approval');
    expect(out.approvalNonce).toBeTruthy();
    expect(out.retryReason).toBe('approvals-revoked');
    expect(runner.started).toHaveLength(0);
    expect(readFileSync(paths.ledger, 'utf8')).toBe(before); // re-pricing is read-only
    // Only the remaining work: one reused, one refine-only resume, one preview-phase resume, the rest new.
    const r = out.costReport!;
    const rows = Object.fromEntries(r.requirements.map((x) => [x.key, x]));
    expect(rows[a!]).toMatchObject({ status: 'reused', estCredits: 0 });
    expect(rows[b!]).toMatchObject({ status: 'resume', estCredits: 0 });
    expect(rows[c!]).toMatchObject({ status: 'resume', estCredits: 10 });
    const total = assetKeys(paths).length;
    expect(r.totals).toMatchObject({ newMeshyAssets: total - 3, reusedAssets: 1, resumingAssets: 2, meshyCredits: (total - 3) * 30 });
    // The reservations of the two in-flight assets are already in alreadySpent, so they are not priced again.
    expect(r.alreadySpent.meshyCredits).toBe(30 + 30 + 30);
    expect(r.suggestedCaps.maxMeshyCredits).toBe((total - 3) * 30);
  });

  it('approve then starts the generate command; a double approve is rejected; maxConcurrency is kept', async () => {
    const { paths } = setup({ conversations: true });
    const c = readRunConfig(paths, BOOK);
    c.budget.maxConcurrency = 1;
    writeRunConfig(paths, c);
    const job = failedGenerateJob('failed');
    const out = jobs.retry(job.id);
    const r = out.costReport!;
    // Greetings and fallbacks are priced even though conversation approval is off.
    expect(r.requirements.filter((x) => x.role === 'greeting' || x.role === 'fallback')).toHaveLength(2);
    expect(r.totals.greetingCharacters).toBeGreaterThan(0);
    const body = { nonce: out.approvalNonce, maxMeshyCredits: r.suggestedCaps.maxMeshyCredits, maxElevenLabsCharacters: 0, maxSounds: r.suggestedCaps.maxSounds, conversations: true };
    const results = await Promise.allSettled([jobs.approve(job.id, body), jobs.approve(job.id, body)]);
    expect(results.map((x) => x.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(runner.started).toHaveLength(1);
    expect(runner.started[0]!.argv).toEqual(expect.arrayContaining(['crew', '--phase', 'generate', '--revoke-approvals-after']));
    expect(jobs.load(job.id).status).toBe('generating');
    const after = readRunConfig(paths, BOOK);
    expect(after.budget.maxConcurrency).toBe(1);
    expect(after.approvals.meshy).toBe(true);
    // A third attempt cannot start another child.
    await expect(jobs.approve(job.id, body)).rejects.toMatchObject({ status: 409 });
    expect(runner.started).toHaveLength(1);
  });

  it('starts directly when only finished work and packaging are left', () => {
    const { paths, ledger } = setup();
    for (const r of pageRequirements(paths, BOOK, PAGE, farmPlan)) succeed(paths, ledger, r.key);
    const job = failedGenerateJob('failed');
    const out = jobs.retry(job.id);
    expect(out.status).toBe('generating');
    expect(runner.started).toHaveLength(1);
  });

  it('asks for a reconcile when only uncertain submissions remain', () => {
    const { paths, ledger } = setup();
    const keys = pageRequirements(paths, BOOK, PAGE, farmPlan).map((r) => r.key);
    keys.forEach((k, i) => (i === 0 ? ledger.update((l) => void (l.entries[k]!.status = 'ambiguous')) : succeed(paths, ledger, k)));
    const job = failedGenerateJob('failed');
    const out = jobs.retry(job.id);
    expect(out.status).toBe('failed');
    expect(out.error?.code).toBe('RECONCILE_REQUIRED');
    expect(runner.started).toHaveLength(0);
  });

  it('refuses while a previous child is alive', () => {
    setup();
    const job = jobs.create({ bookId: BOOK, pageId: PAGE, autoStart: false });
    jobs.transition(job.id, 'failed', { phase: 'generate', pid: 4242 });
    runner.alive.add(4242);
    expect(() => jobs.retry(job.id)).toThrowError(expect.objectContaining({ code: 'JOB_RUNNING' }));
    expect(runner.started).toHaveLength(0);
  });

  it('keeps the plan phase behavior: a failed plan retries planning, a cancelled one cannot be retried', () => {
    setup();
    const a = jobs.create({ bookId: BOOK, pageId: PAGE, autoStart: false });
    jobs.transition(a.id, 'failed', {});
    expect(jobs.retry(a.id).status).toBe('planning');
    expect(runner.started[0]!.argv).toEqual(expect.arrayContaining(['crew', '--phase', 'plan']));
    jobs.cancel(a.id);
    expect(() => jobs.retry(a.id)).toThrowError(expect.objectContaining({ status: 409 }));
  });
});

describe('generate guard', () => {
  it('refuses a run whose workers could only skip, and starts none', () => {
    const { paths, ledger } = setup();
    expect(() => assertGenerateApprovals(paths, BOOK, PAGE, ledger)).toThrowError(expect.objectContaining({ code: 'APPROVAL_REQUIRED' }));
    const job = jobs.create({ bookId: BOOK, pageId: PAGE, autoStart: false });
    jobs.transition(job.id, 'failed', { phase: 'generate' });
    // Direct start path (fallback) goes through the same hook.
    expect(() => jobs.fallbackDirect(job.id)).toThrowError(expect.objectContaining({ code: 'APPROVAL_REQUIRED' }));
    expect(runner.started).toHaveLength(0);
    const c = readRunConfig(paths, BOOK);
    c.approvals.meshy = true;
    writeRunConfig(paths, c);
    expect(() => assertGenerateApprovals(paths, BOOK, PAGE, ledger)).not.toThrow();
  });
});

describe('concurrency cap', () => {
  const capped = (n: number | undefined) => {
    const { paths } = setup();
    if (n !== undefined) {
      const c = readRunConfig(paths, BOOK);
      c.budget.maxConcurrency = n as 1 | 2;
      writeRunConfig(paths, c);
    }
    return paths;
  };
  it.each([undefined, 'plan', 'generate'] as const)('phase %s seed follows run.json (1 and 2)', (phase) => {
    const one = conductorSeed(capped(1), BOOK, PAGE, phase);
    expect(one).toContain('concurrency_cap=1');
    expect(one).toContain('strictly one at a time');
    expect(one).not.toMatch(/\b(2 items|two running|at most two|pair)/i);
    expect(one).not.toContain('concurrency_cap=2');
    const two = conductorSeed(capped(2), BOOK, PAGE, phase);
    expect(two).toContain('concurrency_cap=2');
    expect(two).toContain('Never run more than 2 items at once');
  });
  it('treats a missing run.json as 2, an invalid one as 1, and scales the time estimate', () => {
    const paths = bookPaths(dir, 'other-book');
    expect(effectiveConcurrency(paths, 'other-book')).toBe(2);
    const p = capped(2);
    const ledger = new Ledger(p.ledger, p.lock, BOOK);
    const two = buildCostReport(p, PAGE, ledger).estimatedMinutes;
    const c = readRunConfig(p, BOOK);
    c.budget.maxConcurrency = 1;
    writeRunConfig(p, c);
    const one = buildCostReport(p, PAGE, ledger).estimatedMinutes;
    expect(one).toBeGreaterThan(two);
    writeFileSync(p.runConfig, '{ not json');
    expect(effectiveConcurrency(p, BOOK)).toBe(1);
  });
});

describe('queue membership follows the plan, not the approvals', () => {
  it('keeps the greeting and fallback lines after approvals are revoked', () => {
    const { paths, ledger } = setup({ conversations: true });
    const base = pageRequirements(paths, BOOK, PAGE, farmPlan);
    expect(base.filter((r) => r.role)).toHaveLength(2); // enabled for the page, approval still off
    const c = readRunConfig(paths, BOOK);
    setConversationApproval(c, true);
    writeRunConfig(paths, c);
    expect(pageRequirements(paths, BOOK, PAGE, farmPlan).map((r) => r.key)).toEqual(base.map((r) => r.key));
    revokeAllApprovals(paths, BOOK);
    expect(pageRequirements(paths, BOOK, PAGE, farmPlan).map((r) => r.key)).toEqual(base.map((r) => r.key));
    const q = requirementQueue(paths, PAGE, ledger, 0);
    expect(q.items.filter((i) => i.role === 'greeting' || i.role === 'fallback')).toHaveLength(2);
  });
  it('leaves a page without personas unchanged', () => {
    const { paths } = setup();
    expect(pageRequirements(paths, BOOK, PAGE, farmPlan).some((r) => r.role)).toBe(false);
  });
});
