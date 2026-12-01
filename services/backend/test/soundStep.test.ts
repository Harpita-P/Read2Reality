import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GenerationRunConfig, RequirementInputs, ScenePlan } from '@wonderpages/shared';
import { ELEVENLABS_SOUND_URL, elevenLabsProvider } from '../src/generation/elevenLabs';
import { Ledger, registerRequirement } from '../src/generation/ledger';
import { buildPackage } from '../src/generation/packaging';
import { recordPlan } from '../src/generation/page';
import { bookPaths } from '../src/generation/paths';
import { defaultRunConfig } from '../src/generation/runConfig';
import { runSoundStep, type StepContext } from '../src/generation/steps';

const repo = join(__dirname, '..', '..', '..');
const FAKE_KEY = 'test-key-DO-NOT-LEAK-123';
const KEY = `book-a:sound:${'c'.repeat(24)}`;
const inputs: RequirementInputs = { kind: 'sound', soundId: 'moo', prompt: 'a cow moos softly', durationSeconds: 2 };

/** An MP3 stand-in: ID3 header followed by padding, enough for validateAudio. */
const mp3 = () => {
  const b = new Uint8Array(512);
  b.set([0x49, 0x44, 0x33, 0x04, 0x00, 0x00]);
  return b;
};

let dir: string;
let savedKey: string | undefined;
let logs: string[];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'wp-sound-'));
  savedKey = process.env.ELEVENLABS_API_KEY;
  process.env.ELEVENLABS_API_KEY = FAKE_KEY;
  logs = [];
  const grab = (...a: unknown[]) => void logs.push(a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' '));
  for (const m of ['log', 'info', 'warn', 'error', 'debug'] as const) vi.spyOn(console, m).mockImplementation(grab);
  vi.spyOn(process.stdout, 'write').mockImplementation((c: unknown) => (logs.push(String(c)), true));
  vi.spyOn(process.stderr, 'write').mockImplementation((c: unknown) => (logs.push(String(c)), true));
});
afterEach(() => {
  vi.restoreAllMocks();
  if (savedKey === undefined) delete process.env.ELEVENLABS_API_KEY;
  else process.env.ELEVENLABS_API_KEY = savedKey;
  rmSync(dir, { recursive: true, force: true });
});

interface FakeFetch {
  fn: typeof fetch;
  calls: { url: string; init: RequestInit }[];
}
function fakeFetch(respond: () => Response | Promise<Response>): FakeFetch {
  const calls: FakeFetch['calls'] = [];
  const fn = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return respond();
  }) as unknown as typeof fetch;
  return { fn, calls };
}
const ok = () => new Response(mp3(), { status: 200, headers: { 'content-type': 'audio/mpeg', 'character-cost': '12' } });

function setup(f: FakeFetch, config: Partial<GenerationRunConfig> = {}) {
  const paths = bookPaths(dir, 'book-a');
  const ledger = new Ledger(paths.ledger, paths.lock, 'book-a');
  ledger.update((l) => void registerRequirement(l, KEY, inputs, 'page-1'));
  const base = defaultRunConfig('book-a');
  const cfg: GenerationRunConfig = { ...base, budget: { ...base.budget, maxSounds: 3 }, approvals: { meshy: false, elevenlabs: true }, ...config };
  const ctx: StepContext = { paths, ledger, config: cfg, sound: () => elevenLabsProvider(dir, f.fn) };
  return { ctx, ledger, paths };
}

/** Every text the step could have persisted or shown. */
function everything(dirPath: string, extra: string[]): string {
  const walk = (d: string): string[] =>
    readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]));
  const files = walk(dirPath)
    .filter((p) => !p.endsWith('.mp3'))
    .map((p) => readFileSync(p, 'utf8'));
  return [...files, ...extra, ...logs].join('\n');
}

describe('runSoundStep with a fake ElevenLabs fetch', () => {
  it('generates, validates and caches the audio, and writes the result file', async () => {
    const f = fakeFetch(ok);
    const { ctx, ledger } = setup(f);
    const r = await runSoundStep(ctx, KEY);
    expect(r).toMatchObject({ status: 'succeeded', done: true, reused: false });
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0]!.url).toBe(`${ELEVENLABS_SOUND_URL}?output_format=mp3_44100_128`);
    expect((f.calls[0]!.init.headers as Record<string, string>)['xi-api-key']).toBe(FAKE_KEY);
    expect(JSON.parse(f.calls[0]!.init.body as string)).toEqual({ text: inputs.prompt, duration_seconds: 2 });
    const e = ledger.read().entries[KEY]!;
    expect(e).toMatchObject({ status: 'succeeded', attempts: 1, cost: { sounds: 1, providerReported: { 'character-cost': 12 } } });
    expect(e.reservation).toBeUndefined();
    expect(readFileSync(e.file!.path).length).toBe(512);
    expect(JSON.parse(readFileSync(r.resultPath, 'utf8'))).toMatchObject({ status: 'succeeded', ledgerStatus: 'succeeded', file: e.file!.path });
    expect(everything(dir, [JSON.stringify(r)])).not.toContain(FAKE_KEY);
  });

  it('reuses a succeeded sound without calling fetch again', async () => {
    const f = fakeFetch(ok);
    const { ctx } = setup(f);
    await runSoundStep(ctx, KEY);
    const again = await runSoundStep(ctx, KEY);
    expect(again).toMatchObject({ status: 'succeeded', reused: true, done: true });
    expect(f.calls).toHaveLength(1);
  });

  it('records an HTTP 4xx as a definite failure, releases the reservation, and scrubs an echoed key', async () => {
    const f = fakeFetch(() => new Response(`invalid key ${FAKE_KEY}`, { status: 401 }));
    const { ctx, ledger } = setup(f);
    const r = await runSoundStep(ctx, KEY);
    expect(r).toMatchObject({ status: 'failed', code: 'ELEVENLABS_HTTP' });
    expect(r.message).toContain('HTTP 401');
    const e = ledger.read().entries[KEY]!;
    expect(e.status).toBe('failed');
    expect(e.reservation).toBeUndefined();
    expect(e.file).toBeUndefined();
    expect(everything(dir, [JSON.stringify(r)])).not.toContain(FAKE_KEY);
  });

  it('rejects an HTTP 200 body that is not audio and keeps it out of the cache', async () => {
    const f = fakeFetch(() => new Response(new Uint8Array(300).fill(65), { status: 200 }));
    const { ctx, ledger, paths } = setup(f);
    expect(await runSoundStep(ctx, KEY)).toMatchObject({ status: 'failed', code: 'INVALID_AUDIO' });
    expect(ledger.read().entries[KEY]!.file).toBeUndefined();
    expect(() => readdirSync(paths.soundCache)).toThrow();
  });

  it.each([
    ['network error', () => Promise.reject(new TypeError(`fetch failed for key ${FAKE_KEY}`))],
    ['timeout', () => Promise.reject(Object.assign(new Error(`The operation timed out (${FAKE_KEY})`), { name: 'TimeoutError' }))],
    ['HTTP 503', () => new Response('unavailable', { status: 503 })],
  ] as const)('treats a %s as ambiguous, keeps the reservation and never retries', async (_n, respond) => {
    const f = fakeFetch(respond);
    const { ctx, ledger } = setup(f);
    const first = await runSoundStep(ctx, KEY);
    expect(first).toMatchObject({ status: 'ambiguous', done: true });
    expect(ledger.read().entries[KEY]!.reservation).toBeDefined();
    const second = await runSoundStep(ctx, KEY);
    expect(second.status).toBe('ambiguous');
    expect(f.calls).toHaveLength(1);
    expect(everything(dir, [JSON.stringify(first), JSON.stringify(second)])).not.toContain(FAKE_KEY);
  });

  it('fails with a clear error and never calls fetch when the key is missing', async () => {
    delete process.env.ELEVENLABS_API_KEY;
    const f = fakeFetch(ok);
    const { ctx, ledger } = setup(f);
    const r = await runSoundStep(ctx, KEY);
    expect(f.calls).toHaveLength(0);
    expect(r).toMatchObject({ status: 'failed', code: 'MISSING_CREDENTIAL' });
    expect(r.message).toContain('ELEVENLABS_API_KEY');
    expect(ledger.read().entries[KEY]!.reservation).toBeUndefined();
  });

  it('reads the key from the workspace .env of the given root and never reads another one', async () => {
    delete process.env.ELEVENLABS_API_KEY;
    writeFileSync(join(dir, '.env'), `ELEVENLABS_API_KEY="${FAKE_KEY}" # note\n`);
    const f = fakeFetch(ok);
    const { ctx } = setup(f);
    expect((await runSoundStep(ctx, KEY)).status).toBe('succeeded');
    expect((f.calls[0]!.init.headers as Record<string, string>)['xi-api-key']).toBe(FAKE_KEY);
  });

  it('does not call the provider without approval or Budget', async () => {
    const f = fakeFetch(ok);
    const base = defaultRunConfig('book-a');
    expect((await runSoundStep(setup(f, { approvals: { meshy: false, elevenlabs: false } }).ctx, KEY)).code).toBe('APPROVAL_REQUIRED');
    rmSync(join(dir, '.generation'), { recursive: true, force: true });
    expect((await runSoundStep(setup(f, { budget: { ...base.budget, maxSounds: 0 } }).ctx, KEY)).code).toBe('BUDGET_EXCEEDED');
    expect(f.calls).toHaveLength(0);
  });
});

describe('one sound per page', () => {
  const planWith = (count: number): ScenePlan => {
    const plan = structuredClone(
      JSON.parse(readFileSync(join(repo, 'packages/generation-engine/test/fixtures/live-pipeline/farm-scene-plan.json'), 'utf8')) as ScenePlan,
    );
    const first = plan.soundRequirements[0]!;
    plan.soundRequirements = Array.from({ length: count }, (_, i) => ({ ...first, soundId: `${first.soundId}-${i}`, prompt: `${first.prompt} variant ${i}` }));
    return plan;
  };
  const warningsFor = (count: number) => {
    const paths = bookPaths(dir, 'book-a');
    const ledger = new Ledger(paths.ledger, paths.lock, 'book-a');
    recordPlan(paths, 'page-1', planWith(count), ledger);
    return buildPackage(paths, 'page-1', ledger, { mode: 'direct', startedAt: new Date().toISOString() }).pkg.report.warnings;
  };

  it('warns when the plan has more than one sound', () => {
    expect(warningsFor(2).some((w) => w.includes('2 sounds') && w.includes('one per page'))).toBe(true);
  });

  it('does not warn for one sound', () => {
    expect(warningsFor(1).some((w) => w.includes('one per page'))).toBe(false);
  });
});
