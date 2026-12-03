import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { JobManager, type JobRunner, type StartSpec } from '../src/jobs';
import { createApiServer, type ApiServer } from '../src/server';
import { createPreviewSigner, PREVIEW_TTL_MS } from '../src/server/previews';

const TOKEN = 'test-token-0123456789';

class FakeRunner implements JobRunner {
  started: StartSpec[] = [];
  killed: number[] = [];
  alive = new Set<number>();
  private next = 1000;
  start(spec: StartSpec) {
    this.started.push(spec);
    const pid = this.next++;
    this.alive.add(pid);
    return { pid };
  }
  isAlive(pid: number) {
    return this.alive.has(pid);
  }
  kill(pid: number) {
    this.killed.push(pid);
    this.alive.delete(pid);
  }
  async exec() {
    return { code: 0, stdout: '{}' };
  }
  exit(pid: number, spec: StartSpec, code: number) {
    this.alive.delete(pid);
    writeFileSync(spec.exitPath, String(code));
  }
}

let root: string;
let api: ApiServer;
let runner: FakeRunner;
let base: string;
let port: number;

async function boot(allowDirect = false) {
  runner = new FakeRunner();
  const jobs = new JobManager({ root, runner, pollMs: 0, allowDirect });
  api = createApiServer({ root, port: 0, token: TOKEN, jobs, lan: () => ['192.168.1.20'] });
  await new Promise<void>((r) => api.server.listen(0, '127.0.0.1', r));
  port = (api.server.address() as AddressInfo).port;
  api.deps.port = port;
  base = `http://127.0.0.1:${port}`;
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'api-'));
  await boot();
});
afterEach(async () => {
  await api.close();
  rmSync(root, { recursive: true, force: true });
});

const auth = { Authorization: `Bearer ${TOKEN}` };
const post = (path: string, body: unknown = {}, headers: Record<string, string> = auth) =>
  fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });

describe('auth and origin', () => {
  it('requires the bearer token on writes and job routes', async () => {
    expect((await post('/api/jobs', {}, {})).status).toBe(401);
    expect((await post('/api/jobs', {}, { Authorization: 'Bearer wrong' })).status).toBe(401);
    expect((await fetch(`${base}/api/jobs`)).status).toBe(401);
    expect((await fetch(`${base}/api/jobs`, { headers: auth })).status).toBe(200);
    expect((await fetch(`${base}/api/previews/sign?path=x`)).status).toBe(401);
  });
  it('GET /api/session validates the token and never reveals it', async () => {
    expect((await fetch(`${base}/api/session`)).status).toBe(401);
    expect((await fetch(`${base}/api/session`, { headers: { Authorization: 'Bearer wrong' } })).status).toBe(401);
    expect((await fetch(`${base}/api/session?token=${TOKEN}`)).status).toBe(401);
    const r = await fetch(`${base}/api/session`, { headers: auth });
    expect(r.status).toBe(200);
    const text = await r.text();
    const body = JSON.parse(text) as { valid: boolean; serverSession: string; startedAt: string };
    expect(body.valid).toBe(true);
    expect(body.serverSession).toMatch(/^[\w-]{8,}$/);
    expect(Number.isNaN(Date.parse(body.startedAt))).toBe(false);
    expect(text).not.toContain(TOKEN);
  });
  it('keeps health, quest info and experience reads open', async () => {
    const health = (await (await fetch(`${base}/api/health`)).json()) as { providers: Record<string, unknown> };
    expect(Object.values(health.providers).every((v) => typeof v === 'boolean')).toBe(true);
    expect((await fetch(`${base}/api/quest/info`)).status).toBe(200);
    expect(await (await fetch(`${base}/api/experiences/`)).json()).toEqual([]);
  });
  it('accepts ?token= only on the SSE events route', async () => {
    // The events route is mounted by Task 3; auth runs first, so a bad token is 401 and a good one reaches 404.
    expect((await fetch(`${base}/api/jobs/job-x/events?token=bad`)).status).toBe(401);
    expect((await fetch(`${base}/api/jobs/job-x/events?token=${TOKEN}`)).status).toBe(404);
    expect((await fetch(`${base}/api/jobs?token=${TOKEN}`)).status).toBe(401);
  });
  it('rejects foreign Origin and Host on mutating routes', async () => {
    expect((await post('/api/jobs', { autoStart: false }, { ...auth, Origin: 'https://evil.example' })).status).toBe(403);
    expect((await post('/api/jobs', { autoStart: false }, { ...auth, Origin: 'http://192.168.1.20:5174' })).status).toBe(201);
    expect((await post('/api/jobs', { autoStart: false }, { ...auth, Origin: 'http://192.168.1.20:9999' })).status).toBe(403);
    // fetch cannot override Host, so use a raw request (DNS-rebinding style).
    const status = await new Promise<number>((resolve) => {
      const req = httpRequest({ host: '127.0.0.1', port, path: '/api/jobs', method: 'POST', headers: { ...auth, Host: 'evil.example', 'Content-Length': 2 } }, (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      });
      req.end('{}');
    });
    expect(status).toBe(403);
  });
  it('enforces the JSON body limit', async () => {
    const r = await post('/api/jobs', { pad: 'x'.repeat(1024 * 1024 + 10) });
    expect(r.status).toBe(413);
  });
});

describe('jobs', () => {
  const create = async (body: Record<string, unknown> = {}) => (await (await post('/api/jobs', { bookId: 'book-a', ...body })).json()) as Record<string, any>;

  it('creates a job and runs the placeholder status command', async () => {
    const job = await create();
    expect(job.status).toBe('planning');
    expect(job.pid).toBeUndefined();
    expect(runner.started[0]!.argv.slice(2, 4)).toEqual(['status', '--book']);
  });

  it('single-use Approval_Nonce', async () => {
    const job = await create();
    runner.exit(1000, runner.started[0]!, 0);
    api.deps.jobs.poll();
    const pending = (await (await fetch(`${base}/api/jobs/${job.id}`, { headers: auth })).json()) as Record<string, any>;
    expect(pending.status).toBe('awaiting-approval');
    const nonce = pending.approvalNonce as string;
    expect(nonce.length).toBeGreaterThanOrEqual(24);
    expect((await post(`/api/jobs/${job.id}/approve`, { nonce: 'nope' })).status).toBe(403);
    expect((await post(`/api/jobs/${job.id}/approve`, {})).status).toBe(403);
    expect((await post(`/api/jobs/${job.id}/approve`, { nonce })).status).toBe(200);
    expect((await post(`/api/jobs/${job.id}/approve`, { nonce })).status).toBe(403);
    const after = (await (await fetch(`${base}/api/jobs/${job.id}`, { headers: auth })).json()) as Record<string, any>;
    expect(after.approvalNonce).toBeUndefined();
    expect(after.approval.stagedAt).toBeTruthy();
  });

  it('cancel stops the child and leaves cache and ledger alone', async () => {
    const cache = join(root, '.generation', 'book-a', 'cache', 'assets');
    mkdirSync(cache, { recursive: true });
    writeFileSync(join(cache, 'h.glb'), 'paid');
    writeFileSync(join(root, '.generation', 'book-a', 'ledger.json'), '{"entries":{}}');
    const job = await create();
    const r = await post(`/api/jobs/${job.id}/cancel`);
    expect(((await r.json()) as any).status).toBe('cancelled');
    expect(runner.killed).toEqual([1000]);
    expect(await readText(join(cache, 'h.glb'))).toBe('paid');
    expect(await readText(join(root, '.generation', 'book-a', 'ledger.json'))).toBe('{"entries":{}}');
    expect((await post(`/api/jobs/${job.id}/cancel`)).status).toBe(409);
  });

  it('direct is refused unless the dev flag is on: create and fallback both answer DIRECT_DISABLED', async () => {
    expect((await post('/api/jobs', { mode: 'direct' })).status).toBe(400);
    const job = await create();
    expect((await post(`/api/jobs/${job.id}/fallback-direct`)).status).toBe(403);
  });

  it('direct fallback (dev flag only) keeps the ledger and flips the mode', async () => {
    await api.close();
    await boot(true);
    const ledger = join(root, '.generation', 'book-a', 'ledger.json');
    mkdirSync(join(root, '.generation', 'book-a'), { recursive: true });
    writeFileSync(ledger, '{"entries":{"k":"succeeded"}}');
    const before = createHash('sha256').update(await readText(ledger)).digest('hex');
    const job = await create();
    runner.exit(1000, runner.started[0]!, 0);
    api.deps.jobs.poll();
    const nonce = ((await (await fetch(`${base}/api/jobs/${job.id}`, { headers: auth })).json()) as any).approvalNonce;
    await post(`/api/jobs/${job.id}/approve`, { nonce });
    // Task 3 starts the generate phase after approval; simulate it through the manager.
    api.deps.jobs.transition(job.id, 'generating', { phase: 'generate', pid: 2000 });
    runner.alive.add(2000);
    const r = await post(`/api/jobs/${job.id}/fallback-direct`);
    const out = (await r.json()) as any;
    expect(out.mode).toBe('direct');
    expect(out.status).toBe('generating');
    expect(runner.killed).toContain(2000);
    expect(createHash('sha256').update(await readText(ledger)).digest('hex')).toBe(before);
  });

  it('marks a dead child interrupted on reattach and retries it', async () => {
    const job = await create();
    runner.alive.clear(); // simulate the API restarting after the child died without an exit code
    const jobs2 = new JobManager({ root, runner, pollMs: 0 });
    expect(jobs2.reattach().settled).toEqual([job.id]);
    const loaded = jobs2.load(job.id);
    expect(loaded.status).toBe('failed');
    expect(loaded.interrupted).toBe(true);
    expect(jobs2.retry(job.id).status).toBe('planning');
  });
});

async function readText(p: string): Promise<string> {
  return (await import('node:fs/promises')).readFile(p, 'utf8');
}

describe('signed previews', () => {
  it('signs, serves with range, expires, and contains paths', async () => {
    const dir = join(root, 'experiences', 'book-a', 'page-1', 'assets');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'cat.glb'), '0123456789');
    writeFileSync(join(root, 'secret.glb'), 'outside');
    symlinkSync(join(root, 'secret.glb'), join(dir, 'link.glb'));

    const sign = async (p: string) => fetch(`${base}/api/previews/sign?path=${encodeURIComponent(p)}`, { headers: auth });
    const ok = (await (await sign('experiences/book-a/page-1/assets/cat.glb')).json()) as { url: string };
    const full = await fetch(base + ok.url);
    expect(full.status).toBe(200);
    expect(full.headers.get('content-type')).toBe('model/gltf-binary');
    expect(full.headers.get('cache-control')).toBe('no-store');
    const part = await fetch(base + ok.url, { headers: { Range: 'bytes=2-4' } });
    expect(part.status).toBe(206);
    expect(await part.text()).toBe('234');

    for (const bad of ['experiences/book-a/page-1/assets/../../../secret.glb', 'experiences/book-a/page-1/assets/link.glb', 'experiences/book-a/page-1/assets/cat.txt', '../secret.glb', 'experiences/BOOK/page-1/assets/cat.glb']) {
      expect([400, 404]).toContain((await sign(bad)).status);
    }
    expect((await fetch(`${base}/api/previews/${ok.url.split('/').pop()}x`)).status).toBe(403);
  });

  it('expires after five minutes', async () => {
    let t = 1_000_000;
    const dir = join(root, 'experiences', 'book-a', 'page-1', 'sounds');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'a.mp3'), 'x');
    const signer = createPreviewSigner({ root, now: () => t });
    const { token } = await signer.sign('experiences/book-a/page-1/sounds/a.mp3');
    await expect(signer.open(token)).resolves.toMatchObject({ ext: '.mp3' });
    t += PREVIEW_TTL_MS + 1;
    await expect(signer.open(token)).rejects.toMatchObject({ code: 'PREVIEW_EXPIRED' });
  });
});
