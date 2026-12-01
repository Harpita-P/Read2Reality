// Unit tests for the Experience_Server handler. Packages are built in temp folders from the farm
// scene plan fixture (never the gitignored experiences/ folder) and served through a real HTTP server.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer, request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EXPERIENCE_PACKAGE_SCHEMA_VERSION } from '@wonderpages/shared';
import { validateExperiencePackage } from '@wonderpages/xr-behaviors';
import { createExperienceHandler } from '../src/serving/experienceServer';

const planUrl = new URL(
  '../../../packages/generation-engine/test/fixtures/live-pipeline/farm-scene-plan.json',
  import.meta.url,
);
const BASE = '/api/experiences';
const GLB = Buffer.from('0123456789abcdefghij'); // 20 bytes

let root: string;
let outside: string;
let server: Server;
let port: number;
let assetIds: string[];
let soundIds: string[];

function writePackage(bookId: string, pageId: string): void {
  const plan = JSON.parse(readFileSync(planUrl, 'utf8'));
  const dir = join(root, 'experiences', bookId, pageId);
  mkdirSync(join(dir, 'assets'), { recursive: true });
  mkdirSync(join(dir, 'sounds'), { recursive: true });
  const assets: Record<string, unknown> = {};
  for (const r of plan.assetRequirements) {
    assets[r.assetId] = { url: `assets/${r.assetId}.glb`, sha256: `sha-${r.assetId}`, bytes: GLB.length, providerTaskIds: [] };
    writeFileSync(join(dir, 'assets', `${r.assetId}.glb`), GLB);
  }
  const sounds: Record<string, unknown> = {};
  for (const r of plan.soundRequirements) {
    sounds[r.soundId] = { url: `sounds/${r.soundId}.mp3`, durationSeconds: r.durationSeconds, sha256: `sha-${r.soundId}`, bytes: 4 };
    writeFileSync(join(dir, 'sounds', `${r.soundId}.mp3`), 'mp3!');
  }
  const pkg = { schemaVersion: EXPERIENCE_PACKAGE_SCHEMA_VERSION, bookId, pageId, plan, assets, sounds, report: {} };
  expect(validateExperiencePackage(pkg).ok).toBe(true);
  writeFileSync(join(dir, 'experience.json'), JSON.stringify(pkg));
  assetIds = plan.assetRequirements.map((r: { assetId: string }) => r.assetId);
  soundIds = plan.soundRequirements.map((r: { soundId: string }) => r.soundId);
}

interface Res {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

/** Raw request so that encoded path segments (%2e, %2f) reach the handler untouched. */
function get(path: string, headers: Record<string, string> = {}, method = 'GET'): Promise<Res> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, method, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () =>
        resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }),
      );
    });
    req.on('error', reject);
    req.end();
  });
}

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'wp-exp-root-'));
  outside = mkdtempSync(join(tmpdir(), 'wp-exp-outside-'));
  writePackage('farm-book', 'page-1');
  writePackage('farm-book', 'page-2');
  // page-2: the first asset file is a symlink pointing outside the package folder.
  const secret = join(outside, 'secret.glb');
  writeFileSync(secret, 'SECRET');
  const linked = join(root, 'experiences', 'farm-book', 'page-2', 'assets', `${assetIds[0]}.glb`);
  rmSync(linked);
  symlinkSync(secret, linked);

  const handler = createExperienceHandler({ root });
  server = createServer((req, res) => {
    void handler(req, res, () => {
      res.writeHead(418);
      res.end('next');
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  port = (server.address() as AddressInfo).port;
});

afterAll(async () => {
  await new Promise((r) => server.close(r));
  rmSync(root, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
});

describe('createExperienceHandler', () => {
  it('lists valid packages', async () => {
    const res = await get(`${BASE}/`);
    expect(res.status).toBe(200);
    expect(JSON.parse(res.body)).toEqual([
      { bookId: 'farm-book', pageId: 'page-1' },
      { bookId: 'farm-book', pageId: 'page-2' },
    ]);
  });

  it('returns a package with resolved file URLs', async () => {
    const res = await get(`${BASE}/farm-book/page-1`);
    expect(res.status).toBe(200);
    const pkg = JSON.parse(res.body);
    expect(pkg.assets[assetIds[0]!].url).toBe(`${BASE}/farm-book/page-1/files/assets/${assetIds[0]}.glb`);
    expect(pkg.sounds[soundIds[0]!].url).toBe(`${BASE}/farm-book/page-1/files/sounds/${soundIds[0]}.mp3`);
  });

  it('serves a file with ETag and a 206 for a Range request', async () => {
    const url = `${BASE}/farm-book/page-1/files/assets/${assetIds[0]}.glb`;
    const full = await get(url);
    expect(full.status).toBe(200);
    expect(full.headers['content-type']).toBe('model/gltf-binary');
    expect(full.headers.etag).toBe(`"sha-${assetIds[0]}"`);
    expect(full.body).toBe(GLB.toString());

    const part = await get(url, { Range: 'bytes=2-5' });
    expect(part.status).toBe(206);
    expect(part.headers['content-range']).toBe('bytes 2-5/20');
    expect(part.body).toBe('2345');
  });

  it('returns 400 for unsafe ids and file names', async () => {
    const files = `${BASE}/farm-book/page-1/files/assets`;
    for (const path of [
      `${BASE}/Bad_Id/page-1`,
      `${BASE}/farm-book/%2e%2e`,
      `${files}/..%2f..%2fexperience.json`,
      `${files}/%2e%2e`,
      `${files}/a%5cb.glb`,
      `${files}/a%00.glb`,
      `${files}/%E0%A4%A`,
    ]) {
      const res = await get(path);
      expect(res.status, path).toBe(400);
    }
  });

  it('returns 404 for a missing package, unlisted file and a symlink escape', async () => {
    expect((await get(`${BASE}/farm-book/page-9`)).status).toBe(404);
    expect((await get(`${BASE}/farm-book/page-1/files/assets/unlisted.glb`)).status).toBe(404);
    const escape = await get(`${BASE}/farm-book/page-2/files/assets/${assetIds[0]}.glb`);
    expect(escape.status).toBe(404);
    expect(escape.body).not.toContain('SECRET');
  });

  it('returns 405 for POST', async () => {
    const res = await get(`${BASE}/`, {}, 'POST');
    expect(res.status).toBe(405);
    expect(res.headers.allow).toBe('GET, HEAD');
  });

  it('calls next() for other URLs', async () => {
    const res = await get('/something-else');
    expect(res.status).toBe(418);
  });

  it('never includes filesystem paths in error bodies', async () => {
    const responses = await Promise.all([
      get(`${BASE}/farm-book/page-9`),
      get(`${BASE}/farm-book/page-2/files/assets/${assetIds[0]}.glb`),
      get(`${BASE}/farm-book/page-1/files/assets/..%2fx`),
      get(`${BASE}/`, {}, 'POST'),
      get(`${BASE}/farm-book/page-1/files/assets/${assetIds[0]}.glb`, { Range: 'bytes=500-600' }),
    ]);
    for (const res of responses) {
      expect(res.status).toBeGreaterThanOrEqual(400);
      expect(res.body).not.toContain(root);
      expect(res.body).not.toContain(tmpdir());
      expect(res.body).not.toContain('experiences');
      expect(JSON.parse(res.body).error.code).toEqual(expect.any(String));
    }
  });
});
