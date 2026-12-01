import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GenerationBudget, LedgerEntry, RequirementInputs, ScenePlan } from '@wonderpages/shared';
import { Ledger, STALE_LOCK_MS, decide, registerRequirement, totals } from '../src/generation/ledger';
import { bookPaths } from '../src/generation/paths';
import { hashInputs, requirementsFromPlan } from '../src/generation/requirements';
import { defaultRunConfig } from '../src/generation/runConfig';
import { cachedFileOk, runSoundStep } from '../src/generation/steps';
import { validateAudio, validateGlb } from '../src/generation/validateArtifact';

const root = join(__dirname, '..', '..', '..');
const plan = JSON.parse(
  readFileSync(join(root, 'packages/generation-engine/test/fixtures/live-pipeline/farm-scene-plan.json'), 'utf8'),
) as ScenePlan;
const KITTEN = join(root, 'apps/xr-runtime/public/assets/generated/orange-kitten.glb');

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'wp-gen-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const soundInputs: RequirementInputs = { kind: 'sound', soundId: 's1', prompt: 'a cow moos', durationSeconds: 2 };
const budget: GenerationBudget = { maxMeshyCredits: 100, maxSounds: 5, maxAttemptsPerRequirement: 2, maxConcurrency: 2 };
const entry = (over: Partial<LedgerEntry>): LedgerEntry => ({
  key: 'b:sound:abc', kind: 'sound', inputs: soundInputs, status: 'pending', attempts: 0,
  providerTaskIds: {}, cost: {}, pageIds: [], updatedAt: new Date().toISOString(), ...over,
});
const newLedger = () => {
  const p = bookPaths(dir, 'book-a');
  return { p, ledger: new Ledger(p.ledger, p.lock, 'book-a') };
};

describe('requirement keys', () => {
  it('are stable and deduplicated across the plan', () => {
    const a = requirementsFromPlan('book-a', plan);
    const b = requirementsFromPlan('book-a', structuredClone(plan));
    expect(b.generated.map((r) => r.key)).toEqual(a.generated.map((r) => r.key));
    expect(new Set(a.generated.map((r) => r.key)).size).toBe(a.generated.length);
    for (const r of a.generated) expect(r.key).toMatch(new RegExp(`^book-a:(asset|sound):[0-9a-f]{24}$`));
    expect(Object.values(a.keyById).every((k) => a.generated.some((r) => r.key === k))).toBe(true);
  });

  it('share one key for identical prompts regardless of id, and differ per book', () => {
    const dup: ScenePlan = structuredClone(plan);
    const snd = dup.soundRequirements[0]!;
    dup.soundRequirements.push({ ...snd, soundId: 'another-id' });
    const base = requirementsFromPlan('book-a', plan);
    const withDup = requirementsFromPlan('book-a', dup);
    expect(withDup.generated.length).toBe(base.generated.length);
    expect(withDup.keyById['another-id']).toBe(withDup.keyById[snd.soundId]);
    expect(requirementsFromPlan('book-b', plan).generated[0]!.key).not.toBe(base.generated[0]!.key);
  });

  it('changes the hash when the prompt or size changes', () => {
    const a: RequirementInputs = { kind: 'asset', assetId: 'x', prompt: 'cat', heightMeters: 0.3 };
    expect(hashInputs(a)).toBe(hashInputs({ ...a, assetId: 'y' }));
    expect(hashInputs(a)).not.toBe(hashInputs({ ...a, heightMeters: 0.4 }));
    expect(hashInputs(a)).not.toBe(hashInputs({ ...a, prompt: 'dog' }));
  });
});

describe('decide', () => {
  const ok = () => true;
  it('reuses a succeeded entry whose file is intact, blocks when it is not', () => {
    expect(decide(entry({ status: 'succeeded' }), budget, ok)).toEqual({ action: 'reuse' });
    expect(decide(entry({ status: 'succeeded' }), budget, () => false)).toMatchObject({ action: 'blocked', code: 'CACHE_MISSING' });
  });
  it('resumes reserved and submitted entries', () => {
    expect(decide(entry({ status: 'reserved' }), budget, ok).action).toBe('resume');
    expect(decide(entry({ status: 'submitted' }), budget, ok).action).toBe('resume');
  });
  it('starts pending entries', () => {
    expect(decide(entry({}), budget, ok).action).toBe('start');
  });
  it('retries failed entries until the attempt limit', () => {
    expect(decide(entry({ status: 'failed', attempts: 1 }), budget, ok).action).toBe('start');
    expect(decide(entry({ status: 'failed', attempts: 2 }), budget, ok)).toMatchObject({ action: 'blocked', code: 'ATTEMPTS_EXHAUSTED' });
  });
  it('never retries ambiguous or submitting entries', () => {
    expect(decide(entry({ status: 'ambiguous' }), budget, ok)).toMatchObject({ action: 'blocked', code: 'AMBIGUOUS' });
    expect(decide(entry({ status: 'submitting' }), budget, ok)).toMatchObject({ action: 'blocked', code: 'AMBIGUOUS' });
  });
  it('skips a requirement that exceeds the budget without calling a provider', async () => {
    const { p, ledger } = newLedger();
    const key = 'book-a:sound:abc';
    ledger.update((l) => registerRequirement(l, key, soundInputs, 'p1'));
    const config = defaultRunConfig('book-a'); // budget 0
    config.approvals.elevenlabs = true;
    const r = await runSoundStep({ paths: p, ledger, config }, key); // no provider configured: must not be reached
    expect(r).toMatchObject({ status: 'skipped', code: 'BUDGET_EXCEEDED', done: true });
    expect(ledger.read().entries[key]).toMatchObject({ status: 'skipped', attempts: 0 });
  });
  it('skips without approval', async () => {
    const { p, ledger } = newLedger();
    const key = 'book-a:sound:abc';
    ledger.update((l) => registerRequirement(l, key, soundInputs, 'p1'));
    const config = defaultRunConfig('book-a');
    config.budget.maxSounds = 3;
    const r = await runSoundStep({ paths: p, ledger, config }, key);
    expect(r).toMatchObject({ status: 'skipped', code: 'APPROVAL_REQUIRED' });
  });
});

describe('ledger file', () => {
  it('registers once, links pages and sums totals', () => {
    const { ledger } = newLedger();
    ledger.update((l) => {
      registerRequirement(l, 'k', soundInputs, 'p1');
      const e = registerRequirement(l, 'k', soundInputs, 'p2');
      e.cost = { sounds: 1 };
      e.reservation = { sounds: 1 };
    });
    const l = ledger.read();
    expect(Object.keys(l.entries)).toEqual(['k']);
    expect(l.entries.k!.pageIds).toEqual(['p1', 'p2']);
    expect(totals(l)).toMatchObject({ soundsSpent: 1, soundsReserved: 1 });
  });

  it('writes valid JSON atomically and leaves no temp or lock files', () => {
    const { p, ledger } = newLedger();
    for (let i = 0; i < 5; i++) ledger.update((l) => void registerRequirement(l, `k${i}`, soundInputs, 'p1'));
    expect(Object.keys(JSON.parse(readFileSync(p.ledger, 'utf8')).entries)).toHaveLength(5);
    expect(readdirSync(p.book).sort()).toEqual(['ledger.json']);
  });

  it('does not change the file when the update throws, and releases the lock', () => {
    const { p, ledger } = newLedger();
    ledger.update((l) => void registerRequirement(l, 'k', soundInputs, 'p1'));
    const before = readFileSync(p.ledger, 'utf8');
    expect(() => ledger.update(() => { throw new Error('boom'); })).toThrow('boom');
    expect(readFileSync(p.ledger, 'utf8')).toBe(before);
    expect(existsSync(p.lock)).toBe(false);
  });

  it('rejects a ledger that belongs to another book', () => {
    const { p, ledger } = newLedger();
    ledger.update((l) => void registerRequirement(l, 'k', soundInputs, 'p1'));
    expect(() => new Ledger(p.ledger, p.lock, 'book-b').read()).toThrow(/does not belong/);
  });

  it('reports a stale lock instead of taking it over', () => {
    const { p, ledger } = newLedger();
    mkdirSync(p.book, { recursive: true });
    writeFileSync(p.lock, '{}');
    const old = new Date(Date.now() - STALE_LOCK_MS - 5_000);
    utimesSync(p.lock, old, old);
    expect(() => ledger.update(() => 1)).toThrow(expect.objectContaining({ code: 'LEDGER_LOCK_STALE' }));
    expect(existsSync(p.lock)).toBe(true);
  });

  it('times out with LEDGER_BUSY while a fresh lock is held', () => {
    const { p, ledger } = newLedger();
    mkdirSync(p.book, { recursive: true });
    writeFileSync(p.lock, '{}');
    const real = Date.now();
    let calls = 0;
    const spy = vi.spyOn(Date, 'now').mockImplementation(() => real + 10_000 * calls++);
    try {
      expect(() => ledger.update(() => 1)).toThrow(expect.objectContaining({ code: 'LEDGER_BUSY' }));
    } finally {
      spy.mockRestore();
    }
    expect(existsSync(p.lock)).toBe(true); // the other holder's lock is left alone
  });
});

describe('cache', () => {
  const file = (name: string, bytes: Buffer) => {
    const path = join(dir, name);
    writeFileSync(path, bytes);
    return { path, sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length };
  };
  it('reuses a file whose SHA-256 matches and rejects missing or changed files', () => {
    const f = file('a.bin', Buffer.from('hello'));
    expect(cachedFileOk(entry({ status: 'succeeded', file: f }))).toBe(true);
    writeFileSync(f.path, 'tampered');
    expect(cachedFileOk(entry({ status: 'succeeded', file: f }))).toBe(false);
    expect(cachedFileOk(entry({ status: 'succeeded', file: { ...f, path: join(dir, 'missing') } }))).toBe(false);
    expect(cachedFileOk(entry({ status: 'succeeded' }))).toBe(false);
  });
  it('a succeeded sound step reuses the cached file without any provider', async () => {
    const { p, ledger } = newLedger();
    const key = 'book-a:sound:abc';
    const f = file('s.mp3', Buffer.alloc(200, 1));
    ledger.update((l) => {
      const e = registerRequirement(l, key, soundInputs, 'p1');
      e.status = 'succeeded';
      e.file = f;
    });
    const r = await runSoundStep({ paths: p, ledger, config: defaultRunConfig('book-a') }, key);
    expect(r).toMatchObject({ status: 'succeeded', reused: true, done: true });
  });
});

describe('validateGlb', () => {
  const glb = (json: object, opts: { length?: number; magic?: number; chunk?: number } = {}) => {
    const body = Buffer.from(JSON.stringify(json));
    const pad = Buffer.alloc((4 - (body.length % 4)) % 4, 0x20);
    const jsonBytes = Buffer.concat([body, pad]);
    const b = Buffer.alloc(20 + jsonBytes.length);
    b.writeUInt32LE(opts.magic ?? 0x46546c67, 0);
    b.writeUInt32LE(2, 4);
    b.writeUInt32LE(opts.length ?? b.length, 8);
    b.writeUInt32LE(jsonBytes.length, 12);
    b.writeUInt32LE(opts.chunk ?? 0x4e4f534a, 16);
    jsonBytes.copy(b, 20);
    return b;
  };
  const good = { asset: { version: '2.0' }, meshes: [{}] };

  it('accepts the kitten GLB', () => {
    const r = validateGlb(readFileSync(KITTEN));
    expect(r.ok).toBe(true);
  });
  it('accepts a minimal valid GLB', () => {
    expect(validateGlb(glb(good)).ok).toBe(true);
  });
  it('rejects wrong magic, truncation, bad length and bad chunk', () => {
    expect(validateGlb(glb(good, { magic: 0x12345678 }))).toMatchObject({ ok: false, reason: 'missing glTF magic' });
    expect(validateGlb(readFileSync(KITTEN).subarray(0, 1000))).toMatchObject({ ok: false, reason: 'declared length does not match file size' });
    expect(validateGlb(Buffer.alloc(10))).toMatchObject({ ok: false });
    expect(validateGlb(glb(good, { length: 999 }))).toMatchObject({ ok: false, reason: 'declared length does not match file size' });
    expect(validateGlb(glb(good, { chunk: 0x004e4942 }))).toMatchObject({ ok: false });
  });
  it('rejects no meshes, required extensions, external buffers and oversize', () => {
    expect(validateGlb(glb({ asset: { version: '2.0' } }))).toMatchObject({ ok: false, reason: 'no meshes' });
    expect(validateGlb(glb({ ...good, extensionsRequired: ['KHR_draco_mesh_compression'] })).ok).toBe(false);
    expect(validateGlb(glb({ ...good, buffers: [{ uri: 'x.bin', byteLength: 1 }] })).ok).toBe(false);
    expect(validateGlb(glb(good), 30).ok).toBe(false);
  });
});

describe('validateAudio', () => {
  const pad = (head: number[], size = 400) => {
    const b = Buffer.alloc(size);
    Buffer.from(head).copy(b);
    return b;
  };
  const wav = (seconds: number) => {
    const byteRate = 8000;
    const b = Buffer.alloc(44 + byteRate * seconds);
    b.write('RIFF', 0, 'ascii');
    b.write('WAVE', 8, 'ascii');
    b.writeUInt32LE(byteRate, 28);
    return b;
  };
  it('accepts MP3 with an ID3 tag or frame sync', () => {
    expect(validateAudio(pad([0x49, 0x44, 0x33, 4, 0]), 2)).toMatchObject({ ok: true, info: { format: 'mp3' } });
    expect(validateAudio(pad([0xff, 0xfb, 0x90]), 2)).toMatchObject({ ok: true, info: { format: 'mp3' } });
  });
  it('accepts WAV within the duration tolerance and rejects a mismatch', () => {
    expect(validateAudio(wav(2), 2)).toMatchObject({ ok: true, info: { format: 'wav' } });
    expect(validateAudio(wav(10), 2).ok).toBe(false);
  });
  it('rejects unknown bytes, tiny files and oversize files', () => {
    expect(validateAudio(Buffer.alloc(400, 7), 2)).toMatchObject({ ok: false, reason: 'not an MP3 or WAV file' });
    expect(validateAudio(Buffer.from('ID3'), 2).ok).toBe(false);
    expect(validateAudio(pad([0xff, 0xfb]), 2, 100).ok).toBe(false);
  });
});
