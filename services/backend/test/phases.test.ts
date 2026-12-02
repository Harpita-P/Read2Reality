// Task 3: Crew phases, discovery rounds, cost report, job pipeline (approval caps, commands, completion).
// Fakes and fixtures only: no Kiro, Crew, Meshy, ElevenLabs or Gemini call.
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mergeDiscoveries, validateDiscoveryPlanOutput } from '@wonderpages/generation-engine';
import { DISCOVERY_ANALYSIS_SCHEMA_VERSION, DISCOVERY_PLAN_SCHEMA_VERSION, type CostReport, type ScenePlan, type StorybookAnalysis } from '@wonderpages/shared';
import { buildCostReport, clampApprovalCaps } from '../src/generation/costReport';
import { conductorSeed } from '../src/generation/crew';
import { discoveryAnalysisDispatchSeed, discoveryPlanDispatchSeed, submitDiscoveryAnalysis, submitDiscoveryPlan } from '../src/generation/discoveryCrew';
import { planFeatures, updatePageFeatures } from '../src/generation/features';
import { Ledger } from '../src/generation/ledger';
import { readPlan, recordAnalysis, recordPlan, recordStory } from '../src/generation/page';
import { bookPaths } from '../src/generation/paths';
import { assertNoSpendApprovals, finalizePlan, planPageDirect } from '../src/generation/planPhase';
import { readRunConfig, writeRunConfig } from '../src/generation/runConfig';
import type { VoiceInfo } from '../src/generation/elevenLabs';
import { jobCommand, packageOutcome } from '../src/jobs/pipeline';
import type { JobRunner, StartSpec } from '../src/jobs';
import { createApiServer, type ApiServer } from '../src/server';

const repo = join(__dirname, '..', '..', '..');
const fx = (n: string) => join(repo, 'packages/generation-engine/test/fixtures/live-pipeline', n);
const farmPlan = JSON.parse(readFileSync(fx('farm-scene-plan.json'), 'utf8')) as ScenePlan;
const farmAnalysis = JSON.parse(readFileSync(fx('farm-analysis.json'), 'utf8')) as StorybookAnalysis;
const BOOK = 'farm-book';
const PAGE = 'page-1';
const TOKEN = 'test-token-0123456789';

const fact = (text: string, name: string) => ({ text, visualConcept: { name, description: `a small ${name}` }, qualifier: false, source: 'supplemental' as const });
const BAT = { word: 'bat', entityRef: 'bat', facts: [fact('Bats rest hanging upside down', 'crescent moon'), fact('Many bats live in caves', 'cave'), fact('Bats hunt after the sun sets', 'barn')] };
const facts = (...visuals: unknown[]) => visuals.map((visual, factIndex) => ({ factIndex, visual }));
const BAT_INTENT = {
  entityRef: 'bat',
  facts: facts({ kind: 'procedural', shape: 'crescent+star', color: '#f5e6a8', heightMeters: 0.1 }, { kind: 'generate', prompt: 'A small bright cave opening in a rocky hill, soft cartoon style', heightMeters: 0.2 }, { kind: 'story-entity', entitySlug: 'barn', heightMeters: 0.2 }),
};

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'wp-phases-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function setup(plan = true) {
  const paths = bookPaths(dir, BOOK);
  const ledger = new Ledger(paths.ledger, paths.lock, BOOK);
  recordStory(paths, PAGE, farmAnalysis.sentences.map((s) => s.text).join(' '));
  recordAnalysis(paths, PAGE, farmAnalysis);
  if (plan) recordPlan(paths, PAGE, farmPlan, ledger);
  return { paths, ledger };
}

describe('conductorSeed phases', () => {
  it('plan seed has the analysis, planning, discovery and persona rounds and no generation or packaging round', () => {
    const { paths } = setup(false);
    const seed = conductorSeed(paths, BOOK, PAGE, 'plan');
    expect(seed).toContain('PLAN phase');
    expect(seed).toContain('Plan the WonderPages experience for farm-book/page-1');
    expect(seed).toMatch(/Round 1 \(analysis\)[\s\S]*Round 2 \(planning\)[\s\S]*Round 3 \(discoveries/);
    for (const t of ['discovery_analysis_seed', 'submit_discovery_analysis', 'discovery_plan_seed', 'submit_discovery_plan']) expect(seed).toContain(t);
    expect(seed).not.toMatch(/\(generation\)|\(packaging\)|Round 4: call package_page/);
    expect(seed).not.toContain('"asset-generator"');
    expect(seed).not.toContain('"sound-designer"');
    expect(seed).not.toContain('Requirements already in this page');
    expect(seed).not.toMatch(/trust/i);
  });
  it('plan seed leaves out the rounds whose toggle is off', () => {
    const { paths } = setup(false);
    updatePageFeatures(paths, PAGE, { discoveries: false, conversations: false });
    const off = conductorSeed(paths, BOOK, PAGE, 'plan');
    expect(off).not.toContain('Round 3 (discoveries');
    expect(off).toContain('do not call any discovery tool');
    expect(off).toContain('do not call persona_seed');
    updatePageFeatures(paths, PAGE, { discoveries: true, conversations: true });
    const on = conductorSeed(paths, BOOK, PAGE, 'plan');
    expect(on).toContain('Round 4 (personas');
  });
  it('generate seed has the generation and packaging rounds and no analysis, planning or discovery round', () => {
    const { paths } = setup();
    const seed = conductorSeed(paths, BOOK, PAGE, 'generate');
    expect(seed).toContain('GENERATE phase');
    expect(seed).toMatch(/Round 1 \(generation\)[\s\S]*Round 2: call package_page/);
    expect(seed).toContain('requirement_queue');
    expect(seed).toContain('Requirements already in this page');
    for (const t of ['analysis_seed', 'planning_seed', 'submit_plan', 'persona_seed', 'discovery_', 'storybook-analyst']) expect(seed).not.toContain(t);
  });
  it('the default (no phase) seed is unchanged: all classic rounds, no discovery tools', () => {
    const { paths } = setup(false);
    const seed = conductorSeed(paths, BOOK, PAGE);
    expect(seed).toMatch(/Round 1 \(analysis\)[\s\S]*Round 2 \(planning\)[\s\S]*Round 3 \(generation\)[\s\S]*Round 4/);
    expect(seed).not.toContain('discovery_');
  });
});

describe('discovery rounds (seed verification)', () => {
  const SLOT = 'chat-7-1796105312';
  function transcript(home: string, root: string, agent: string, prompt: string, reply: string) {
    mkdirSync(join(home, 'sessions'), { recursive: true });
    const rows = [{ _type: 'metadata', agent, project: root }, { role: 'user', content: prompt }, { role: 'assistant', content: reply }];
    writeFileSync(join(home, 'sessions', `dashboard_${SLOT}.jsonl`), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  }
  const analysisReply = JSON.stringify({ schemaVersion: DISCOVERY_ANALYSIS_SCHEMA_VERSION, discoveries: [BAT] });

  it('records the discovery analysis, then the merged plan, when each worker got the exact seed', () => {
    const { paths, ledger } = setup();
    const home = join(dir, 'crew');
    const seed1 = discoveryAnalysisDispatchSeed(paths, PAGE);
    expect(seed1.startsWith('budget: 10m.\n')).toBe(true);
    transcript(home, paths.root, 'storybook-analyst', `[sent by session chat-1-2 via session_send]\n\n${seed1}`, analysisReply);
    const a = submitDiscoveryAnalysis(paths, PAGE, SLOT, home);
    expect(a.discoveries.map((d) => d.word)).toEqual(['bat']);
    expect(a.seedSha256).toMatch(/^[0-9a-f]{64}$/);

    const seed2 = discoveryPlanDispatchSeed(paths, PAGE);
    transcript(home, paths.root, 'scene-architect', seed2, JSON.stringify({ schemaVersion: DISCOVERY_PLAN_SCHEMA_VERSION, discoveries: [BAT_INTENT] }));
    const before = Object.keys(ledger.read().entries).length;
    const r = submitDiscoveryPlan(paths, PAGE, ledger, SLOT, home);
    expect(r.report.counts).toMatchObject({ newAssets: 1, procedural: 1, reusedStoryAssets: 1 });
    expect(readPlan(paths, PAGE).discoveries).toHaveLength(1);
    expect(Object.keys(ledger.read().entries).length).toBe(before + 1); // one new pending requirement, story keys untouched
  });

  it('rejects an altered seed (SEED_MISMATCH) and a wrong agent without recording anything', () => {
    const { paths, ledger } = setup();
    const home = join(dir, 'crew');
    const seed = discoveryAnalysisDispatchSeed(paths, PAGE);
    transcript(home, paths.root, 'storybook-analyst', seed + '\nextra instruction', analysisReply);
    expect(() => submitDiscoveryAnalysis(paths, PAGE, SLOT, home)).toThrowError(expect.objectContaining({ code: 'SEED_MISMATCH' }));
    transcript(home, paths.root, 'scene-architect', seed, analysisReply);
    expect(() => submitDiscoveryAnalysis(paths, PAGE, SLOT, home)).toThrowError(expect.objectContaining({ code: 'WRONG_WORKER_AGENT' }));
    expect(() => discoveryPlanDispatchSeed(paths, PAGE)).toThrowError(expect.objectContaining({ code: 'NO_DISCOVERY_ANALYSIS' }));
    expect(readPlan(paths, PAGE).discoveries ?? []).toHaveLength(0);
    void ledger;
  });

  it('rejects an invalid discovery reply and a plan that would change the story', () => {
    const { paths, ledger } = setup();
    const home = join(dir, 'crew');
    const seed = discoveryAnalysisDispatchSeed(paths, PAGE);
    transcript(home, paths.root, 'storybook-analyst', seed, JSON.stringify({ schemaVersion: DISCOVERY_ANALYSIS_SCHEMA_VERSION, discoveries: [{ ...BAT, entityRef: 'unicorn' }] }));
    expect(() => submitDiscoveryAnalysis(paths, PAGE, SLOT, home)).toThrow();
    transcript(home, paths.root, 'storybook-analyst', seed, analysisReply);
    submitDiscoveryAnalysis(paths, PAGE, SLOT, home);
    transcript(home, paths.root, 'scene-architect', discoveryPlanDispatchSeed(paths, PAGE), JSON.stringify({ schemaVersion: DISCOVERY_PLAN_SCHEMA_VERSION, discoveries: [{ ...BAT_INTENT, facts: [] }] }));
    expect(() => submitDiscoveryPlan(paths, PAGE, ledger, SLOT, home)).toThrow();
    expect(readPlan(paths, PAGE).discoveries ?? []).toHaveLength(0);
  });
});

describe('CostReport', () => {
  const hash = (b: Buffer) => createHash('sha256').update(b).digest('hex');
  it('prices new assets at 30 credits, counts sounds and narration, and marks a cached asset reused', () => {
    const { paths, ledger } = setup();
    updatePageFeatures(paths, PAGE, { narration: true });
    const cold = buildCostReport(paths, PAGE, ledger);
    expect(cold.schemaVersion).toBe('cost-report.v1');
    expect(cold.totals).toMatchObject({ newMeshyAssets: 5, reusedAssets: 0, meshyCredits: 150, meshyCreditsPerAsset: 30, newSounds: 1 });
    expect(cold.estimatedMinutes).toBeGreaterThanOrEqual(9); // 3 pairs x 3 minutes
    expect(cold.suggestedCaps).toMatchObject({ maxMeshyCredits: 150, maxSounds: 1 });

    // One asset already cached in the ledger: reused, 0 credits.
    const hen = cold.requirements.find((r) => r.kind === 'asset' && r.label === 'hen')!;
    const file = join(paths.assetCache, 'hen.glb');
    mkdirSync(paths.assetCache, { recursive: true });
    const bytes = Buffer.from('glb');
    writeFileSync(file, bytes);
    ledger.update((l) => {
      l.entries[hen.key]!.status = 'succeeded';
      l.entries[hen.key]!.file = { path: file, sha256: hash(bytes), bytes: bytes.length };
      l.entries[hen.key]!.cost = { meshyCredits: 30 };
    });
    const warm = buildCostReport(paths, PAGE, ledger);
    expect(warm.requirements.find((r) => r.key === hen.key)).toMatchObject({ status: 'reused', estCredits: 0 });
    expect(warm.totals).toMatchObject({ newMeshyAssets: 4, reusedAssets: 1, meshyCredits: 120 });
    expect(warm.alreadySpent.meshyCredits).toBe(30);
    expect(warm.note).toMatch(/cumulative/);
  });

  it('includes narration characters only when narration is planned and on, and omits it when off', async () => {
    const { paths, ledger } = setup();
    updatePageFeatures(paths, PAGE, { narration: true, discoveries: false });
    const on = (await finalizePlan(paths, PAGE, ledger)).report;
    expect(on.totals.narrationCharacters).toBe(farmPlan.sentences.reduce((n, s) => n + s.text.length, 0));
    expect(on.requirements.filter((r) => r.kind === 'narration')).toHaveLength(farmPlan.sentences.length);
    const { paths: p2, ledger: l2 } = (() => {
      const paths2 = bookPaths(join(dir, 'b'), BOOK);
      const ledger2 = new Ledger(paths2.ledger, paths2.lock, BOOK);
      recordStory(paths2, PAGE, 'x y.');
      recordPlan(paths2, PAGE, farmPlan, ledger2);
      updatePageFeatures(paths2, PAGE, { narration: false, discoveries: false });
      return { paths: paths2, ledger: ledger2 };
    })();
    const off = (await finalizePlan(p2, PAGE, l2)).report;
    expect(off.totals.narrationCharacters).toBe(0);
    expect(off.requirements.some((r) => r.kind === 'narration')).toBe(false);
  });

  it('caps are cumulative (alreadySpent + new cap) and clamped to estimate x 1.5 and the hard maxima', () => {
    const base = { suggestedCaps: { maxMeshyCredits: 150, maxElevenLabsCharacters: 400, maxSounds: 1, conversationCharacters: 0 }, alreadySpent: { meshyCredits: 60, sounds: 2, narrationCharacters: 100, conversationCharacters: 0 } } as CostReport;
    const hard = { meshyCredits: 600, elevenLabsCharacters: 20000, sounds: 20 };
    const lowered = clampApprovalCaps(base, { maxMeshyCredits: 90, maxElevenLabsCharacters: 400, maxSounds: 1, conversations: false }, hard);
    expect(lowered.newSpend.meshyCredits).toBe(90);
    expect(lowered.budget).toMatchObject({ maxMeshyCredits: 150, maxSounds: 3, maxNarrationCharacters: 500, maxConversationTtsCharacters: 0 });
    const greedy = clampApprovalCaps(base, { maxMeshyCredits: 99999, maxElevenLabsCharacters: 99999, maxSounds: 99, conversations: true }, hard);
    expect(greedy.newSpend).toMatchObject({ meshyCredits: 225, narrationCharacters: 600, sounds: 2 });
    expect(clampApprovalCaps({ ...base, suggestedCaps: { ...base.suggestedCaps, maxMeshyCredits: 600 } } as CostReport, { maxMeshyCredits: 9999, maxElevenLabsCharacters: 0, maxSounds: 0, conversations: false }, hard).newSpend.meshyCredits).toBe(600);
  });
});

describe('Direct plan and phase guards', () => {
  it('planPageDirect runs analysis, planning and the narration plan with fakes and writes the cost report; no paid step', async () => {
    const paths = bookPaths(dir, BOOK);
    recordStory(paths, PAGE, farmAnalysis.sentences.map((s) => s.text).join(' '));
    updatePageFeatures(paths, PAGE, { discoveries: false, conversations: false });
    const r = await planPageDirect(dir, BOOK, PAGE, {
      analyzeStory: async () => ({ ok: true, analysis: farmAnalysis, metrics: { credits: 1 } }) as never,
      planScene: async () => ({ ok: true, plan: farmPlan, metrics: { credits: 2 } }) as never,
    });
    expect(r.kiroCredits).toBe(3);
    expect(r.report.totals.newMeshyAssets).toBe(5);
    expect(JSON.parse(readFileSync(join(paths.book, `cost-report-${PAGE}.json`), 'utf8')).schemaVersion).toBe('cost-report.v1');
    const cfg = readRunConfig(paths, BOOK);
    expect(cfg.approvals).toEqual({ meshy: false, elevenlabs: false });
  });
  it('the plan phase refuses to run while any approval is on', () => {
    const { paths } = setup();
    const c = readRunConfig(paths, BOOK);
    c.approvals.meshy = true;
    writeRunConfig(paths, c);
    expect(() => assertNoSpendApprovals(paths, BOOK)).toThrowError(expect.objectContaining({ code: 'PLAN_PHASE_APPROVALS' }));
  });
  it('features default to narration, discoveries and activities on and conversations off', () => {
    const { paths } = setup();
    expect(planFeatures(paths, PAGE)).toMatchObject({ narration: true, discoveries: true, activities: true, conversations: false });
  });
});

describe('job pipeline over the API', () => {
  class FakeRunner implements JobRunner {
    started: StartSpec[] = [];
    alive = new Set<number>();
    private next = 2000;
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
    finish(spec: StartSpec, pid: number, code: number) {
      this.alive.delete(pid);
      writeFileSync(spec.exitPath, String(code));
    }
  }
  let api: ApiServer;
  let runner: FakeRunner;
  let base: string;
  const auth = { Authorization: `Bearer ${TOKEN}` };
  const post = (path: string, body: unknown = {}) => fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...auth }, body: JSON.stringify(body) });
  const get = async (path: string) => (await fetch(base + path, { headers: auth })).json() as Promise<Record<string, any>>;

  beforeEach(async () => {
    runner = new FakeRunner();
    api = createApiServer({
      root: dir,
      port: 0,
      token: TOKEN,
      lan: () => [],
      jobOptions: { runner, pollMs: 0 },
      events: { crewHome: join(dir, 'no-crew'), pollMs: 0 },
      voices: async (): Promise<VoiceInfo[]> => [
        { voiceId: 'voiceNarrator1', name: 'Warm Story', description: 'warm gentle storyteller', labels: { gender: 'female' }, previewUrl: 'https://example.test/p.mp3' },
        { voiceId: 'voiceCartoon22', name: 'Zip', description: 'playful cartoon character', labels: {} },
      ],
    });
    await new Promise<void>((r) => api.server.listen(0, '127.0.0.1', r));
    const port = (api.server.address() as AddressInfo).port;
    api.deps.port = port;
    base = `http://127.0.0.1:${port}`;
  });
  afterEach(() => api.close());

  async function planned(): Promise<Record<string, any>> {
    const { paths, ledger } = setup();
    const job = (await (await post('/api/jobs', { bookId: BOOK, pageId: PAGE })).json()) as Record<string, any>;
    expect(job.status).toBe('planning');
    expect(job.mode).toBe('crew');
    expect(runner.started[0]!.argv.slice(2)).toEqual(['crew', '--book', BOOK, '--page', PAGE, '--phase', 'plan', '--kiro-budget', '20', '--root', dir]);
    await finalizePlan(paths, PAGE, ledger); // what the CLI does at the end of the plan phase
    runner.finish(runner.started[0]!, 2000, 0);
    api.deps.jobs.poll();
    return get(`/api/jobs/${job.id}`);
  }

  it('plan phase ends in awaiting-approval with the cost report on the snapshot', async () => {
    const snap = await planned();
    expect(snap.status).toBe('awaiting-approval');
    expect(snap.costReport.totals.newMeshyAssets).toBe(5);
    expect(snap.approvalNonce).toBeTruthy();
    expect(snap.activity).toBeTruthy();
  });

  it('approve clamps the caps, writes cumulative budgets and approvals to run.json and starts the generate phase', async () => {
    const snap = await planned();
    const paths = bookPaths(dir, BOOK);
    // Meshy 60 credits were already spent on this book.
    new Ledger(paths.ledger, paths.lock, BOOK).update((l) => {
      const k = Object.keys(l.entries).find((x) => l.entries[x]!.kind === 'asset')!;
      l.entries[k]!.cost = { meshyCredits: 60 };
    });
    const bad = await post(`/api/jobs/${snap.id}/approve`, { nonce: snap.approvalNonce, maxMeshyCredits: 'lots', maxElevenLabsCharacters: 1, maxSounds: 1, conversations: false });
    expect(bad.status).toBe(400);
    expect(readRunConfig(paths, BOOK).approvals.meshy).toBe(false);
    const again = await get(`/api/jobs/${snap.id}`);
    expect(again.approvalNonce).toBeTruthy(); // re-minted after the refused request
    const noConv = await post(`/api/jobs/${snap.id}/approve`, { nonce: again.approvalNonce, maxMeshyCredits: 10, maxElevenLabsCharacters: 10, maxSounds: 1, conversations: true });
    expect(noConv.status).toBe(400);
    const nonce = (await get(`/api/jobs/${snap.id}`)).approvalNonce;
    const ok = await post(`/api/jobs/${snap.id}/approve`, { nonce, maxMeshyCredits: 100000, maxElevenLabsCharacters: 100000, maxSounds: 50, conversations: false });
    expect(ok.status).toBe(200);
    const cfg = readRunConfig(paths, BOOK);
    expect(cfg.budget.maxMeshyCredits).toBe(60 + 225); // alreadySpent + estimate x 1.5 (150 x 1.5)
    expect(cfg.budget.maxSounds).toBe(2); // 1 new sound x 1.5 rounded up
    expect(cfg.approvals).toMatchObject({ meshy: true, elevenlabs: true, narration: true });
    expect(cfg.approvals.conversation).not.toBe(true);
    expect(runner.started[1]!.argv.slice(2, 12)).toEqual(['crew', '--book', BOOK, '--page', PAGE, '--phase', 'generate', '--kiro-budget', '20', '--revoke-approvals-after']);
    expect((await get(`/api/jobs/${snap.id}`)).status).toBe('generating');
  });

  it('generate success is ready only when every requirement succeeded; otherwise failed with the list', async () => {
    const snap = await planned();
    const nonce = snap.approvalNonce;
    await post(`/api/jobs/${snap.id}/approve`, { nonce, maxMeshyCredits: 150, maxElevenLabsCharacters: 1000, maxSounds: 1, conversations: false });
    const out = join(dir, 'experiences', BOOK, PAGE);
    mkdirSync(out, { recursive: true });
    writeFileSync(join(out, 'experience.json'), '{}');
    writeFileSync(join(out, 'report.json'), JSON.stringify({ requirements: [{ key: 'k1', kind: 'asset', id: 'hen', status: 'succeeded' }, { key: 'k2', kind: 'sound', id: 'crow', status: 'skipped', error: { code: 'BUDGET_EXCEEDED' } }], warnings: [] }));
    runner.finish(runner.started[1]!, 2001, 0);
    api.deps.jobs.poll();
    const failed = await get(`/api/jobs/${snap.id}`);
    expect(failed.status).toBe('failed');
    expect(failed.error.code).toBe('INCOMPLETE');
    expect(failed.error.requirements).toEqual([{ key: 'k2', kind: 'sound', id: 'crow', status: 'skipped', code: 'BUDGET_EXCEEDED' }]);
    writeFileSync(join(out, 'report.json'), JSON.stringify({ requirements: [{ key: 'k1', kind: 'asset', id: 'hen', status: 'succeeded' }, { key: '', kind: 'asset', id: 'sun', status: 'procedural' }], warnings: [] }));
    expect(packageOutcome(dir, { bookId: BOOK, pageId: PAGE } as never)).toEqual({ status: 'ready' });
  });

  it('a retry that finds only packaging left runs the deterministic package command, not Crew, in both modes', async () => {
    const snap = await planned();
    await post(`/api/jobs/${snap.id}/approve`, { nonce: snap.approvalNonce, maxMeshyCredits: 150, maxElevenLabsCharacters: 1000, maxSounds: 1, conversations: false });
    const out = join(dir, 'experiences', BOOK, PAGE);
    mkdirSync(out, { recursive: true });
    writeFileSync(join(out, 'experience.json'), '{}');
    writeFileSync(join(out, 'report.json'), JSON.stringify({ requirements: [{ key: 'k2', kind: 'sound', id: 'crow', status: 'failed', error: { code: 'INVALID_GLB' } }], warnings: [] }));
    runner.finish(runner.started[1]!, 2001, 0);
    api.deps.jobs.poll();
    expect((await get(`/api/jobs/${snap.id}`)).status).toBe('failed');
    const paths = bookPaths(dir, BOOK);
    const ledger = new Ledger(paths.ledger, paths.lock, BOOK);
    // Work still to do: the retry must not be a package-only run.
    expect(jobCommand(dir, { id: snap.id, bookId: BOOK, pageId: PAGE, mode: 'crew', phase: 'generate' } as never, 'generate')[0]).toBe('crew');
    ledger.update((l) => {
      for (const e of Object.values(l.entries)) e.status = 'succeeded';
    });
    const retry = await post(`/api/jobs/${snap.id}/retry`);
    expect(retry.status).toBe(200);
    expect(runner.started[2]!.argv.slice(2)).toEqual(['package', '--book', BOOK, '--page', PAGE, '--root', dir]);
    for (const mode of ['crew', 'direct'] as const) {
      expect(jobCommand(dir, { id: snap.id, bookId: BOOK, pageId: PAGE, mode, phase: 'generate' } as never, 'generate')).toEqual(['package', '--book', BOOK, '--page', PAGE]);
    }
    runner.finish(runner.started[2]!, 2002, 0);
    writeFileSync(join(out, 'report.json'), JSON.stringify({ requirements: [{ key: 'k1', kind: 'asset', id: 'hen', status: 'succeeded' }], warnings: [] }));
    api.deps.jobs.poll();
    expect((await get(`/api/jobs/${snap.id}`)).status).toBe('ready');
  });
  it('direct mode is explicit: the plan and generate commands switch, and the snapshot carries the mode', async () => {
    setup();
    const job = (await (await post('/api/jobs', { bookId: BOOK, pageId: PAGE, mode: 'direct' })).json()) as Record<string, any>;
    expect(job.mode).toBe('direct');
    expect(runner.started[0]!.argv.slice(2, 7)).toEqual(['plan', '--book', BOOK, '--page', PAGE]);
    expect(jobCommand(dir, { ...job, phase: 'generate' } as never, 'generate')).toEqual(['direct', '--book', BOOK, '--page', PAGE, '--revoke-approvals-after']);
  });

  it('without a stored story the job waits in created; POST /plan starts it once the story exists', async () => {
    const job = (await (await post('/api/jobs', { bookId: BOOK, pageId: PAGE })).json()) as Record<string, any>;
    expect(job.status).toBe('created');
    expect(runner.started).toHaveLength(0);
    expect((await post(`/api/jobs/${job.id}/plan`, { features: { narration: false } })).status).toBe(409);
    setup(false);
    const r = await post(`/api/jobs/${job.id}/plan`, { features: { narration: false, discoveries: false, conversations: false }, voices: { narratorVoiceId: 'voiceNarrator1' } });
    expect(r.status).toBe(200);
    expect(planFeatures(bookPaths(dir, BOOK), PAGE)).toMatchObject({ narration: false, discoveries: false, voices: { narratorVoiceId: 'voiceNarrator1' } });
    expect(runner.started).toHaveLength(1);
  });

  it('GET /api/voices needs the token and returns a ranked shortlist with preview urls', async () => {
    expect((await fetch(`${base}/api/voices?for=narrator`)).status).toBe(401);
    const n = (await get('/api/voices?for=narrator')) as { rankedFor: string; voices: Array<{ voiceId: string; previewUrl?: string }> };
    expect(n.rankedFor).toBe('narrator');
    expect(n.voices[0]).toMatchObject({ voiceId: 'voiceNarrator1', previewUrl: 'https://example.test/p.mp3' });
    const c = (await get('/api/voices?for=character')) as typeof n;
    expect(c.voices[0]!.voiceId).toBe('voiceCartoon22');
    expect((await fetch(`${base}/api/voices?for=robot`, { headers: auth })).status).toBe(400);
  });
});
