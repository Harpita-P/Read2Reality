import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { EXPERIENCE_PACKAGE_SCHEMA_VERSION } from '@wonderpages/shared';
import { isSafeFileRef, isSafeId, validateExperiencePackage } from '../src/experience';

const planUrl = new URL(
  '../../generation-engine/test/fixtures/live-pipeline/farm-scene-plan.json',
  import.meta.url,
);
const loadPlan = () => JSON.parse(readFileSync(planUrl, 'utf8'));

/** Builds a package from the fixture plan, with a manifest entry for every non-procedural requirement. */
function farmPackage(): Record<string, any> {
  const plan = loadPlan();
  const assets: Record<string, unknown> = {};
  for (const r of plan.assetRequirements) {
    assets[r.assetId] = { url: `assets/${r.assetId}.glb`, sha256: 'x', bytes: 1, providerTaskIds: [] };
  }
  const sounds: Record<string, unknown> = {};
  for (const r of plan.soundRequirements) {
    sounds[r.soundId] = { url: `sounds/${r.soundId}.mp3`, durationSeconds: r.durationSeconds, sha256: 'x', bytes: 1 };
  }
  return {
    schemaVersion: EXPERIENCE_PACKAGE_SCHEMA_VERSION,
    bookId: 'farm-fixture',
    pageId: 'page-1',
    plan,
    assets,
    sounds,
    report: {},
  };
}

describe('validateExperiencePackage', () => {
  it('accepts a package built from the farm scene plan fixture', () => {
    const result = validateExperiencePackage(farmPackage());
    expect(result.ok, JSON.stringify(result.ok ? [] : result.issues)).toBe(true);
  });

  it('rejects traversal strings in ids and file references', () => {
    for (const bad of ['..', '../x', 'a/../b', '..\\x']) {
      expect(isSafeId(bad)).toBe(false);
      expect(isSafeFileRef(`assets/${bad}`, 'assets')).toBe(false);
    }
    expect(isSafeFileRef('assets/..', 'assets')).toBe(false);
    expect(isSafeFileRef('assets/a..b.glb', 'assets')).toBe(false);
  });

  it('rejects percent-encoded separators', () => {
    for (const bad of ['a%2fb', 'a%2Fb', 'a%5cb', '%2e%2e']) {
      expect(isSafeId(bad)).toBe(false);
      expect(isSafeFileRef(`sounds/${bad}`, 'sounds')).toBe(false);
    }
  });

  it('rejects NUL characters', () => {
    expect(isSafeId('a\u0000b')).toBe(false);
    expect(isSafeFileRef('assets/a\u0000.glb', 'assets')).toBe(false);
    expect(isSafeFileRef('assets/hen.glb\u0000.png', 'assets')).toBe(false);
  });

  it('rejects drive letters and absolute paths', () => {
    for (const bad of ['C:\\x', 'c:x', '/etc/passwd', '\\x']) {
      expect(isSafeId(bad)).toBe(false);
    }
    expect(isSafeFileRef('C:\\assets\\hen.glb', 'assets')).toBe(false);
    expect(isSafeFileRef('/assets/hen.glb', 'assets')).toBe(false);
    expect(isSafeFileRef('assets/C:hen.glb', 'assets')).toBe(false);
    expect(isSafeFileRef('sounds/hen.mp3', 'assets')).toBe(false);
  });

  it('rejects the fixture package when an id or manifest url is unsafe', () => {
    const badBook = farmPackage();
    badBook.bookId = '../etc';
    const badAsset = farmPackage();
    badAsset.assets.hen.url = 'assets/../../secret.glb';
    const badSound = farmPackage();
    badSound.sounds['rooster-crow'].url = 'sounds/a%2fb.mp3';
    for (const pkg of [badBook, badAsset, badSound]) {
      expect(validateExperiencePackage(pkg).ok).toBe(false);
    }
  });
});

describe('validateExperiencePackage: optional discoveries', () => {
  const fact = (factIndex: number, assetId: string) => ({
    factIndex,
    text: 'Bats sleep upside down',
    qualifier: false,
    visualConcept: { name: 'x', description: 'y' },
    source: 'supplemental',
    visual: { assetId, storyAsset: false, heightMeters: 0.2 },
  });
  function withDiscoveries(): Record<string, any> {
    const pkg = farmPackage();
    const storyId = pkg.plan.assetRequirements[0].assetId as string;
    pkg.plan.discoveryEntities = [
      { id: 'd-moon', label: 'moon', assetId: 'd-moon', source: { kind: 'procedural', shape: 'crescent', color: '#fff' }, heightMeters: 0.2, role: 'discovery' },
      { id: 'd-cave', label: 'cave', assetId: 'd-cave', source: { kind: 'generate', prompt: 'a cave' }, heightMeters: 0.2, role: 'discovery' },
    ];
    pkg.plan.discoveries = [{ id: 'discovery-bat', word: 'bat', entityRef: 'bat', layoutHint: 'radial', facts: [fact(0, 'd-moon'), fact(1, 'd-cave'), fact(2, storyId)] }];
    pkg.discoveries = {
      assets: { 'd-moon': { url: 'procedural:crescent?color=%23fff', sha256: '', bytes: 0, providerTaskIds: [] }, 'd-cave': { url: 'assets/d-cave.glb', sha256: 'x', bytes: 1, providerTaskIds: [] } },
      sounds: {},
    };
    return pkg;
  }
  const codes = (pkg: unknown) => {
    const r = validateExperiencePackage(pkg);
    return r.ok ? [] : r.issues.map((i) => i.code);
  };

  it('accepts packages with and without discoveries, and with a missing discovery asset', () => {
    expect(codes(farmPackage())).toEqual([]);
    expect(codes(withDiscoveries())).toEqual([]);
    const missing = withDiscoveries();
    delete missing.discoveries.assets['d-cave']; // incomplete asset: the runtime shows the fact without a model
    expect(codes(missing)).toEqual([]);
  });

  it('rejects unsafe discovery refs, bad entity ids and unknown visual references', () => {
    for (const url of ['assets/../x.glb', '/etc/passwd', 'assets/a/b.glb', 'sounds/x.mp3']) {
      const pkg = withDiscoveries();
      pkg.discoveries.assets['d-cave'].url = url;
      expect(codes(pkg), url).toContain('INVALID_FILE_REF');
    }
    const badId = withDiscoveries();
    badId.plan.discoveryEntities[1].id = badId.plan.discoveryEntities[1].assetId = 'cave';
    expect(codes(badId)).toContain('INVALID_DISCOVERY');
    const unknown = withDiscoveries();
    unknown.plan.discoveries[0].facts[0].visual.assetId = 'd-ghost';
    expect(codes(unknown)).toContain('INVALID_DISCOVERY');
    const stray = withDiscoveries();
    stray.discoveries.assets['d-other'] = { url: 'assets/d-other.glb', sha256: 'x', bytes: 1, providerTaskIds: [] };
    expect(codes(stray)).toContain('INVALID_DISCOVERY');
  });
});
describe('validateExperiencePackage characters', () => {
  const audio = (name: string, text = 'Hello there') => ({
    text,
    audioPath: `characters/${name}.mp3`,
    durationSeconds: 1,
    words: [{ text: 'Hello', start: 0, end: 0.4, charStart: 0, charEnd: 5 }],
  });
  const entry = () => ({
    persona: { entityRef: 'bat', storyContext: 'x', personality: 'y', style: 'z', greeting: 'Hello there', voice: { voiceId: 'v', modelId: 'm', settings: {} } },
    greeting: audio('bat-greeting'),
    fallback: audio('bat-fallback'),
    enabled: false,
  });
  const codes = (p: unknown) => {
    const r = validateExperiencePackage(p);
    return r.ok ? [] : r.issues.map((i) => `${i.code}:${i.path}`);
  };
  it('accepts packages with and without characters', () => {
    expect(codes(farmPackage())).toEqual([]);
    expect(codes({ ...farmPackage(), characters: [entry()] })).toEqual([]);
  });
  it('rejects unsafe audio refs, bad word spans and duplicate characters', () => {
    const bad = entry();
    bad.greeting.audioPath = '../x.mp3';
    expect(codes({ ...farmPackage(), characters: [bad] })).toContain('INVALID_FILE_REF:characters[0].greeting.audioPath');
    const span = entry();
    span.fallback.words[0]!.charEnd = 99;
    expect(codes({ ...farmPackage(), characters: [span] })).toContain('INVALID_CHARACTER:characters[0].fallback.words[0]');
    expect(codes({ ...farmPackage(), characters: [entry(), entry()] })).toContain('INVALID_CHARACTER:characters[1].persona.entityRef');
    expect(codes({ ...farmPackage(), characters: 'x' })).toContain('INVALID_CHARACTER:characters');
  });
});

