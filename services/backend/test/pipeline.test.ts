import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { toSceneGraph } from '@wonderpages/generation-engine';
import type { ExperiencePackage, GenerationRunConfig, ScenePlan } from '@wonderpages/shared';
import { FakeProcessRunner } from '../../../packages/generation-engine/test/support/fakeProcessRunner';
import { Ledger } from '../src/generation/ledger';
import { generateExperience } from '../src/generation/pipeline';
import { recordPlan } from '../src/generation/page';
import { bookPaths } from '../src/generation/paths';
import type { MeshyProvider, SoundProvider } from '../src/generation/providers';
import { defaultRunConfig, readRunConfig, writeRunConfig } from '../src/generation/runConfig';
import type { StepContext } from '../src/generation/steps';

const repo = join(__dirname, '..', '..', '..');
const KITTEN = join(repo, 'apps/xr-runtime/public/assets/generated/orange-kitten.glb');
const farmPlan = JSON.parse(readFileSync(join(repo, 'packages/generation-engine/test/fixtures/live-pipeline/farm-scene-plan.json'), 'utf8')) as ScenePlan;
const BOOK = 'farm-book';
const PAGE = 'page-1';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'wp-pipeline-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function fakeProviders() {
  const calls = { preview: 0, refine: 0, sound: 0 };
  let n = 0;
  const meshy: MeshyProvider = {
    async balance() {
      return 10_000;
    },
    async createPreview() {
      calls.preview++;
      return `preview-${++n}`;
    },
    async refine() {
      calls.refine++;
      return `refine-${++n}`;
    },
    async status(id) {
      return { status: 'SUCCEEDED', consumedCredits: id.startsWith('preview') ? 20 : 10 };
    },
    async downloadGlb(_id, path) {
      copyFileSync(KITTEN, path);
    },
    async close() {},
  };
  const mp3 = new Uint8Array(512);
  mp3.set([0x49, 0x44, 0x33, 0x04, 0x00, 0x00]);
  const sound: SoundProvider = {
    async generate() {
      calls.sound++;
      return { audio: mp3, format: 'mp3', reported: {} };
    },
  };
  return { calls, meshy, sound };
}

function context(approved: boolean, plan: ScenePlan = farmPlan) {
  const paths = bookPaths(dir, BOOK);
  const base = defaultRunConfig(BOOK);
  const cfg: GenerationRunConfig = { ...base, budget: { ...base.budget, maxMeshyCredits: 1000, maxSounds: 5 }, approvals: { meshy: approved, elevenlabs: approved } };
  writeRunConfig(paths, cfg);
  const p = fakeProviders();
  const ctx: StepContext = { paths, ledger: new Ledger(paths.ledger, paths.lock, BOOK), config: readRunConfig(paths, BOOK), meshy: async () => p.meshy, sound: () => p.sound };
  return { ctx, calls: p.calls, plan };
}

const readPkg = (d: string) => JSON.parse(readFileSync(join(d, 'experience.json'), 'utf8')) as ExperiencePackage;

describe('generateExperience in Direct_Mode', () => {
  it('writes the package and resolves every sentence with no missing-manifest warnings', async () => {
    const { ctx, calls } = context(true);
    const r = await generateExperience({ mode: 'direct', root: dir, bookId: BOOK, pageId: PAGE, plan: farmPlan, context: ctx });
    const pkg = r.package!;
    expect(pkg.complete).toBe(true);
    expect(pkg.sceneGraphWarnings).toEqual([]);
    expect(calls).toEqual({ preview: 5, refine: 5, sound: 1 });
    for (const f of ['scene-plan.json', 'asset-manifest.json', 'sound-manifest.json', 'report.json', 'experience.json', 'assets/hen.glb', 'sounds/rooster-crow.mp3']) {
      expect(existsSync(join(pkg.dir, f)), f).toBe(true);
    }
    const written = readPkg(pkg.dir);
    expect(Object.keys(written.assets).sort()).toEqual(farmPlan.assetRequirements.map((a) => a.assetId).sort());
    expect(written.report).toMatchObject({ mode: 'direct', meshyCredits: 150, sounds: 1 });
    expect(written.report.requirements.every((q) => q.status === 'succeeded')).toBe(true);
    expect(written.report.requirements.every((q) => q.reused === false)).toBe(true); // generated in this run
    for (const s of written.plan.sentences) expect(toSceneGraph(written.plan, s.sentenceId, written.assets).warnings).toEqual([]);
  });

  it('includes procedural assets in the manifest without calling a provider for them', async () => {
    const plan = structuredClone(farmPlan);
    const nest = plan.assetRequirements.find((a) => a.assetId === 'nest')!;
    nest.source = { kind: 'procedural', shape: 'sphere', color: '#c8a064' };
    const { ctx, calls } = context(true);
    const r = await generateExperience({ mode: 'direct', root: dir, bookId: BOOK, pageId: PAGE, plan, context: ctx });
    expect(calls.preview).toBe(4);
    expect(readPkg(r.package!.dir).assets.nest!.url).toMatch(/^procedural:sphere\?color=/);
    expect(r.package!.sceneGraphWarnings).toEqual([]);
  });

  it('reuses the cache on a second run with zero provider calls', async () => {
    const first = context(true);
    await generateExperience({ mode: 'direct', root: dir, bookId: BOOK, pageId: PAGE, plan: farmPlan, context: first.ctx });
    await new Promise((ok) => setTimeout(ok, 10));
    const second = context(true);
    const r = await generateExperience({ mode: 'direct', root: dir, bookId: BOOK, pageId: PAGE, plan: farmPlan, context: second.ctx });
    const report = readPkg(r.package!.dir).report;
    expect(report.requirements).toHaveLength(6);
    expect(report.requirements.every((q) => q.status === 'succeeded' && q.reused === true)).toBe(true);
    expect(second.calls).toEqual({ preview: 0, refine: 0, sound: 0 });
    expect(r.steps!.every((s) => s.reused)).toBe(true);
    expect(r.package!.complete).toBe(true);
  });

  it('skips generation with APPROVAL_REQUIRED and still writes a package that reports what is missing', async () => {
    const { ctx, calls } = context(false);
    const r = await generateExperience({ mode: 'direct', root: dir, bookId: BOOK, pageId: PAGE, plan: farmPlan, context: ctx });
    expect(calls).toEqual({ preview: 0, refine: 0, sound: 0 });
    expect(r.steps!.every((s) => s.status === 'skipped' && s.code === 'APPROVAL_REQUIRED')).toBe(true);
    const pkg = r.package!;
    expect(pkg.complete).toBe(false);
    const report = readPkg(pkg.dir).report;
    expect(report.warnings.some((w) => w.includes('is missing'))).toBe(true);
    expect(report.requirements.every((q) => q.status === 'skipped' && q.error?.code === 'APPROVAL_REQUIRED' && q.reused === false)).toBe(true);
    expect(report.meshyCredits).toBe(0);
  });
});

describe('generateExperience in Crew_Mode', () => {
  it('packages from existing ledger results after a DONE conductor run', async () => {
    // Direct-style generation already filled the ledger (as the conductor's workers would have).
    const done = context(true);
    await generateExperience({ mode: 'direct', root: dir, bookId: BOOK, pageId: PAGE, plan: farmPlan, context: done.ctx });
    rmSync(bookPaths(dir, BOOK).experience(PAGE), { recursive: true, force: true });
    await new Promise((ok) => setTimeout(ok, 10));

    const runner = new FakeProcessRunner();
    const p = generateExperience({ mode: 'crew', root: dir, bookId: BOOK, pageId: PAGE, crew: { runner, kiroBudget: 5, timeoutSeconds: 60, idleGraceSeconds: 1 } });
    await new Promise((ok) => setTimeout(ok, 20));
    runner.last.emitStdout(JSON.stringify({ status: 'done', slot: 'chat-1-1', credits: 2.5, items: [{ id: 'i1', status: 'done' }] }));
    runner.last.emitExit(0);
    const r = await p;

    const marker = JSON.parse(readFileSync(join(bookPaths(dir, BOOK).book, `run-${PAGE}.json`), 'utf8')) as { startedAt: string };
    expect(Date.parse(marker.startedAt)).toBe(Date.parse(readPkg(r.package!.dir).report.startedAt));
    expect(r.crew).toMatchObject({ ok: true, code: 'DONE', exitCode: 0 });
    expect(r.package!.complete).toBe(true);
    const report = readPkg(r.package!.dir).report;
    expect(report).toMatchObject({ mode: 'crew', kiroCredits: 2.5, crew: { status: 'DONE', exitCode: 0, runId: 'chat-1-1' } });
    expect(report.requirements.every((q) => q.status === 'succeeded')).toBe(true);
    // Everything was generated before this Crew run began, so it is reported as served from the cache.
    expect(report.requirements.every((q) => q.reused === true)).toBe(true);
  });

  it('reports a failed conductor run without a plan and does not write a package', async () => {
    const runner = new FakeProcessRunner();
    const p = generateExperience({ mode: 'crew', root: dir, bookId: BOOK, pageId: PAGE, crew: { runner, kiroBudget: 5, timeoutSeconds: 60, idleGraceSeconds: 1 } });
    await new Promise((ok) => setTimeout(ok, 20));
    runner.last.emitStdout(JSON.stringify({ status: 'waiting', asks: [] }));
    runner.last.emitExit(3);
    const r = await p;
    expect(r.crew).toMatchObject({ ok: false, code: 'APPROVAL_REQUIRED' });
    expect(r.package).toBeUndefined();
  });

  it('packages with a warning when the run failed but a plan exists', async () => {
    const { ctx } = context(false);
    recordPlan(ctx.paths, PAGE, farmPlan, ctx.ledger);
    const runner = new FakeProcessRunner();
    const p = generateExperience({ mode: 'crew', root: dir, bookId: BOOK, pageId: PAGE, crew: { runner, kiroBudget: 5, timeoutSeconds: 60, idleGraceSeconds: 1 } });
    await new Promise((ok) => setTimeout(ok, 20));
    runner.last.emitStdout(JSON.stringify({ status: 'waiting' }));
    runner.last.emitExit(3);
    const r = await p;
    expect(r.package!.complete).toBe(false);
    expect(readPkg(r.package!.dir).report.warnings.some((w) => w.includes('APPROVAL_REQUIRED'))).toBe(true);
  });
});
