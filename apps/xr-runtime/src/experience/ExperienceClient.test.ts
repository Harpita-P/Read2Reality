import { describe, expect, it } from 'vitest';
import { EXPERIENCE_PACKAGE_SCHEMA_VERSION, SCENE_PLAN_SCHEMA_VERSION } from '@wonderpages/shared';
import { createExperienceClient, readSelection, type FetchLike } from './ExperienceClient';

const B = 'book-a';
const P = 'page-1';
const FILES = `/api/experiences/${B}/${P}/files`;

function makePackage(): Record<string, unknown> {
  return {
    schemaVersion: EXPERIENCE_PACKAGE_SCHEMA_VERSION,
    bookId: B,
    pageId: P,
    plan: {
      schemaVersion: SCENE_PLAN_SCHEMA_VERSION,
      sentences: [
        {
          sentenceId: 's-1',
          text: 'A thing.',
          entities: [
            {
              slug: 'thing',
              heightMeters: 0.3,
              position: { x: 0, y: 0, z: -0.5 },
              footprint: { widthMeters: 0.2, depthMeters: 0.2 },
              instanceCount: 1,
            },
          ],
        },
      ],
      assetRequirements: [{ assetId: 'thing-asset', heightMeters: 0.3, entitySlugs: ['thing'], source: { kind: 'meshy' } }],
      soundRequirements: [{ soundId: 'thing-sound' }],
    },
    assets: { 'thing-asset': { url: `${FILES}/assets/thing.glb` } },
    sounds: { 'thing-sound': { url: `${FILES}/sounds/thing.mp3`, durationSeconds: 1 } },
    report: {},
  };
}

const respond = (status: number, body: unknown): FetchLike => async () => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
});

describe('ExperienceClient.load', () => {
  it('returns a valid package with resolved URLs unchanged', async () => {
    const client = createExperienceClient({ fetch: respond(200, makePackage()) });
    const r = await client.load(B, P);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.pkg.assets['thing-asset']!.url).toBe(`${FILES}/assets/thing.glb`);
  });

  it('re-checks discovery manifest URLs the same way', async () => {
    const withDisc = (url: string) => ({
      ...makePackage(),
      discoveries: { assets: { 'd-cave': { url } }, sounds: {} },
    }) as Record<string, any>;
    const entity = { id: 'd-cave', label: 'cave', assetId: 'd-cave', source: { kind: 'generate', prompt: 'a cave' }, heightMeters: 0.2, role: 'discovery' };
    const make = (url: string) => {
      const pkg = withDisc(url);
      pkg.plan.discoveryEntities = [entity];
      return pkg;
    };
    expect((await createExperienceClient({ fetch: respond(200, make(`${FILES}/assets/d-cave.glb`)) }).load(B, P)).ok).toBe(true);
    expect((await createExperienceClient({ fetch: respond(200, make('procedural:crescent')) }).load(B, P)).ok).toBe(true);
    const bad = await createExperienceClient({ fetch: respond(200, make('https://evil.example/c.glb')) }).load(B, P);
    expect(bad).toMatchObject({ ok: false, error: { code: 'INVALID_PACKAGE' } });
  });

  it('re-checks narration URLs, and accepts packages without narration', async () => {
    const entry = (url: string) => ({ 's-1': { url, durationSeconds: 1, words: [{ text: 'A', start: 0, end: 0.2, charStart: 0, charEnd: 1 }] } });
    const make = (url: string) => ({ ...makePackage(), narration: entry(url) });
    expect((await createExperienceClient({ fetch: respond(200, make(`${FILES}/narration/s-1.mp3`)) }).load(B, P)).ok).toBe(true);
    const bad = await createExperienceClient({ fetch: respond(200, make('https://evil.example/s-1.mp3')) }).load(B, P);
    expect(bad).toMatchObject({ ok: false, error: { code: 'INVALID_PACKAGE' } });
    expect((await createExperienceClient({ fetch: respond(200, makePackage()) }).load(B, P)).ok).toBe(true);
  });
  it('re-checks pronunciation URLs; packages without the field still load', async () => {
    const make = (url: string) => ({ ...makePackage(), pronunciations: { hen: { word: 'hen', url, durationSeconds: 0.7, sha256: 'x', bytes: 1 } } });
    expect((await createExperienceClient({ fetch: respond(200, make(`${FILES}/pronunciations/hen.mp3`)) }).load(B, P)).ok).toBe(true);
    const bad = await createExperienceClient({ fetch: respond(200, make('https://evil.example/hen.mp3')) }).load(B, P);
    expect(bad).toMatchObject({ ok: false, error: { code: 'INVALID_PACKAGE' } });
  });
  it('maps 404 to NOT_FOUND', async () => {
    const r = await createExperienceClient({ fetch: respond(404, {}) }).load(B, P);
    expect(r).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
  });

  it('maps an invalid package to INVALID_PACKAGE', async () => {
    const bad = makePackage();
    (bad.plan as { sentences: unknown[] }).sentences = [{ sentenceId: 'Bad Id', text: 1, entities: [] }];
    const r = await createExperienceClient({ fetch: respond(200, bad) }).load(B, P);
    expect(r).toMatchObject({ ok: false, error: { code: 'INVALID_PACKAGE' } });
  });

  it('rejects an unsupported schema version', async () => {
    const r = await createExperienceClient({
      fetch: respond(200, { ...makePackage(), schemaVersion: 'nope' }),
    }).load(B, P);
    expect(r).toMatchObject({ ok: false, error: { code: 'UNSUPPORTED_SCHEMA' } });
  });

  it('rejects manifest URLs that are not same-origin experience paths', async () => {
    const bad = makePackage();
    bad.assets = { 'thing-asset': { url: 'https://evil.example/thing.glb' } };
    const r = await createExperienceClient({ fetch: respond(200, bad) }).load(B, P);
    expect(r).toMatchObject({ ok: false, error: { code: 'INVALID_PACKAGE' } });
  });

  it('accepts procedural: asset URLs', async () => {
    const pkg = makePackage();
    pkg.assets = { 'thing-asset': { url: 'procedural:box' } };
    const r = await createExperienceClient({ fetch: respond(200, pkg) }).load(B, P);
    expect(r.ok).toBe(true);
  });

  it('maps a network failure to NETWORK', async () => {
    const failing: FetchLike = async () => {
      throw new TypeError('offline');
    };
    const r = await createExperienceClient({ fetch: failing }).load(B, P);
    expect(r).toMatchObject({ ok: false, error: { code: 'NETWORK' } });
  });
});

describe('readSelection', () => {
  it('parses book, page, sentence and flags', () => {
    expect(readSelection('?experience=1&book=book-a&page=page-1&sentence=2&reducedMotion=1&controls=1')).toEqual({
      bookId: 'book-a',
      pageId: 'page-1',
      sentence: 2,
      reducedMotion: true,
      controls: true,
      experience: true,
    });
  });

  it('defaults flags to false and omits missing values', () => {
    expect(readSelection('')).toEqual({ reducedMotion: false, controls: false, experience: false });
  });

  it('drops unsafe ids and bad sentence numbers', () => {
    const s = readSelection('?book=../etc&page=Page%201&sentence=-1');
    expect(s.bookId).toBeUndefined();
    expect(s.pageId).toBeUndefined();
    expect(s.sentence).toBeUndefined();
  });
});
