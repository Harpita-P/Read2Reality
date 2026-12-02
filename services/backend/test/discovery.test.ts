// Word Discovery generation integration: requirement keys, packaging, the plan-discoveries merge and
// its cost report. Fake providers and a fake agent runner; no network, no paid or Kiro calls.
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mergeDiscoveries, stripDiscoveries, validateDiscoveryPlanOutput } from '@wonderpages/generation-engine';
import { DISCOVERY_PLAN_SCHEMA_VERSION, type ExperiencePackage, type GenerationRunConfig, type ScenePlan, type StorybookAnalysis } from '@wonderpages/shared';
import { Ledger } from '../src/generation/ledger';
import { generateExperience } from '../src/generation/pipeline';
import { buildDiscoveryReport, discoveryReportFile, pageFiles, planDiscoveriesForPage, readPlan, recordAnalysis, recordPlan, recordStory, requirementSummaries, type DiscoveryAgents } from '../src/generation/page';
import { bookPaths } from '../src/generation/paths';
import type { MeshyProvider, SoundProvider } from '../src/generation/providers';
import { requirementsFromPlan } from '../src/generation/requirements';
import { defaultRunConfig, readRunConfig, writeRunConfig } from '../src/generation/runConfig';
import type { StepContext } from '../src/generation/steps';

const repo = join(__dirname, '..', '..', '..');
const fx = (n: string) => join(repo, 'packages/generation-engine/test/fixtures/live-pipeline', n);
const KITTEN = join(repo, 'apps/xr-runtime/public/assets/generated/orange-kitten.glb');
const farmPlan = JSON.parse(readFileSync(fx('farm-scene-plan.json'), 'utf8')) as ScenePlan;
const farmAnalysis = JSON.parse(readFileSync(fx('farm-analysis.json'), 'utf8')) as StorybookAnalysis;
const BOOK = 'farm-book';
const PAGE = 'page-1';
const STORY_KEYS = [
  'farm-book:asset:0e00527921b3b92e6b61890f', // hen
  'farm-book:asset:e9ba64962572646b02793e4e', // nest
  'farm-book:asset:9fcc3daea2a30b6b3c07c099', // rooster
  'farm-book:asset:141d00188465876b671aba51', // bat
  'farm-book:asset:d1ec29f1d3c439893af49feb', // barn
  'farm-book:sound:c9dd73d61364638bb2e518a6', // rooster-crow
];
const CAVE = 'A small bright cave opening in a rocky hill, soft cartoon style';

const fact = (text: string, name: string) => ({ text, visualConcept: { name, description: `a small ${name}` }, qualifier: false, source: 'supplemental' as const });
const BAT = {
  word: 'bat',
  entityRef: 'bat',
  facts: [fact('Bats rest hanging upside down', 'crescent moon'), fact('Many bats live in caves', 'cave'), fact('Bats hunt after the sun sets', 'barn')],
};
const withDiscoveries: StorybookAnalysis = { ...farmAnalysis, discoveries: [BAT] };
const facts = (...visuals: unknown[]) => visuals.map((visual, factIndex) => ({ factIndex, visual }));
const BAT_INTENT = {
  entityRef: 'bat',
  facts: facts(
    { kind: 'procedural', shape: 'crescent+star', color: '#f5e6a8', heightMeters: 0.1 },
    { kind: 'generate', prompt: CAVE, heightMeters: 0.2 },
    { kind: 'story-entity', entitySlug: 'barn', heightMeters: 0.2 },
  ),
};

/** Farm plan with the BAT discovery compiled by the real compiler. */
function mergedPlan(): ScenePlan {
  const r = validateDiscoveryPlanOutput({ schemaVersion: DISCOVERY_PLAN_SCHEMA_VERSION, discoveries: [BAT_INTENT] }, farmPlan, withDiscoveries);
  if (!r.ok) throw new Error(JSON.stringify(r.issues));
  return mergeDiscoveries(farmPlan, r);
}

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'wp-discovery-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('discovery requirements', () => {
  it('keeps the story keys byte-identical and tags discovery requirements', () => {
    const story = requirementsFromPlan(BOOK, farmPlan);
    expect(story.generated.map((r) => r.key)).toEqual(STORY_KEYS);
    const merged = requirementsFromPlan(BOOK, mergedPlan());
    expect(merged.generated.map((r) => r.key).slice(0, 6)).toEqual(STORY_KEYS);
    expect(merged.generated.slice(0, 6).some((r) => r.role)).toBe(false);
    // The procedural visual and the reused story barn add nothing; the cave is the one new key.
    expect(merged.generated).toHaveLength(7);
    expect(merged.generated[6]).toMatchObject({ role: 'discovery', inputs: { kind: 'asset', prompt: CAVE, heightMeters: 0.2 } });
    expect(merged.discoveryProcedural).toHaveLength(1);
  });

  it('dedups discovery visuals against story assets and against each other', () => {
    const plan = structuredClone(mergedPlan());
    const barn = farmPlan.assetRequirements.find((a) => a.assetId === 'barn')!;
    const mk = (id: string, prompt: string, heightMeters: number) => ({ id, label: id, assetId: id, source: { kind: 'generate' as const, prompt }, heightMeters, role: 'discovery' as const });
    plan.discoveryEntities = [
      mk('d-barn-copy', (barn.source as { prompt: string }).prompt, barn.heightMeters), // identical to the story barn
      mk('d-cave-a', CAVE, 0.2),
      mk('d-cave-b', CAVE, 0.2), // identical to d-cave-a
      mk('d-cave-tall', CAVE, 0.25), // different height: a different key
    ];
    const r = requirementsFromPlan(BOOK, plan);
    expect(r.generated).toHaveLength(8);
    expect(r.keyById['d-barn-copy']).toBe(r.keyById.barn);
    expect(r.keyById['d-cave-a']).toBe(r.keyById['d-cave-b']);
    expect(r.keyById['d-cave-tall']).not.toBe(r.keyById['d-cave-a']);
    expect(r.generated.filter((q) => q.role === 'discovery').map((q) => (q.inputs as { assetId: string }).assetId)).toEqual(['d-cave-a', 'd-cave-tall']);
  });

  it('marks the role in requirement summaries', () => {
    const paths = bookPaths(dir, BOOK);
    const ledger = new Ledger(paths.ledger, paths.lock, BOOK);
    recordPlan(paths, PAGE, mergedPlan(), ledger);
    const summaries = requirementSummaries(paths, PAGE, ledger);
    expect(summaries.filter((s) => s.role === 'discovery')).toHaveLength(1);
    expect(summaries.filter((s) => !s.role).map((s) => s.key)).toEqual(STORY_KEYS);
  });
});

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

function context(approved: boolean) {
  const paths = bookPaths(dir, BOOK);
  const base = defaultRunConfig(BOOK);
  const cfg: GenerationRunConfig = { ...base, budget: { ...base.budget, maxMeshyCredits: 1000, maxSounds: 5 }, approvals: { meshy: approved, elevenlabs: approved } };
  writeRunConfig(paths, cfg);
  const p = fakeProviders();
  const ctx: StepContext = { paths, ledger: new Ledger(paths.ledger, paths.lock, BOOK), config: readRunConfig(paths, BOOK), meshy: async () => p.meshy, sound: () => p.sound };
  return { ctx, calls: p.calls };
}
const readPkg = (d: string) => JSON.parse(readFileSync(join(d, 'experience.json'), 'utf8')) as ExperiencePackage;

describe('discovery packaging', () => {
  it('writes the discovery manifests: files under assets/, procedural URLs, story reuse by id', async () => {
    const { ctx, calls } = context(true);
    const r = await generateExperience({ mode: 'direct', root: dir, bookId: BOOK, pageId: PAGE, plan: mergedPlan(), context: ctx });
    expect(calls).toEqual({ preview: 6, refine: 6, sound: 1 }); // five story assets + one cave
    expect(r.package!.complete).toBe(true);
    const pkg = readPkg(r.package!.dir);
    expect(Object.keys(pkg.assets).sort()).toEqual(['barn', 'bat', 'hen', 'nest', 'rooster']);
    const disc = pkg.discoveries!;
    const caveId = pkg.plan.discoveryEntities!.find((e) => e.source.kind === 'generate')!.assetId;
    const moonId = pkg.plan.discoveryEntities!.find((e) => e.source.kind === 'procedural')!.assetId;
    expect(disc.assets[caveId]!.url).toBe(`assets/${caveId}.glb`);
    expect(existsSync(join(r.package!.dir, 'assets', `${caveId}.glb`))).toBe(true);
    expect(disc.assets[moonId]!.url).toMatch(/^procedural:crescent\+star\?color=/);
    expect(disc.sounds).toEqual({});
    const barnFact = pkg.plan.discoveries![0]!.facts[2]!;
    expect(barnFact.visual).toMatchObject({ assetId: 'barn', storyAsset: true });
    expect(disc.assets.barn).toBeUndefined();
    expect(pkg.report.requirements.filter((q) => q.role === 'discovery').map((q) => q.id).sort()).toEqual([caveId, moonId].sort());
  });

  it('warns, without failing the package, when a discovery asset is not generated', async () => {
    const { ctx, calls } = context(true);
    const first = await generateExperience({ mode: 'direct', root: dir, bookId: BOOK, pageId: PAGE, plan: farmPlan, context: ctx });
    expect(first.package!.complete).toBe(true);
    expect(calls.preview).toBe(5);
    const off = context(false); // no approval: the new cave asset cannot be generated
    const r = await generateExperience({ mode: 'direct', root: dir, bookId: BOOK, pageId: PAGE, plan: mergedPlan(), context: off.ctx });
    expect(off.calls.preview).toBe(0);
    expect(r.package!.complete).toBe(true);
    const pkg = readPkg(r.package!.dir);
    expect(pkg.report.warnings.some((w) => w.startsWith('Discovery asset') && w.includes('unavailable'))).toBe(true);
    const caveId = pkg.plan.discoveryEntities!.find((e) => e.source.kind === 'generate')!.assetId;
    expect(pkg.discoveries!.assets[caveId]).toBeUndefined();
  });
});

describe('plan-discoveries', () => {
  function setup() {
    const paths = bookPaths(dir, BOOK);
    const ledger = new Ledger(paths.ledger, paths.lock, BOOK);
    recordStory(paths, PAGE, farmAnalysis.sentences.map((s) => s.text).join(' '));
    recordAnalysis(paths, PAGE, farmAnalysis);
    recordPlan(paths, PAGE, farmPlan, ledger);
    return { paths, ledger };
  }
  const metrics = { durationMs: 0, inputChars: 0, sentenceCount: 0, entityCount: 0, vocabularyCount: 0, attempts: 0 };
  /** Fake agents: the analyst returns fixture discoveries; the architect output goes through the real validator and compiler. */
  const fakeAgents = (tamper?: (plan: ScenePlan) => ScenePlan): DiscoveryAgents => ({
    analyzeDiscoveries: async () => ({ ok: true, discoveries: [BAT], metrics }),
    planDiscoveries: async (plan, analysis) => {
      const r = validateDiscoveryPlanOutput({ schemaVersion: DISCOVERY_PLAN_SCHEMA_VERSION, discoveries: [BAT_INTENT] }, plan, analysis);
      if (!r.ok) throw new Error(JSON.stringify(r.issues));
      const merged = mergeDiscoveries(plan, r);
      return { ok: true, discoveries: r.discoveries, discoveryEntities: r.discoveryEntities, plan: tamper ? tamper(merged) : merged, metrics: { ...metrics } } as never;
    },
  });

  it('merges, records the plan and reports new, reused and procedural visuals', async () => {
    const { paths, ledger } = setup();
    const before = readFileSync(pageFiles(paths, PAGE).plan, 'utf8');
    const report = await planDiscoveriesForPage(paths, PAGE, ledger, fakeAgents());
    const stored = readPlan(paths, PAGE);
    expect(JSON.stringify(stripDiscoveries(stored))).toBe(JSON.stringify(JSON.parse(before)));
    expect(stored.discoveries).toHaveLength(1);
    expect(report.counts).toEqual({ newAssets: 1, reusedCached: 0, reusedStoryAssets: 1, procedural: 1, newSounds: 0 });
    expect(report.estimate).toMatchObject({ meshyCredits: 30, elevenLabsSounds: 0 });
    expect(report.newAssets[0]).toMatchObject({ prompt: CAVE, heightMeters: 0.2 });
    expect(report.discoveries[0]!.facts.map((f) => f.resolution)).toEqual(['procedural', 'new', 'reused-story-asset']);
    expect(report.nextCommands.join('\n')).toContain(`direct --book ${BOOK} --page ${PAGE}`);
    expect(JSON.parse(readFileSync(discoveryReportFile(paths, PAGE), 'utf8')).counts.newAssets).toBe(1);
    expect(JSON.parse(readFileSync(pageFiles(paths, PAGE).analysis, 'utf8')).discoveries).toHaveLength(1);
  });

  it('counts a discovery asset already succeeded in the ledger as reused cached', async () => {
    const { paths } = setup();
    const { ctx } = context(true);
    await generateExperience({ mode: 'direct', root: dir, bookId: BOOK, pageId: PAGE, plan: mergedPlan(), context: ctx });
    const report = buildDiscoveryReport(paths, BOOK, PAGE, mergedPlan(), ctx.ledger, true);
    expect(report.counts).toMatchObject({ newAssets: 0, reusedCached: 1, reusedStoryAssets: 1, procedural: 1 });
    expect(report.estimate.meshyCredits).toBe(0);
  });

  it('--dry-run writes sidecars only and leaves the stored plan and ledger alone', async () => {
    const { paths, ledger } = setup();
    const planBefore = readFileSync(pageFiles(paths, PAGE).plan, 'utf8');
    const entriesBefore = Object.keys(ledger.read().entries).length;
    const report = await planDiscoveriesForPage(paths, PAGE, ledger, { ...fakeAgents(), dryRun: true });
    expect(report.dryRun).toBe(true);
    expect(readFileSync(pageFiles(paths, PAGE).plan, 'utf8')).toBe(planBefore);
    expect(Object.keys(ledger.read().entries)).toHaveLength(entriesBefore);
    expect(existsSync(join(pageFiles(paths, PAGE).dir, 'plan.discoveries.dry-run.json'))).toBe(true);
  });

  it('aborts without writing when the story portion changes', async () => {
    const { paths, ledger } = setup();
    const planBefore = readFileSync(pageFiles(paths, PAGE).plan, 'utf8');
    for (const tamper of [
      (p: ScenePlan) => ({ ...p, assetRequirements: p.assetRequirements.map((a) => (a.assetId === 'hen' ? { ...a, heightMeters: 0.16 } : a)) }),
      (p: ScenePlan) => ({ ...p, sentences: p.sentences.map((s, i) => (i === 0 ? { ...s, text: s.text + '!' } : s)) }),
    ]) {
      await expect(planDiscoveriesForPage(paths, PAGE, ledger, fakeAgents(tamper))).rejects.toMatchObject({ code: 'STORY_CHANGED' });
    }
    expect(readFileSync(pageFiles(paths, PAGE).plan, 'utf8')).toBe(planBefore);
    expect(existsSync(discoveryReportFile(paths, PAGE))).toBe(false);
  });

  it('loads the analysis from --analysis when none is stored', async () => {
    const paths = bookPaths(dir, BOOK);
    const ledger = new Ledger(paths.ledger, paths.lock, BOOK);
    recordStory(paths, PAGE, farmAnalysis.sentences.map((s) => s.text).join(' '));
    recordPlan(paths, PAGE, farmPlan, ledger);
    mkdirSync(dir, { recursive: true });
    const file = join(dir, 'analysis.json');
    writeFileSync(file, JSON.stringify(farmAnalysis));
    const report = await planDiscoveriesForPage(paths, PAGE, ledger, { ...fakeAgents(), analysisFile: file });
    expect(report.counts.newAssets).toBe(1);
  });
});
