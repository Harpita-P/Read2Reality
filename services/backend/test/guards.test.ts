// Deterministic Crew guards: exact specialist seeds, planner retry, per-run requirement queue and
// the package completion check. No network, no provider calls.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ScenePlan, StorybookAnalysis } from '@wonderpages/shared';
import { MAX_PLAN_ATTEMPTS, PlanAttempts, retrySeed } from '../src/generation/attempts';
import { agentForKind, assertQueueComplete, requirementQueue } from '../src/generation/completion';
import { assertExactSeed, seedBody, WORKER_BUDGET_LINE } from '../src/generation/crewSessions';
import { Ledger } from '../src/generation/ledger';
import { planningSeed, readPlan, readRunStartMs, recordAnalysis, recordPlan, writeRunMarker } from '../src/generation/page';
import { bookPaths } from '../src/generation/paths';
import { defaultRunConfig } from '../src/generation/runConfig';
import { runAssetStep, runSoundStep, type StepContext } from '../src/generation/steps';
import { planningDispatchSeed, submitPlan } from '../src/generation/submit';

const repo = join(__dirname, '..', '..', '..');
const fx = (n: string) => readFileSync(join(repo, 'packages/generation-engine/test/fixtures/live-pipeline', n), 'utf8');
const analysis = JSON.parse(fx('farm-analysis.json')) as StorybookAnalysis;
const farmPlan = JSON.parse(fx('farm-scene-plan.json')) as ScenePlan;
const validReply = fx('farm-intent.json');

const BOOK = 'farm-book';
const PAGE = 'page-1';
const ENVELOPE = (from: string) => `[sent by session ${from} via session_send]\n\n`;

let dir: string;
let home: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'wp-guards-'));
  home = join(dir, 'crew-home');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function worker(slot: string, agent: string, received: string, reply: string | undefined) {
  mkdirSync(join(home, 'sessions'), { recursive: true });
  const rows: unknown[] = [{ _type: 'metadata', agent, project: dir }, { role: 'user', content: ENVELOPE('chat-1-1') + received }];
  if (reply !== undefined) rows.push({ role: 'tool', content: 'Tool: x' }, { role: 'assistant', content: reply });
  writeFileSync(join(home, 'sessions', `dashboard_${slot}.jsonl`), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
}

describe('assertExactSeed', () => {
  const seed = '<story_text>\n[{"id":"s1","text":"A cat sat."}]\n</story_text>';
  it('accepts the seed after Crew\'s envelope and budget line and returns its sha256', () => {
    const msg = ENVELOPE('chat-4-9') + WORKER_BUDGET_LINE + seed;
    expect(seedBody(msg)).toBe(seed);
    expect(assertExactSeed(msg, [seed])).toMatch(/^[0-9a-f]{64}$/);
  });
  it('rejects any alteration, including whitespace, with both digests and the first differing offset', () => {
    for (const bad of [seed.replace('cat', 'dog'), seed + '\n', seed.slice(0, -1), ' ' + seed]) {
      try {
        assertExactSeed(WORKER_BUDGET_LINE + bad, [seed]);
        expect.unreachable();
      } catch (e) {
        expect(e).toMatchObject({ code: 'SEED_MISMATCH' });
        const d = (e as { details: Record<string, unknown> }).details;
        expect(d.receivedSha256).not.toBe((d.expectedSha256 as string[])[0]);
        expect(typeof d.firstDifferenceAt).toBe('number');
      }
    }
  });
});

describe('PlanAttempts', () => {
  it('allows one corrected retry and then refuses', () => {
    const a = new PlanAttempts();
    const err = Object.assign(new Error('x'), { code: 'SCHEMA_INVALID', details: { issues: [{ path: '$.a', message: 'bad' }] } });
    expect(a.expectedSeed('p', 'BASE')).toBe('BASE');
    expect(a.recordRejection('p', err as never)).toEqual({ attempt: 1, retryAllowed: true });
    expect(a.expectedSeed('p', 'BASE')).toBe(retrySeed('BASE', '$.a: bad'));
    expect(a.recordRejection('p', err as never)).toEqual({ attempt: MAX_PLAN_ATTEMPTS, retryAllowed: false });
    expect(() => a.expectedSeed('p', 'BASE')).toThrowError(expect.objectContaining({ code: 'PLAN_ATTEMPTS_EXHAUSTED' }));
    expect(a.expectedSeed('other-page', 'BASE')).toBe('BASE');
  });
});

describe('submitPlan: exact seed and the one-retry rule', () => {
  function setup() {
    const paths = bookPaths(dir, BOOK);
    const ledger = new Ledger(paths.ledger, paths.lock, BOOK);
    recordAnalysis(paths, PAGE, analysis);
    return { paths, ledger, attempts: new PlanAttempts() };
  }

  it('accepts a worker that received the exact seed, records the plan and its requirements', () => {
    const { paths, ledger, attempts } = setup();
    worker('chat-2-1', 'scene-architect', planningDispatchSeed(paths, PAGE, attempts), validReply);
    const r = submitPlan(paths, PAGE, ledger, 'chat-2-1', attempts, home);
    expect(r.attempt).toBe(1);
    expect(r.seedSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(readPlan(paths, PAGE).sentences.length).toBeGreaterThan(0);
    expect(Object.keys(ledger.read().entries).length).toBeGreaterThan(0);
  });

  it('rejects a seed the conductor changed, even when the reply is valid, and does not record a plan', () => {
    const { paths, ledger, attempts } = setup();
    const altered = planningDispatchSeed(paths, PAGE, attempts).replace('flew', 'flies');
    worker('chat-2-1', 'scene-architect', altered, validReply);
    expect(() => submitPlan(paths, PAGE, ledger, 'chat-2-1', attempts, home)).toThrowError(expect.objectContaining({ code: 'SEED_MISMATCH', details: expect.objectContaining({ attempt: 1, retryAllowed: true }) }));
    expect(() => readPlan(paths, PAGE)).toThrowError(expect.objectContaining({ code: 'MISSING_PLAN' }));
  });

  it('failure -> one re-dispatch with the issues appended -> acceptance', () => {
    const { paths, ledger, attempts } = setup();
    worker('chat-2-1', 'scene-architect', planningDispatchSeed(paths, PAGE, attempts), JSON.stringify({ schemaVersion: 'scene-plan.agent.v1' }));
    let failure: { code: string; details: Record<string, unknown> } | undefined;
    try {
      submitPlan(paths, PAGE, ledger, 'chat-2-1', attempts, home);
    } catch (e) {
      failure = e as never;
    }
    expect(failure?.details).toMatchObject({ attempt: 1, retryAllowed: true });
    const retry = planningDispatchSeed(paths, PAGE, attempts);
    expect(retry).toContain(WORKER_BUDGET_LINE + planningSeed(paths, PAGE));
    expect(retry).toContain('Your previous reply was rejected: ');
    // The first worker's session no longer matches the expected (retry) seed.
    expect(() => submitPlan(paths, PAGE, ledger, 'chat-2-1', attempts, home)).toThrowError(expect.objectContaining({ code: 'SEED_MISMATCH' }));
  });

  it('accepts the corrected reply on the retry seed', () => {
    const { paths, ledger, attempts } = setup();
    worker('chat-2-1', 'scene-architect', planningDispatchSeed(paths, PAGE, attempts), '{}');
    expect(() => submitPlan(paths, PAGE, ledger, 'chat-2-1', attempts, home)).toThrow();
    worker('chat-3-1', 'scene-architect', planningDispatchSeed(paths, PAGE, attempts), validReply);
    const r = submitPlan(paths, PAGE, ledger, 'chat-3-1', attempts, home);
    expect(r.attempt).toBe(2);
    expect(attempts.rejections(PAGE)).toBe(0);
  });

  it('stops after the second rejection: no further seed, no further submission', () => {
    const { paths, ledger, attempts } = setup();
    worker('chat-2-1', 'scene-architect', planningDispatchSeed(paths, PAGE, attempts), '{}');
    expect(() => submitPlan(paths, PAGE, ledger, 'chat-2-1', attempts, home)).toThrow();
    worker('chat-3-1', 'scene-architect', planningDispatchSeed(paths, PAGE, attempts), '{}');
    expect(() => submitPlan(paths, PAGE, ledger, 'chat-3-1', attempts, home)).toThrowError(expect.objectContaining({ details: expect.objectContaining({ attempt: 2, retryAllowed: false }) }));
    expect(() => planningDispatchSeed(paths, PAGE, attempts)).toThrowError(expect.objectContaining({ code: 'PLAN_ATTEMPTS_EXHAUSTED' }));
    expect(() => submitPlan(paths, PAGE, ledger, 'chat-3-1', attempts, home)).toThrowError(expect.objectContaining({ code: 'PLAN_ATTEMPTS_EXHAUSTED' }));
    expect(() => readPlan(paths, PAGE)).toThrowError(expect.objectContaining({ code: 'MISSING_PLAN' }));
  });

  it('does not spend an attempt when the worker has not replied yet or is the wrong agent', () => {
    const { paths, ledger, attempts } = setup();
    worker('chat-2-1', 'scene-architect', planningDispatchSeed(paths, PAGE, attempts), undefined);
    expect(() => submitPlan(paths, PAGE, ledger, 'chat-2-1', attempts, home)).toThrowError(expect.objectContaining({ code: 'NO_WORKER_REPLY' }));
    worker('chat-2-2', 'storybook-analyst', planningDispatchSeed(paths, PAGE, attempts), validReply);
    expect(() => submitPlan(paths, PAGE, ledger, 'chat-2-2', attempts, home)).toThrowError(expect.objectContaining({ code: 'WRONG_WORKER_AGENT' }));
    expect(attempts.rejections(PAGE)).toBe(0);
  });
});

describe('requirement queue and package completion check', () => {
  function setup(approved = false) {
    const paths = bookPaths(dir, BOOK);
    const ledger = new Ledger(paths.ledger, paths.lock, BOOK);
    recordPlan(paths, PAGE, farmPlan, ledger);
    const cfg = defaultRunConfig(BOOK);
    const ctx: StepContext = { paths, ledger, config: { ...cfg, approvals: { meshy: approved, elevenlabs: approved } } };
    return { paths, ledger, ctx };
  }
  const since = () => Date.now() - 60_000;

  it('lists one entry per generated requirement with the right agent, all pending at first', () => {
    const { paths, ledger } = setup();
    const q = requirementQueue(paths, PAGE, ledger, since());
    expect(q.items).toHaveLength(6);
    expect(q.pending).toHaveLength(6);
    expect(q.complete).toBe(false);
    for (const i of q.items) expect(i.agent).toBe(i.kind === 'sound' ? 'sound-designer' : 'asset-generator');
    expect(q.items.filter((i) => i.agent === 'sound-designer')).toHaveLength(farmPlan.soundRequirements.length);
    expect(agentForKind('asset')).toBe('asset-generator');
  });

  it('refuses packaging until every requirement has a terminal result, and lists what is missing', async () => {
    const { paths, ledger, ctx } = setup();
    const keys = requirementQueue(paths, PAGE, ledger, since()).items;
    // Only the first two (assets) get a result: the situation seen in the live B3 run.
    for (const i of keys.slice(0, 2)) await runAssetStep(ctx, i.key);
    const q = requirementQueue(paths, PAGE, ledger, since());
    expect(q.items.slice(0, 2).every((i) => i.terminal && i.outcome === 'skipped' && i.code === 'APPROVAL_REQUIRED')).toBe(true);
    expect(q.pending).toHaveLength(4);
    try {
      assertQueueComplete(q);
      expect.unreachable();
    } catch (e) {
      expect(e).toMatchObject({ code: 'REQUIREMENTS_PENDING' });
      const pending = (e as { details: { pending: { agent: string }[] } }).details.pending;
      expect(pending).toHaveLength(4);
      expect(pending.some((p) => p.agent === 'sound-designer')).toBe(true);
    }
  });

  it('accepts skipped results (with their reason) as terminal once every requirement has one', async () => {
    const { paths, ledger, ctx } = setup();
    for (const i of requirementQueue(paths, PAGE, ledger, since()).items) await (i.kind === 'asset' ? runAssetStep(ctx, i.key) : runSoundStep(ctx, i.key));
    const q = requirementQueue(paths, PAGE, ledger, since());
    expect(q.complete).toBe(true);
    expect(() => assertQueueComplete(q)).not.toThrow();
    expect(q.items.every((i) => i.outcome === 'skipped' && i.code === 'APPROVAL_REQUIRED')).toBe(true);
  });

  it('ignores results from before the run started and in-progress results', async () => {
    const { paths, ledger, ctx } = setup();
    for (const i of requirementQueue(paths, PAGE, ledger, since()).items) await (i.kind === 'asset' ? runAssetStep(ctx, i.key) : runSoundStep(ctx, i.key));
    expect(requirementQueue(paths, PAGE, ledger, Date.now() + 60_000).pending).toHaveLength(6);
    const first = requirementQueue(paths, PAGE, ledger, since()).items[0]!;
    const f = JSON.parse(readFileSync(first.resultPath, 'utf8'));
    writeFileSync(first.resultPath, JSON.stringify({ ...f, status: 'in_progress', done: false }));
    expect(requirementQueue(paths, PAGE, ledger, since()).pending.map((p) => p.key)).toEqual([first.key]);
    writeFileSync(first.resultPath, '{ not json');
    expect(requirementQueue(paths, PAGE, ledger, since()).pending.map((p) => p.key)).toEqual([first.key]);
  });

  it('a page with only procedural requirements has nothing to wait for', () => {
    const paths = bookPaths(dir, BOOK);
    const ledger = new Ledger(paths.ledger, paths.lock, BOOK);
    const plan = structuredClone(farmPlan);
    plan.assetRequirements = plan.assetRequirements.map((a) => ({ ...a, source: { kind: 'procedural', shape: 'sphere', color: '#c8a064' } }) as never);
    plan.soundRequirements = [];
    recordPlan(paths, PAGE, plan, ledger);
    expect(requirementQueue(paths, PAGE, ledger, Date.now()).complete).toBe(true);
  });
});

describe('run marker (Crew keeps MCP server processes alive across runs)', () => {
  it('reads the start written before the run and falls back when absent or invalid', () => {
    const paths = bookPaths(dir, BOOK);
    expect(readRunStartMs(paths, PAGE, 123)).toBe(123);
    writeRunMarker(paths, PAGE, '2026-01-02T03:04:05.000Z');
    expect(readRunStartMs(paths, PAGE, 123)).toBe(Date.parse('2026-01-02T03:04:05.000Z'));
    writeFileSync(join(paths.book, `run-${PAGE}.json`), '{"startedAt":"nope"}');
    expect(readRunStartMs(paths, PAGE, 123)).toBe(123);
  });

  it('a result written by an earlier run on the same book does not count for a new run', async () => {
    const paths = bookPaths(dir, BOOK);
    const ledger = new Ledger(paths.ledger, paths.lock, BOOK);
    recordPlan(paths, PAGE, farmPlan, ledger);
    const cfg = defaultRunConfig(BOOK);
    const ctx: StepContext = { paths, ledger, config: { ...cfg, approvals: { meshy: false, elevenlabs: false } } };
    const items = requirementQueue(paths, PAGE, ledger, 0).items;
    for (const i of items) await (i.kind === 'asset' ? runAssetStep(ctx, i.key) : runSoundStep(ctx, i.key));
    expect(requirementQueue(paths, PAGE, ledger, 0).complete).toBe(true);
    await new Promise((ok) => setTimeout(ok, 5));
    writeRunMarker(paths, PAGE, new Date().toISOString());
    expect(requirementQueue(paths, PAGE, ledger, readRunStartMs(paths, PAGE, 0)).pending).toHaveLength(6);
  });

  it('plan attempts do not carry over into a new run', () => {
    const a = new PlanAttempts();
    const err = Object.assign(new Error('x'), { code: 'SCHEMA_INVALID', details: {} });
    a.useRun(1);
    a.recordRejection('p', err as never);
    a.recordRejection('p', err as never);
    expect(a.exhausted('p')).toBe(true);
    a.useRun(1);
    expect(a.exhausted('p')).toBe(true);
    a.useRun(2);
    expect(a.exhausted('p')).toBe(false);
    expect(a.expectedSeed('p', 'BASE')).toBe('BASE');
  });
});
