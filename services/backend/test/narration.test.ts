import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { NARRATION_DEFAULTS, type ExperiencePackage, type GenerationRunConfig, type ScenePlan } from '@wonderpages/shared';
import { validateExperiencePackage } from '@wonderpages/xr-behaviors';
import { elevenLabsNarrationProvider } from '../src/generation/elevenLabs';
import { Ledger } from '../src/generation/ledger';
import { alignmentToWords, estimateWordTimings, narrationKey, narrationRequirements, resolveNarrationConfig } from '../src/generation/narration';
import { planNarrationForPage } from '../src/generation/narrationPage';
import { buildPackage } from '../src/generation/packaging';
import { recordPlan } from '../src/generation/page';
import { bookPaths } from '../src/generation/paths';
import type { CharacterAlignment } from '../src/generation/providers';
import { requirementsFromPlan } from '../src/generation/requirements';
import { defaultRunConfig, writeRunConfig } from '../src/generation/runConfig';
import { runNarrationStep, type StepContext } from '../src/generation/steps';
const repo = join(__dirname, '..', '..', '..');
const farmPlan = JSON.parse(readFileSync(join(repo, 'packages/generation-engine/test/fixtures/live-pipeline/farm-scene-plan.json'), 'utf8')) as ScenePlan;
const BOOK = 'farm-book';
const PAGE = 'page-1';
const FAKE_KEY = 'test-key-DO-NOT-LEAK-123';
/** Character timings of 0.1 s each for exactly `text`. */
const alignFor = (text: string): CharacterAlignment => ({
  characters: [...text],
  starts: [...text].map((_, i) => i * 0.1),
  ends: [...text].map((_, i) => (i + 1) * 0.1),
});
describe('word timings', () => {
  it('maps character timings to words, leaving punctuation outside the span', () => {
    const text = 'Hello, "big" world!';
    const words = alignmentToWords(text, alignFor(text))!;
    expect(words.map((w) => w.text)).toEqual(['Hello', 'big', 'world']);
    for (const w of words) expect(text.slice(w.charStart, w.charEnd)).toBe(w.text);
    expect(words[0]).toMatchObject({ start: 0, end: 0.5 });
    expect(words[2]!.start).toBeCloseTo(1.3);
    for (let i = 1; i < words.length; i++) expect(words[i]!.start).toBeGreaterThanOrEqual(words[i - 1]!.start);
  });
  it('still maps when the provider alignment differs slightly from the text', () => {
    const text = 'One  two';
    const a = alignFor('One two'); // double space collapsed
    const words = alignmentToWords(text, a)!;
    expect(words.map((w) => text.slice(w.charStart, w.charEnd))).toEqual(['One', 'two']);
  });
  it('returns undefined without usable alignment, and the estimator covers the duration in order', () => {
    expect(alignmentToWords('Hi there', undefined)).toBeUndefined();
    expect(alignmentToWords('Hi there', { characters: [], starts: [], ends: [] })).toBeUndefined();
    const words = estimateWordTimings('The hens were sleeping.', 4);
    expect(words.map((w) => w.text)).toEqual(['The', 'hens', 'were', 'sleeping']);
    expect(words[0]!.start).toBe(0);
    expect(words.at(-1)!.end).toBeCloseTo(4, 2);
    for (let i = 1; i < words.length; i++) expect(words[i]!.start).toBeCloseTo(words[i - 1]!.end, 2);
  });
});
describe('narration requirements and keys', () => {
  it('leaves story, discovery and sound requirements untouched and keys sentence text exactly', () => {
    const before = JSON.stringify(requirementsFromPlan(BOOK, farmPlan));
    const n = narrationRequirements(BOOK, farmPlan, NARRATION_DEFAULTS);
    expect(JSON.stringify(requirementsFromPlan(BOOK, farmPlan))).toBe(before);
    expect(n.generated).toHaveLength(new Set(farmPlan.sentences.map((s) => s.text)).size);
    for (const r of n.generated) {
      expect(r.key).toMatch(new RegExp(`^${BOOK}:narration:[0-9a-f]{24}$`));
      expect(requirementsFromPlan(BOOK, farmPlan).generated.map((g) => g.key)).not.toContain(r.key);
    }
    for (const s of farmPlan.sentences) {
      const r = n.generated.find((g) => g.key === n.keyBySentence[s.sentenceId])!;
      expect((r.inputs as { text: string }).text).toBe(s.text);
    }
  });
  it('changes the key with the voice, model or settings, and not with the sentence id', () => {
    const base = { text: 'Hi.', ...NARRATION_DEFAULTS };
    const k = narrationKey(BOOK, base);
    expect(narrationKey(BOOK, { ...base, voiceId: 'other' })).not.toBe(k);
    expect(narrationKey(BOOK, { ...base, modelId: 'eleven_v3' })).not.toBe(k);
    expect(narrationKey(BOOK, { ...base, settings: { stability: 0.9 } })).not.toBe(k);
    expect(narrationKey(BOOK, { ...base, settings: { ...base.settings, speed: 1 } })).not.toBe(k);
    expect(narrationKey(BOOK, { ...base })).toBe(k);
  });
  it('resolves defaults, then run.json, then overrides', () => {
    expect(resolveNarrationConfig()).toEqual(NARRATION_DEFAULTS);
    expect(NARRATION_DEFAULTS.settings?.speed).toBe(0.7);
    // A recorded narrator (narration.json) is complete, so the new default never changes its speed.
    expect(resolveNarrationConfig({ ...NARRATION_DEFAULTS, settings: { ...NARRATION_DEFAULTS.settings, speed: 0.75 } }).settings?.speed).toBe(0.75);
    expect(resolveNarrationConfig(undefined, { settings: { speed: 5 } }).settings).toMatchObject({ speed: 1.2, stability: 0.4 });
    expect(resolveNarrationConfig({ settings: { speed: 0.1 } }).settings?.speed).toBe(0.7);
    expect(resolveNarrationConfig({ voiceId: 'a' }, { modelId: 'm' })).toMatchObject({ voiceId: 'a', modelId: 'm', outputFormat: 'mp3_44100_128' });
    expect(resolveNarrationConfig({ voiceId: 'a' }, { voiceId: undefined }).voiceId).toBe('a');
  });
});
const mp3b64 = (() => {
  const b = new Uint8Array(2048);
  b.set([0x49, 0x44, 0x33, 0x04, 0x00, 0x00]);
  return Buffer.from(b).toString('base64');
})();
function fakeFetch(respond: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fn = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return respond(url, init);
  }) as unknown as typeof fetch;
  return { fn, calls };
}
const okBody = (text: string) =>
  new Response(
    JSON.stringify({
      audio_base64: mp3b64,
      alignment: { characters: [...text], character_start_times_seconds: alignFor(text).starts, character_end_times_seconds: alignFor(text).ends },
    }),
    { status: 200, headers: { 'content-type': 'application/json', 'character-cost': String(text.length) } },
  );
let dir: string;
let savedKey: string | undefined;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'wp-narration-'));
  savedKey = process.env.ELEVENLABS_API_KEY;
  process.env.ELEVENLABS_API_KEY = FAKE_KEY;
});
afterEach(() => {
  if (savedKey === undefined) delete process.env.ELEVENLABS_API_KEY;
  else process.env.ELEVENLABS_API_KEY = savedKey;
  rmSync(dir, { recursive: true, force: true });
});
describe('elevenLabsNarrationProvider with a fake fetch', () => {
  const req = { text: 'The hens sleep.', voiceId: 'voice-1', modelId: 'eleven_multilingual_v2', outputFormat: 'mp3_44100_128', settings: { stability: 0.4 } };
  it('posts to with-timestamps and returns audio and alignment', async () => {
    const f = fakeFetch(() => okBody(req.text));
    const out = await elevenLabsNarrationProvider(dir, f.fn).synthesize(req);
    expect(f.calls[0]!.url).toBe('https://api.elevenlabs.io/v1/text-to-speech/voice-1/with-timestamps?output_format=mp3_44100_128');
    expect((f.calls[0]!.init.headers as Record<string, string>)['xi-api-key']).toBe(FAKE_KEY);
    expect(JSON.parse(f.calls[0]!.init.body as string)).toEqual({ text: req.text, model_id: req.modelId, voice_settings: req.settings });
    expect(out.audio.length).toBe(2048);
    expect(out.alignment?.characters.join('')).toBe(req.text);
    expect(out.reported['character-cost']).toBe(req.text.length);
  });
  it('treats 4xx as definite and 5xx as ambiguous, scrubbing the key from messages', async () => {
    const bad = elevenLabsNarrationProvider(dir, fakeFetch(() => new Response(`bad key ${FAKE_KEY}`, { status: 401 })).fn);
    const e1 = await bad.synthesize(req).catch((e) => e);
    expect(e1).toMatchObject({ code: 'ELEVENLABS_HTTP', definite: true });
    expect(e1.message).not.toContain(FAKE_KEY);
    const down = elevenLabsNarrationProvider(dir, fakeFetch(() => Promise.reject(new TypeError(`fetch failed ${FAKE_KEY}`))).fn);
    const e2 = await down.synthesize(req).catch((e) => e);
    expect(e2).toMatchObject({ code: 'ELEVENLABS_TRANSPORT', definite: false });
    expect(e2.message).not.toContain(FAKE_KEY);
    const five = await elevenLabsNarrationProvider(dir, fakeFetch(() => new Response('x', { status: 503 })).fn).synthesize(req).catch((e) => e);
    expect(five).toMatchObject({ definite: false });
  });
});
describe('narration step, page planning and packaging', () => {
  function setup(approved: boolean, maxChars: number, respond?: (text: string) => Response) {
    const paths = bookPaths(dir, BOOK);
    const ledger = new Ledger(paths.ledger, paths.lock, BOOK);
    const base = defaultRunConfig(BOOK);
    const config: GenerationRunConfig = { ...base, budget: { ...base.budget, maxNarrationCharacters: maxChars }, approvals: { meshy: false, elevenlabs: false, narration: approved } };
    writeRunConfig(paths, config);
    recordPlan(paths, PAGE, farmPlan, ledger);
    const report = planNarrationForPage(paths, PAGE, ledger);
    const f = fakeFetch((_u, init) => (respond ? respond(JSON.parse(init.body as string).text) : okBody(JSON.parse(init.body as string).text)));
    const ctx: StepContext = { paths, ledger, config, narration: () => elevenLabsNarrationProvider(dir, f.fn) };
    return { paths, ledger, report, f, ctx };
  }
  it('reports characters and credits without generating, and keeps other requirement keys unchanged', () => {
    const { report, ledger } = setup(false, 0);
    const chars = [...new Set(farmPlan.sentences.map((s) => s.text))].reduce((n, t) => n + t.length, 0);
    expect(report).toMatchObject({ totalCharacters: chars, charactersToGenerate: chars, creditsPerCharacter: 1, estimatedCredits: chars, modelId: NARRATION_DEFAULTS.modelId });
    expect(Object.values(ledger.read().entries).filter((e) => e.kind === 'narration').every((e) => e.status === 'pending')).toBe(true);
    for (const r of requirementsFromPlan(BOOK, farmPlan).generated) expect(ledger.read().entries[r.key]!.kind).not.toBe('narration');
  });
  it('is blocked without approval or budget, then generates once, reuses, and packages the manifest', async () => {
    const off = setup(false, 0);
    const key = off.report.sentences[0]!.key;
    expect(await runNarrationStep(off.ctx, key)).toMatchObject({ status: 'skipped', code: 'APPROVAL_REQUIRED' });
    expect(off.f.calls).toHaveLength(0);
    rmSync(dir, { recursive: true, force: true });
    dir = mkdtempSync(join(tmpdir(), 'wp-narration-'));
    const tiny = setup(true, 5);
    expect(await runNarrationStep(tiny.ctx, tiny.report.sentences[0]!.key)).toMatchObject({ status: 'skipped', code: 'BUDGET_EXCEEDED' });
    rmSync(dir, { recursive: true, force: true });
    dir = mkdtempSync(join(tmpdir(), 'wp-narration-'));
    const on = setup(true, 10_000);
    const startedAt = new Date().toISOString();
    for (const s of on.report.sentences) expect(await runNarrationStep(on.ctx, s.key)).toMatchObject({ status: 'succeeded', reused: false });
    expect(await runNarrationStep(on.ctx, on.report.sentences[0]!.key)).toMatchObject({ reused: true });
    expect(on.f.calls).toHaveLength(new Set(on.report.sentences.map((s) => s.key)).size);
    const pkgRes = buildPackage(on.paths, PAGE, on.ledger, { mode: 'direct', startedAt });
    const pkg = JSON.parse(readFileSync(join(pkgRes.dir, 'experience.json'), 'utf8')) as ExperiencePackage;
    for (const s of farmPlan.sentences) {
      const n = pkg.narration![s.sentenceId]!;
      expect(n.url).toBe(`narration/${s.sentenceId}.mp3`);
      expect(n.words.map((w) => s.text.slice(w.charStart, w.charEnd))).toEqual(n.words.map((w) => w.text));
    }
    expect(pkg.report.narrationCharacters).toBe(farmPlan.sentences.reduce((n, s) => n + s.text.length, 0));
    // The fixture has no generated 3D assets (only narration ran), so compare issues with and without narration.
    const codes = (p: unknown) => {
      const r = validateExperiencePackage(p);
      return r.ok ? [] : r.issues.map((i) => `${i.code}:${i.path}`);
    };
    const { narration: _n, ...without } = pkg;
    expect(codes(pkg)).toEqual(codes(without));
    expect(codes(pkg).some((c) => c.includes('narration'))).toBe(false);
    // A tampered manifest is rejected.
    const bad = structuredClone(pkg);
    bad.narration![farmPlan.sentences[0]!.sentenceId]!.url = '../x.mp3';
    expect(codes(bad).some((c) => c.startsWith('INVALID_FILE_REF:narration.'))).toBe(true);
  });
});
