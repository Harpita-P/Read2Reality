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
