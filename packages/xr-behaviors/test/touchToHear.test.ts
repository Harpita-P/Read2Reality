import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { EXPERIENCE_PACKAGE_SCHEMA_VERSION, PRONUNCIATION_CONFIG, type ScenePlan } from '@wonderpages/shared';
import { createTouchGate, createVoiceLock, entityDisplayName, pronunciationTargets, touchToHearAllowed, TOUCH_COOLDOWN_MS, TOUCH_REARM_MS } from '../src/touchToHear';
import { validateExperiencePackage } from '../src/experience';
const plan = JSON.parse(readFileSync(new URL('../../generation-engine/test/fixtures/live-pipeline/farm-scene-plan.json', import.meta.url), 'utf8')) as ScenePlan;
describe('pronunciation targets', () => {
  it('lists each shown entity once with its display name, and prefers the discovery word', () => {
    const t = pronunciationTargets(plan);
    const slugs = t.map((x) => x.slug);
    expect(new Set(slugs).size).toBe(slugs.length);
    expect(t.length).toBeGreaterThan(0);
    const first = t[0]!;
    expect(entityDisplayName(plan, first.slug)).toBe(first.word);
    const withDiscovery = { ...plan, discoveries: [{ entityRef: first.slug, word: 'Special' } as never] };
    expect(entityDisplayName(withDiscovery, first.slug)).toBe('Special');
    expect(pronunciationTargets(withDiscovery).find((x) => x.slug === first.slug)?.word).toBe('Special');
  });
  it('skips names that are too long', () => {
    const long = { ...plan, discoveries: [{ entityRef: pronunciationTargets(plan)[0]!.slug, word: 'x'.repeat(PRONUNCIATION_CONFIG.maxCharacters + 1) } as never] };
    expect(pronunciationTargets(long).length).toBe(pronunciationTargets(plan).length - 1);
  });
});
describe('voice lock', () => {
  const lock = createVoiceLock();
  it('starts only when no higher priority voice is active', () => {
    expect(lock.canStart({})).toBe(true);
    for (const v of ['narration', 'conversation', 'sound', 'recognition'] as const) expect(lock.canStart({ [v]: true })).toBe(false);
  });
  it('stops a playing pronunciation when another voice starts, never when idle', () => {
    expect(lock.shouldStop({ narration: true }, true)).toBe(true);
    expect(lock.shouldStop({ recognition: true }, true)).toBe(true);
    expect(lock.shouldStop({ narration: true }, false)).toBe(false);
    expect(lock.shouldStop({}, true)).toBe(false);
  });
});
describe('touch gate', () => {
  it('triggers on the enter edge only; continuous contact does not repeat', () => {
    const g = createTouchGate();
    expect(g.touchStart('a', 0)).toBe(true);
    expect(g.touchStart('a', 5000)).toBe(false);
  });
  it('needs the cooldown and a real exit before the next trigger', () => {
    const g = createTouchGate();
    expect(g.touchStart('a', 0)).toBe(true);
    g.touchEnd('a', 100);
    expect(g.touchStart('a', 100 + TOUCH_REARM_MS + 1)).toBe(false); // left, but still cooling down
    g.touchEnd('a', 900);
    expect(g.touchStart('a', TOUCH_COOLDOWN_MS + 1)).toBe(true);
  });
  it('ignores contact flicker at the edge', () => {
    const g = createTouchGate({ cooldownMs: 0 });
    expect(g.touchStart('a', 0)).toBe(true);
    g.touchEnd('a', 100);
    expect(g.touchStart('a', 100 + TOUCH_REARM_MS - 50)).toBe(false);
    g.touchEnd('a', 400);
    expect(g.touchStart('a', 400 + TOUCH_REARM_MS + 1)).toBe(true);
  });
  it('keeps entities independent, skips held ones and does not consume the cooldown while busy', () => {
    const g = createTouchGate();
    expect(g.touchStart('a', 0)).toBe(true);
    expect(g.touchStart('b', 10)).toBe(true);
    g.grabStart('c');
    expect(g.touchStart('c', 20)).toBe(false);
    g.touchEnd('c', 30);
    g.grabEnd('c');
    expect(g.touchStart('c', 40 + TOUCH_REARM_MS)).toBe(true);
    g.touchEnd('d', 0);
    expect(g.touchStart('d', 1000, false)).toBe(false); // another voice active
    g.touchEnd('d', 1100);
    expect(g.touchStart('d', 1100 + TOUCH_REARM_MS + 1, true)).toBe(true);
  });
});
describe('assessed activity gating', () => {
  it('is on only while exploring (no activity, no discovery, director running)', () => {
    expect(touchToHearAllowed('idle')).toBe(true);
    for (const v of ['running', 'reading-complete', 'page-complete']) expect(touchToHearAllowed(v)).toBe(false);
    expect(touchToHearAllowed('idle', { discoveryOpen: true })).toBe(false);
    expect(touchToHearAllowed('idle', { directorSuspended: true })).toBe(false);
  });
});
describe('package validator and pronunciations', () => {
  const base = () => ({ schemaVersion: EXPERIENCE_PACKAGE_SCHEMA_VERSION, bookId: 'b', pageId: 'p', plan, assets: {}, sounds: {}, report: {} }) as Record<string, any>;
  const withAssets = () => {
    const b = base();
    for (const r of plan.assetRequirements) b.assets[r.assetId] = { url: `assets/${r.assetId}.glb`, sha256: 'x', bytes: 1, providerTaskIds: [] };
    for (const r of plan.soundRequirements) b.sounds[r.soundId] = { url: `sounds/${r.soundId}.mp3`, durationSeconds: r.durationSeconds, sha256: 'x', bytes: 1 };
    return b;
  };
  it('accepts packages without the field and with a valid one, rejects unsafe refs', () => {
    expect(validateExperiencePackage(withAssets()).ok).toBe(true);
    const ok = withAssets();
    ok.pronunciations = { hen: { word: 'hen', url: 'pronunciations/hen.mp3', durationSeconds: 0.8, sha256: 'x', bytes: 1 } };
    expect(validateExperiencePackage(ok).ok).toBe(true);
    const bad = withAssets();
    bad.pronunciations = { hen: { word: 'hen', url: 'pronunciations/../x.mp3', durationSeconds: 0.8 } };
    const r = validateExperiencePackage(bad);
    expect(r.ok).toBe(false);
  });
});
