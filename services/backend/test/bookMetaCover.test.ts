// Book title (validation, sidecar merge, old-package fallback, PATCH route) and the Gemini cover step (mocked fetch only).
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, existsSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BOOK_TITLE_FALLBACK, BOOK_TITLE_MAX, COVER_ESTIMATE_USD, EXPERIENCE_PACKAGE_SCHEMA_VERSION, cleanBookTitle } from '@wonderpages/shared';
import { validateExperiencePackage } from '@wonderpages/xr-behaviors';
import { readBookTitle, readCoverInfo } from '../src/generation/bookMeta';
import { buildCostReport } from '../src/generation/costReport';
import { buildCoverPrompt, buildCoverRequest, estimateCover, parseCoverResponse, runCoverStep } from '../src/generation/cover';
import { Ledger } from '../src/generation/ledger';
import { bookPaths } from '../src/generation/paths';
import { JobManager } from '../src/jobs';
import { createApiServer, type ApiServer } from '../src/server';

const planFile = new URL('../../../packages/generation-engine/test/fixtures/live-pipeline/farm-scene-plan.json', import.meta.url);
const TOKEN = 'test-token-0123456789';
const KEY = 'test-gemini-key-do-not-log';
let root: string;
const plan = JSON.parse(readFileSync(planFile, 'utf8'));

const assetsOf = () => Object.fromEntries(plan.assetRequirements.map((r: { assetId: string }) => [r.assetId, { url: `assets/${r.assetId}.glb`, sha256: 's', bytes: 1, providerTaskIds: [] }]));
const soundsOf = () => Object.fromEntries(plan.soundRequirements.map((r: { soundId: string; durationSeconds: number }) => [r.soundId, { url: `sounds/${r.soundId}.mp3`, durationSeconds: r.durationSeconds, sha256: 's', bytes: 1 }]));
function writePlan(book: string, page: string) {
  const dir = bookPaths(root, book).page(page);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'plan.json'), JSON.stringify(plan));
}
function writePackage(book: string, page: string, extra: Record<string, unknown> = {}) {
  const dir = bookPaths(root, book).experience(page);
  mkdirSync(dir, { recursive: true });
  const pkg = { schemaVersion: EXPERIENCE_PACKAGE_SCHEMA_VERSION, bookId: book, pageId: page, plan, assets: assetsOf(), sounds: soundsOf(), report: {}, ...extra };
  writeFileSync(join(dir, 'experience.json'), JSON.stringify(pkg));
  return pkg;
}
async function png(): Promise<string> {
  const raw = Buffer.alloc(1536 * 1536 * 3);
  for (let i = 0; i < raw.length; i++) raw[i] = (i * 7919) % 251; // noisy, so quality has to drop to stay small
  return (await sharp(raw, { raw: { width: 1536, height: 1536, channels: 3 } }).png().toBuffer()).toString('base64');
}
const okResponse = (b64: string) => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'here' }, { inlineData: { mimeType: 'image/png', data: b64 } }] } }] }), { status: 200 });

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'cover-'));
  process.env.GEMINI_API_KEY = KEY;
  delete process.env.COVER_IMAGE_MODEL;
});
afterEach(() => {
  delete process.env.GEMINI_API_KEY;
  rmSync(root, { recursive: true, force: true });
});

describe('title validation', () => {
  it('trims, collapses spaces, limits length and rejects control characters', () => {
    expect(cleanBookTitle('  The   Hen  ')).toBe('The Hen');
    expect(cleanBookTitle('   ')).toBeUndefined();
    expect(cleanBookTitle(undefined)).toBeUndefined();
    expect(cleanBookTitle('a'.repeat(BOOK_TITLE_MAX))).toHaveLength(BOOK_TITLE_MAX);
    expect(() => cleanBookTitle('a'.repeat(BOOK_TITLE_MAX + 1))).toThrow();
    expect(() => cleanBookTitle('bad\u0000title')).toThrow();
    expect(() => cleanBookTitle('line\nbreak')).toThrow();
    expect(() => cleanBookTitle(5)).toThrow();
  });
  it('keeps an old package without a title valid and rejects a bad title field', () => {
    const base = { schemaVersion: EXPERIENCE_PACKAGE_SCHEMA_VERSION, bookId: 'b', pageId: 'p', plan, assets: assetsOf(), sounds: soundsOf(), report: {} };
    expect(validateExperiencePackage(base).ok).toBe(true);
    expect(validateExperiencePackage({ ...base, title: 'My Hen' }).ok).toBe(true);
    expect(validateExperiencePackage({ ...base, title: 'x'.repeat(81) }).ok).toBe(false);
    expect(validateExperiencePackage({ ...base, title: 3 }).ok).toBe(false);
  });
});

describe('listing, cover route and PATCH meta', () => {
  let api: ApiServer;
  let base: string;
  const auth = { Authorization: `Bearer ${TOKEN}` };
  beforeEach(async () => {
    const jobs = new JobManager({ root, pollMs: 0 });
    api = createApiServer({ root, port: 0, token: TOKEN, jobs, lan: () => [] });
    await new Promise<void>((r) => api.server.listen(0, '127.0.0.1', r));
    const port = (api.server.address() as AddressInfo).port;
    api.deps.port = port;
    base = `http://127.0.0.1:${port}`;
  });
  afterEach(() => api.close());
  const list = async () => (await (await fetch(`${base}/api/experiences`)).json()) as Array<{ bookId: string; title: string; coverUrl?: string }>;
  const patch = (path: string, body: unknown, headers: Record<string, string> = auth) =>
    fetch(base + path, { method: 'PATCH', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });

  it('falls back for an old package, then merges the sidecar title and the packaged title', async () => {
    writePackage('old-book', 'page-1');
    writePackage('new-book', 'page-1', { title: 'Packaged' });
    let l = await list();
    expect(l.find((e) => e.bookId === 'old-book')!.title).toBe(BOOK_TITLE_FALLBACK);
    expect(l.find((e) => e.bookId === 'new-book')!.title).toBe('Packaged');
    expect(l.every((e) => e.coverUrl === undefined)).toBe(true);
    expect((await patch('/api/experiences/old-book/page-1/meta', { title: '  Hen   Day ' })).status).toBe(200);
    expect((await patch('/api/experiences/new-book/page-1/meta', { title: 'Edited' })).status).toBe(200);
    l = await list();
    expect(l.find((e) => e.bookId === 'old-book')!.title).toBe('Hen Day');
    expect(l.find((e) => e.bookId === 'new-book')!.title).toBe('Edited');
    const served = (await (await fetch(`${base}/api/experiences/old-book/page-1`)).json()) as { title?: string };
    expect(served.title).toBe('Hen Day');
    expect((await patch('/api/experiences/old-book/page-1/meta', { title: '' })).status).toBe(200);
    expect((await list()).find((e) => e.bookId === 'old-book')!.title).toBe(BOOK_TITLE_FALLBACK);
  });
  it('requires the bearer token and validates the title and ids', async () => {
    writePackage('b1', 'page-1');
    expect((await patch('/api/experiences/b1/page-1/meta', { title: 'x' }, {})).status).toBe(401);
    expect((await patch('/api/experiences/b1/page-1/meta', { title: 'x'.repeat(81) })).status).toBe(400);
    expect((await patch('/api/experiences/b1/page-1/meta', { title: 'a\u0007b' })).status).toBe(400);
    expect((await patch('/api/experiences/b1/page-1/meta', {})).status).toBe(400);
    expect((await patch('/api/experiences/NOPE/page-1/meta', { title: 'x' })).status).toBe(400);
    expect((await patch('/api/experiences/missing/page-1/meta', { title: 'x' })).status).toBe(404);
    expect(readBookTitle(bookPaths(root, 'b1'))).toBeUndefined();
  });
  it('lists and serves the cached cover only when one exists', async () => {
    writePackage('b2', 'page-1');
    expect((await fetch(`${base}/api/experiences/b2/page-1/cover`)).status).toBe(404);
    const p = bookPaths(root, 'b2');
    mkdirSync(p.book, { recursive: true });
    writeFileSync(join(p.book, 'cover.webp'), await sharp({ create: { width: 8, height: 8, channels: 3, background: '#d4381c' } }).webp().toBuffer());
    writeFileSync(join(p.book, 'cover.json'), JSON.stringify({ status: 'ok', promptHash: 'h', model: 'm', createdAt: 'now' }));
    const e = (await list()).find((x) => x.bookId === 'b2')!;
    expect(e.coverUrl).toMatch(/^\/api\/experiences\/b2\/page-1\/cover\?v=\d+$/);
    const r = await fetch(base + e.coverUrl!);
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toBe('image/webp');
    expect((await fetch(`${base}/api/experiences/b2/page-1/cover/../x`)).status).not.toBe(200);
  });
});

describe('Gemini cover step', () => {
  it('builds the documented request and a prompt from story text only', () => {
    writePlan('bk', 'page-1');
    const prompt = buildCoverPrompt(bookPaths(root, 'bk'), 'page-1');
    expect(prompt).toContain(plan.sentences[0].text);
    expect(prompt).toMatch(/no text/i);
    const r = buildCoverRequest({ id: 'gemini-3.1-flash-lite-image', imageSize: '1K' }, prompt);
    expect(r.url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-lite-image:generateContent');
    expect(r.body).toEqual({ contents: [{ parts: [{ text: prompt }] }], generationConfig: { responseModalities: ['IMAGE'], imageConfig: { aspectRatio: '1:1', imageSize: '1K' } } });
  });
  it('parses inlineData base64 and returns undefined without an image', () => {
    expect(parseCoverResponse({ candidates: [{ content: { parts: [{ text: 'x' }, { inlineData: { data: Buffer.from('abc').toString('base64') } }] } }] })?.toString()).toBe('abc');
    expect(parseCoverResponse({ candidates: [{ content: { parts: [{ text: 'x' }] } }] })).toBeUndefined();
    expect(parseCoverResponse({})).toBeUndefined();
  });
  it('is skipped without approval, generates a small WebP when approved, then reuses the cache', async () => {
    writePlan('bk', 'page-1');
    const paths = bookPaths(root, 'bk');
    const calls: Array<{ url: string; headers: Record<string, string>; body: string }> = [];
    const b64 = await png();
    const fetchImpl = async (url: string, init: RequestInit) => {
      calls.push({ url, headers: init.headers as Record<string, string>, body: String(init.body) });
      return okResponse(b64);
    };
    expect((await runCoverStep(paths, { pageId: 'page-1', fetchImpl })).status).toBe('skipped');
    expect(calls).toHaveLength(0);
    const first = await runCoverStep(paths, { pageId: 'page-1', approved: true, fetchImpl });
    expect(first.status).toBe('generated');
    expect(calls).toHaveLength(1);
    expect(calls[0]!.headers['x-goog-api-key']).toBe(KEY);
    expect(calls[0]!.body).not.toContain(KEY);
    const file = join(paths.book, 'cover.webp');
    expect(statSync(file).size).toBeLessThan(200 * 1024);
    const meta = await sharp(file).metadata();
    expect([meta.format, meta.width, meta.height]).toEqual(['webp', 1024, 1024]);
    expect(readCoverInfo(paths)).toMatchObject({ status: 'ok', model: 'gemini-3.1-flash-lite-image', costUsd: COVER_ESTIMATE_USD });
    expect((await runCoverStep(paths, { pageId: 'page-1', approved: true, fetchImpl })).status).toBe('reused');
    expect(calls).toHaveLength(1);
  });
  it('honours run.json approval and budget', async () => {
    writePlan('bk', 'page-1');
    const paths = bookPaths(root, 'bk');
    const fetchImpl = async () => okResponse(await png());
    writeFileSync(paths.runConfig, JSON.stringify({ bookId: 'bk', budget: { maxMeshyCredits: 0, maxSounds: 0, maxAttemptsPerRequirement: 2, maxConcurrency: 2, maxCoverUsd: 0.01 }, approvals: { meshy: false, elevenlabs: false, cover: true }, meshy: { aiModel: 'm', estimatedPreviewCredits: 1, estimatedRefineCredits: 1 } }));
    expect((await runCoverStep(paths, { pageId: 'page-1', fetchImpl })).status).toBe('skipped');
    const c = JSON.parse(readFileSync(paths.runConfig, 'utf8'));
    c.budget.maxCoverUsd = COVER_ESTIMATE_USD;
    writeFileSync(paths.runConfig, JSON.stringify(c));
    expect((await runCoverStep(paths, { pageId: 'page-1', fetchImpl })).status).toBe('generated');
  });
  it('never throws on failure, scrubs the key, records it and does not cache a failure', async () => {
    writePlan('bk', 'page-1');
    const paths = bookPaths(root, 'bk');
    const r = await runCoverStep(paths, { pageId: 'page-1', approved: true, fetchImpl: async () => new Response(`boom ${KEY}`, { status: 500 }) });
    expect(r).toMatchObject({ status: 'failed', code: 'COVER_HTTP_500' });
    expect(JSON.stringify(r)).not.toContain(KEY);
    expect(existsSync(join(paths.book, 'cover.webp'))).toBe(false);
    expect(readCoverInfo(paths)?.status).toBe('failed');
    const noImage = await runCoverStep(paths, { pageId: 'page-1', approved: true, fetchImpl: async () => new Response('{"candidates":[]}', { status: 200 }) });
    expect(noImage).toMatchObject({ status: 'failed', code: 'COVER_NO_IMAGE' });
    const thrown = await runCoverStep(paths, { pageId: 'page-1', approved: true, fetchImpl: async () => { throw new Error('offline'); } });
    expect(thrown.status).toBe('failed');
    // a later approved retry succeeds
    expect((await runCoverStep(paths, { pageId: 'page-1', approved: true, fetchImpl: async () => okResponse(await png()) })).status).toBe('generated');
  });
  it('falls back to the next model on 404 without a second charge path', async () => {
    writePlan('bk', 'page-1');
    const urls: string[] = [];
    const b64 = await png();
    const r = await runCoverStep(bookPaths(root, 'bk'), { pageId: 'page-1', approved: true, fetchImpl: async (u) => { urls.push(u); return urls.length === 1 ? new Response('no', { status: 404 }) : okResponse(b64); } });
    expect(r).toMatchObject({ status: 'generated', model: 'gemini-2.5-flash-image' });
    expect(urls).toHaveLength(2);
  });
  it('puts the cover estimate in the cost report, and nothing without a key', async () => {
    writePlan('bk', 'page-1');
    const paths = bookPaths(root, 'bk');
    const ledger = new Ledger(paths.ledger, paths.lock, 'bk');
    const report = buildCostReport(paths, 'page-1', ledger);
    expect(report.cover).toEqual({ status: 'new', model: 'gemini-3.1-flash-lite-image', estUsd: COVER_ESTIMATE_USD });
    expect(estimateCover(paths, 'page-1')?.status).toBe('new');
    delete process.env.GEMINI_API_KEY;
    const prev = process.cwd();
    expect(estimateCover(paths, 'page-1')).toBeUndefined(); // no key in env; the temp root has no .env
    expect(prev).toBeTruthy();
  });
});
