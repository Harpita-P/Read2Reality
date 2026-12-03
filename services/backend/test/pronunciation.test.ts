import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AUTO_APPROVAL_CEILING, NARRATION_DEFAULTS, PRONUNCIATION_CONFIG, type CostReport, type ExperiencePackage, type ScenePlan } from '@wonderpages/shared';
import { pronunciationTargets, validateExperiencePackage } from '@wonderpages/xr-behaviors';
import { buildCostReport, clampApprovalCaps } from '../src/generation/costReport';
import { elevenLabsNarrationProvider } from '../src/generation/elevenLabs';
import { Ledger } from '../src/generation/ledger';
import { planNarrationForPage } from '../src/generation/narrationPage';
import { buildPackage } from '../src/generation/packaging';
import { recordPlan } from '../src/generation/page';
import { bookPaths } from '../src/generation/paths';
import { addPronunciationsToPackage, estimatePronunciations, pronunciationRequirements, runPronunciationStep } from '../src/generation/pronunciation';
import { defaultRunConfig, writeRunConfig } from '../src/generation/runConfig';
import type { StepContext } from '../src/generation/steps';
import { autoApprovalRequest } from '../src/jobs/pipeline';
const repo = join(__dirname, '..', '..', '..');
const farmPlan = JSON.parse(readFileSync(join(repo, 'packages/generation-engine/test/fixtures/live-pipeline/farm-scene-plan.json'), 'utf8')) as ScenePlan;
const BOOK = 'farm-book';
const PAGE = 'page-1';
const NARRATOR = 'narratorVoice1';
const mp3b64 = (() => {
  const b = new Uint8Array(2048);
  b.set([0x49, 0x44, 0x33, 0x04, 0x00, 0x00]);
  return Buffer.from(b).toString('base64');
})();
let dir: string;
let savedKey: string | undefined;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'wp-pron-'));
  savedKey = process.env.ELEVENLABS_API_KEY;
  process.env.ELEVENLABS_API_KEY = 'test-key-not-real';
});
afterEach(() => {
  if (savedKey === undefined) delete process.env.ELEVENLABS_API_KEY;
  else process.env.ELEVENLABS_API_KEY = savedKey;
  rmSync(dir, { recursive: true, force: true });
});
function setup(o: { approved?: boolean; max?: number; status?: number } = {}) {
  const paths = bookPaths(dir, BOOK);
  const ledger = new Ledger(paths.ledger, paths.lock, BOOK);
  const base = defaultRunConfig(BOOK);
  const config = { ...base, budget: { ...base.budget, maxNarrationCharacters: o.max ?? 0 }, approvals: { meshy: false, elevenlabs: false, narration: o.approved ?? false } };
  writeRunConfig(paths, config);
  recordPlan(paths, PAGE, farmPlan, ledger);
  planNarrationForPage(paths, PAGE, ledger, { voiceId: NARRATOR, settings: { speed: 0.7 } });
  const calls: { url: string; body: any }[] = [];
  const fn = (async (url: string, init: RequestInit) => {
    const body = JSON.parse(init.body as string);
    calls.push({ url, body });
    if (o.status && o.status !== 200) return new Response('nope', { status: o.status });
    return new Response(JSON.stringify({ audio_base64: mp3b64 }), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as unknown as typeof fetch;
  const ctx: StepContext = { paths, ledger, config, narration: () => elevenLabsNarrationProvider(dir, fn) };
  return { paths, ledger, calls, ctx };
}
describe('pronunciation planning', () => {
  const narrator = { ...NARRATION_DEFAULTS, voiceId: NARRATOR };
  it('has one requirement per distinct name, keyed independently of sentences, at the pronunciation speed', () => {
    const p = pronunciationRequirements(BOOK, farmPlan, narrator);
    const targets = pronunciationTargets(farmPlan);
    expect(Object.keys(p.keyBySlug)).toEqual(targets.map((t) => t.slug));
    expect(p.generated.length).toBe(new Set(targets.map((t) => t.word)).size);
    for (const r of p.generated) {
      expect(r.key).toMatch(new RegExp(`^${BOOK}:narration:[0-9a-f]{24}$`));
      expect(r.inputs).toMatchObject({ kind: 'narration', pronunciation: true, voiceId: NARRATOR, modelId: narrator.modelId, settings: { speed: PRONUNCIATION_CONFIG.speed } });
    }
    // voice, word and speed are part of the key
    const other = pronunciationRequirements(BOOK, farmPlan, { ...narrator, voiceId: 'differentVoice1' });
    expect(other.generated[0]!.key).not.toBe(p.generated[0]!.key);
  });
  it('dry run estimates from the recorded narrator, and counts cached clips as free', async () => {
    const s = setup({ approved: true, max: 10_000 });
    const r = estimatePronunciations(s.paths, PAGE, s.ledger)!;
    expect(r).toMatchObject({ voiceId: NARRATOR, speed: 0.8, clipsToGenerate: r.clips });
    expect(r.charactersToGenerate).toBe(r.entities.filter((e, i, a) => a.findIndex((x) => x.word === e.word) === i).reduce((n, e) => n + e.characters, 0));
    expect(s.calls).toHaveLength(0);
    await runPronunciationStep(s.ctx, PAGE);
    expect(estimatePronunciations(s.paths, PAGE, s.ledger)).toMatchObject({ clipsToGenerate: 0, charactersToGenerate: 0, estimatedCredits: 0 });
  });
});
describe('pronunciation step', () => {
  it('sends the narrator voice, model and speed, then reuses the cache', async () => {
    const s = setup({ approved: true, max: 10_000 });
    const first = await runPronunciationStep(s.ctx, PAGE);
    expect(first).toMatchObject({ status: 'done', failed: [] });
    expect(first.generated).toBe(s.calls.length);
    for (const c of s.calls) {
      expect(c.url).toContain(`/v1/text-to-speech/${NARRATOR}/with-timestamps`);
      expect(c.body.model_id).toBe(NARRATION_DEFAULTS.modelId);
      expect(c.body.voice_settings.speed).toBe(0.8);
      expect(c.body.text.length).toBeLessThanOrEqual(PRONUNCIATION_CONFIG.maxCharacters);
    }
    const n = s.calls.length;
    const again = await runPronunciationStep(s.ctx, PAGE);
    expect(again).toMatchObject({ generated: 0, reused: first.clips });
    expect(s.calls).toHaveLength(n);
  });
  it('is guarded by the narration approval and budget like Read Aloud, and never throws', async () => {
    const off = setup({ approved: false, max: 0 });
    const r = await runPronunciationStep(off.ctx, PAGE);
    expect(r.status).toBe('done');
    expect(r.failed.every((f) => f.code === 'APPROVAL_REQUIRED')).toBe(true);
    expect(off.calls).toHaveLength(0);
  });
  it('a provider failure is reported per clip and does not throw', async () => {
    const s = setup({ approved: true, max: 10_000, status: 500 });
    const r = await runPronunciationStep(s.ctx, PAGE);
    expect(r.status).toBe('done');
    expect(r.failed.length).toBeGreaterThan(0);
    expect(r.generated).toBe(0);
  });
  it('--approved spends only the missing clips without touching run.json', async () => {
    const s = setup({ approved: false, max: 0 });
    const before = readFileSync(s.paths.runConfig, 'utf8');
    const r = await runPronunciationStep(s.ctx, PAGE, { approved: true });
    expect(r).toMatchObject({ status: 'done', failed: [] });
    expect(r.generated).toBeGreaterThan(0);
    expect(readFileSync(s.paths.runConfig, 'utf8')).toBe(before);
  });
});
describe('package field', () => {
  it('buildPackage lists the clips; the backfill adds only the new field and files, and the package validates', async () => {
    const s = setup({ approved: true, max: 10_000 });
    const built = buildPackage(s.paths, PAGE, s.ledger, { mode: 'direct', startedAt: new Date().toISOString() });
    const file = join(built.dir, 'experience.json');
    const old = JSON.parse(readFileSync(file, 'utf8')) as ExperiencePackage;
    expect(old.pronunciations).toBeUndefined(); // nothing generated yet: an old-style package
    const codes = (p: unknown) => {
      const r = validateExperiencePackage(p);
      return r.ok ? [] : r.issues.map((i) => i.code + i.path);
    };
    const oldCodes = codes(old);
    await runPronunciationStep(s.ctx, PAGE);
    expect(addPronunciationsToPackage(s.paths, PAGE, s.ledger)).toBeGreaterThan(0);
    const next = JSON.parse(readFileSync(file, 'utf8')) as ExperiencePackage;
    const { pronunciations, ...rest } = next;
    expect(rest).toEqual(old);
    for (const [slug, e] of Object.entries(pronunciations!)) {
      expect(e.url).toBe(`pronunciations/${slug}.mp3`);
      expect(existsSync(join(built.dir, e.url))).toBe(true);
    }
    expect(codes(next)).toEqual(oldCodes);
    // A full repackage lists the same clips.
    const again = buildPackage(s.paths, PAGE, s.ledger, { mode: 'direct', startedAt: new Date().toISOString() });
    expect(Object.keys(again.pkg.pronunciations ?? {})).toEqual(Object.keys(pronunciations!));
  });
});
describe('cost report and ceiling', () => {
  it('prices the pronunciation characters inside the narration cap and the auto-approval request', () => {
    const s = setup({ approved: false, max: 0 });
    const report = buildCostReport(s.paths, PAGE, s.ledger);
    const est = estimatePronunciations(s.paths, PAGE, s.ledger)!;
    expect(report.totals.pronunciationCharacters).toBe(est.charactersToGenerate);
    expect(report.suggestedCaps.maxElevenLabsCharacters).toBe(report.totals.narrationCharacters + est.charactersToGenerate);
    expect(report.totals.elevenLabsCredits).toBeGreaterThanOrEqual(est.estimatedCredits);
    const req = autoApprovalRequest(report);
    expect(req.maxElevenLabsCharacters).toBe(Math.ceil(report.suggestedCaps.maxElevenLabsCharacters * 1.5));
    expect(clampApprovalCaps(report, req, { meshyCredits: 600, elevenLabsCharacters: 20_000, sounds: 20 }).budget.maxNarrationCharacters).toBeGreaterThanOrEqual(report.suggestedCaps.maxElevenLabsCharacters);
    // Pronunciations alone never exceed the ceiling, but they count toward it.
    const near = { ...report, suggestedCaps: { ...report.suggestedCaps, maxElevenLabsCharacters: AUTO_APPROVAL_CEILING.elevenLabsCharacters } } as CostReport;
    expect(() => autoApprovalRequest(near)).not.toThrow();
    const over = { ...report, suggestedCaps: { ...report.suggestedCaps, maxElevenLabsCharacters: AUTO_APPROVAL_CEILING.elevenLabsCharacters + 1 } } as CostReport;
    expect(() => autoApprovalRequest(over)).toThrowError(expect.objectContaining({ code: 'COST_CEILING_EXCEEDED' }));
  });
});
