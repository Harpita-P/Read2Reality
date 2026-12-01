import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ScenePlan } from '@wonderpages/shared';
import { FakeProcessRunner, errnoError } from '../../../packages/generation-engine/test/support/fakeProcessRunner';
import { CONDUCTOR, CREW_MAX_CONCURRENCY, conductorArgs, conductorSeed, crewOutcome, parseLastJsonObject, runConductor, summarizeAsks } from '../src/generation/crew';
import { readWorkerReply } from '../src/generation/crewSessions';
import { recordPlan } from '../src/generation/page';
import { Ledger } from '../src/generation/ledger';
import { bookPaths } from '../src/generation/paths';
import { requirementsFromPlan } from '../src/generation/requirements';

const repo = join(__dirname, '..', '..', '..');
const farmPlan = JSON.parse(readFileSync(join(repo, 'packages/generation-engine/test/fixtures/live-pipeline/farm-scene-plan.json'), 'utf8')) as ScenePlan;

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'wp-crew-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const opts = (over: Record<string, unknown> = {}) => ({ root: dir, seedFile: join(dir, 'seed.txt'), timeoutSeconds: 600, idleGraceSeconds: 30, kiroBudget: 12, ...over });

async function run(script: (r: FakeProcessRunner) => void, over: Record<string, unknown> = {}) {
  const runner = new FakeProcessRunner();
  const p = runConductor(opts(over), runner);
  script(runner);
  return { runner, result: await p };
}

describe('runConductor', () => {
  it('parses the JSON result of a clean run into an outcome with slot, credits and items', async () => {
    const json = { status: 'done', slot: 'chat-1-2', credits: 3.5, items: [{ id: 'i1', status: 'done' }], asks: [] };
    const { result } = await run((r) => {
      r.last.emitStdout('progress line\n' + JSON.stringify(json, null, 2));
      r.last.emitExit(0);
    });
    const o = crewOutcome(result);
    expect(o).toMatchObject({ ok: true, code: 'DONE', slot: 'chat-1-2', credits: 3.5, items: [{ id: 'i1', status: 'done' }] });
  });

  it('maps exit code 3 to APPROVAL_REQUIRED with redacted ask summaries', async () => {
    const { result } = await run((r) => {
      r.last.emitStdout(JSON.stringify({ status: 'waiting', asks: [{ tool: 'bash', prompt: 'run curl with MESHY_API_KEY=abc123 now' }, 'Bearer sk-secretvalue1234'] }));
      r.last.emitExit(3);
    });
    const o = crewOutcome(result);
    expect(o.ok).toBe(false);
    expect(o.code).toBe('APPROVAL_REQUIRED');
    const text = JSON.stringify(o.asks);
    expect(o.asks).toHaveLength(2);
    expect(text).not.toContain('abc123');
    expect(text).not.toContain('secretvalue');
  });

  it.each([
    [4, 'TIMEOUT'],
    [5, 'BUDGET_EXCEEDED'],
  ])('maps exit code %i to %s', async (code, expected) => {
    const { result } = await run((r) => {
      r.last.emitStdout('{"status":"stopped"}');
      r.last.emitExit(code);
    });
    expect(crewOutcome(result).code).toBe(expected);
  });

  it('reports CREW_UNAVAILABLE when the binary is missing (async error and sync throw)', async () => {
    const a = await run((r) => r.last.emitError(errnoError('ENOENT')));
    expect(crewOutcome(a.result)).toMatchObject({ ok: false, code: 'CREW_UNAVAILABLE' });

    const runner = new FakeProcessRunner();
    runner.startThrows = errnoError('ENOENT');
    const result = await runConductor(opts(), runner);
    expect(crewOutcome(result).code).toBe('CREW_UNAVAILABLE');
  });

  it('does not throw on malformed JSON from a clean exit', async () => {
    const { result } = await run((r) => {
      r.last.emitStdout('not json at all');
      r.last.emitExit(0);
    });
    expect(result.json).toBeUndefined();
    expect(crewOutcome(result)).toMatchObject({ ok: false, code: 'CREW_RESULT_INVALID' });
  });

  it('maps another non-zero exit to a CREW_ code', async () => {
    const withJson = await run((r) => {
      r.last.emitStdout('{"status":"failed"}');
      r.last.emitExit(1);
    });
    expect(crewOutcome(withJson.result).code).toBe('CREW_FAILED');
    const without = await run((r) => r.last.emitExit(1));
    expect(crewOutcome(without.result).code).toBe('CREW_FAILED');
  });

  it('builds argv without trust mode, with budget and timeout, and no shell string', async () => {
    const { runner } = await run((r) => r.last.emitExit(0));
    const req = runner.requests[0]!;
    expect(req.executable).toBe('kirocrew');
    expect(req.args).toEqual(conductorArgs(opts()));
    expect(req.args).toEqual(expect.arrayContaining(['--headless', '--agent', CONDUCTOR, '--until-done', '--json']));
    expect(req.args[req.args.indexOf('--budget') + 1]).toBe('12');
    expect(req.args[req.args.indexOf('--timeout') + 1]).toBe('600');
    expect(req.args.some((a) => /trust|approval-mode/i.test(a))).toBe(false);
  });

  it('stops the run when stdout exceeds the cap', async () => {
    const { runner, result } = await run(
      (r) => {
        r.exitOnKill = undefined;
        r.last.emitStdout('x'.repeat(10));
        r.last.emitStdout('y'.repeat(10));
        expect(r.last.kills.map((k) => k.signal)).toEqual(['SIGTERM']);
        r.last.emitExit(null, 'SIGTERM');
      },
      { maxStdoutBytes: 15 },
    );
    expect(runner.last.kills[0]?.signal).toBe('SIGTERM');
    expect(crewOutcome(result).code).toBe('CREW_OUTPUT_TOO_LARGE');
  });

  it('refuses to start without a positive budget or timeout', async () => {
    const runner = new FakeProcessRunner();
    for (const bad of [{ kiroBudget: 0 }, { kiroBudget: Number.NaN }, { timeoutSeconds: 0 }]) {
      const r = await runConductor(opts(bad), runner);
      expect(crewOutcome(r).code).toBe('INVALID_OPTIONS');
    }
    expect(runner.startCount).toBe(0);
  });

  it('caps concurrency at 2', () => {
    expect(CREW_MAX_CONCURRENCY).toBe(2);
  });
});

describe('parseLastJsonObject / summarizeAsks', () => {
  it('takes the last object when earlier lines are noise or earlier objects', () => {
    expect(parseLastJsonObject('{"a":1}\nnoise\n{"b":2}')).toEqual({ b: 2 });
    expect(parseLastJsonObject('[1,2]')).toBeUndefined();
  });
  it('bounds the ask list and line length', () => {
    const asks = summarizeAsks(Array.from({ length: 30 }, () => ({ prompt: 'p'.repeat(1000) })));
    expect(asks).toHaveLength(10);
    expect(asks.every((a) => a.length <= 200)).toBe(true);
  });
});

describe('conductorSeed', () => {
  it('states the goal, concurrency cap 2 and round order, with no requirement list before a plan exists', () => {
    const paths = bookPaths(dir, 'book-x');
    const seed = conductorSeed(paths, 'book-x', 'page-1');
    expect(seed).toContain('concurrency_cap=2');
    expect(seed).toMatch(/Round 1 \(analysis\)[\s\S]*Round 2 \(planning\)[\s\S]*Round 3 \(generation\)[\s\S]*Round 4/);
    // Every requirement gets its own item, skipped results do not end the run, seeds stay untouched.
    expect(seed).toContain('requirement_queue');
    expect(seed).toMatch(/exactly one item for every entry/);
    expect(seed).toContain('sound-designer');
    expect(seed).toMatch(/skipped[^.]*terminal outcome[^.]*not a reason to stop/);
    expect(seed).toMatch(/character for character/);
    expect(seed).toMatch(/retryAllowed/);
    expect(seed).toMatch(/Never dispatch the planner a third time/);
    expect(seed).toContain('"book-x"');
    expect(seed).not.toContain('Requirements already in this page');
    expect(seed).not.toMatch(/trust/i);
  });

  it('lists the requirement keys of the existing plan and nothing story-specific beyond it', () => {
    const paths = bookPaths(dir, 'farm-book');
    const ledger = new Ledger(paths.ledger, paths.lock, 'farm-book');
    recordPlan(paths, 'page-1', farmPlan, ledger);
    const seed = conductorSeed(paths, 'farm-book', 'page-1');
    const reqs = requirementsFromPlan('farm-book', farmPlan).generated;
    expect(reqs.length).toBeGreaterThan(0);
    for (const r of reqs) expect(seed).toContain(`${r.key} (${r.inputs.kind} ${r.inputs.kind === 'asset' ? r.inputs.assetId : r.inputs.soundId}) -> ${r.inputs.kind === 'asset' ? 'asset-generator' : 'sound-designer'}`);
    const empty = conductorSeed(bookPaths(dir, 'other-book'), 'other-book', 'page-1');
    // The same template with the plan section removed and ids swapped contains no plan content.
    for (const r of reqs) expect(empty).not.toContain(r.key);
    const stripped = seed.slice(0, seed.indexOf('\n\nRequirements already in this page')).replaceAll('farm-book', 'other-book');
    expect(stripped).toBe(empty);
  });
});

describe('readWorkerReply', () => {
  const root = '/work/space';
  const slot = 'chat-12-1796105312';
  let home: string;
  const transcript = (meta: Record<string, unknown>, ...replies: string[]) => {
    mkdirSync(join(home, 'sessions'), { recursive: true });
    const rows = [{ _type: 'metadata', ...meta }, { role: 'user', content: 'seed' }, ...replies.map((content) => ({ role: 'assistant', content }))];
    writeFileSync(join(home, 'sessions', `dashboard_${slot}.jsonl`), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  };
  beforeEach(() => {
    home = join(dir, 'crew-home');
  });

  it('returns the last assistant reply byte for byte for the right agent and project', () => {
    const reply = '{"a":"line1\\n  two"}\n';
    transcript({ agent: 'storybook-analyst', project: root }, 'first', reply);
    expect(readWorkerReply(slot, 'storybook-analyst', root, home)).toEqual({ slot, agent: 'storybook-analyst', project: root, reply, prompt: 'seed' });
    expect(readWorkerReply(`dashboard_${slot}`, 'storybook-analyst', root, home).slot).toBe(slot);
  });

  it('rejects a wrong agent and a wrong project', () => {
    transcript({ agent: 'scene-architect', project: root }, 'x');
    expect(() => readWorkerReply(slot, 'storybook-analyst', root, home)).toThrowError(expect.objectContaining({ code: 'WRONG_WORKER_AGENT' }));
    transcript({ agent: 'storybook-analyst', project: '/elsewhere' }, 'x');
    expect(() => readWorkerReply(slot, 'storybook-analyst', root, home)).toThrowError(expect.objectContaining({ code: 'WRONG_WORKER_PROJECT' }));
  });

  it('rejects slot ids that are not chat-N-N, including traversal, before touching the disk', () => {
    transcript({ agent: 'storybook-analyst', project: root }, 'x');
    for (const bad of ['../chat-12-1796105312', 'chat-12-1796105312/../x', '/etc/passwd', 'chat-1-2.jsonl', '', 'dashboard_../../x']) {
      expect(() => readWorkerReply(bad, 'storybook-analyst', root, home)).toThrowError(expect.objectContaining({ code: 'INVALID_SESSION' }));
    }
  });

  it('reports a missing transcript, an empty reply and a corrupt file', () => {
    expect(() => readWorkerReply(slot, 'storybook-analyst', root, home)).toThrowError(expect.objectContaining({ code: 'SESSION_NOT_FOUND' }));
    transcript({ agent: 'storybook-analyst', project: root });
    expect(() => readWorkerReply(slot, 'storybook-analyst', root, home)).toThrowError(expect.objectContaining({ code: 'NO_WORKER_REPLY' }));
    writeFileSync(join(home, 'sessions', `dashboard_${slot}.jsonl`), 'not json\n');
    expect(() => readWorkerReply(slot, 'storybook-analyst', root, home)).toThrowError(expect.objectContaining({ code: 'SESSION_UNREADABLE' }));
  });
});
