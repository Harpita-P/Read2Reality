import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { EXPERIENCE_PACKAGE_SCHEMA_VERSION, SCENE_PLAN_SCHEMA_VERSION } from '@wonderpages/shared';
import { isSafeFileRef, isSafeId, validateExperiencePackage } from '../src/experience';

const NUM_RUNS = 150;

const idArb = fc.stringMatching(/^[a-z0-9][a-z0-9-]{0,15}$/);
const token = fc.stringMatching(/^[a-z0-9]{1,8}$/);

/** A string containing a traversal segment, separator, encoded separator, NUL, drive letter or absolute path. */
const unsafeArb: fc.Arbitrary<string> = fc
  .tuple(token, token)
  .chain(([a, b]) =>
    fc.constantFrom(
      '..',
      `../${a}`,
      `${a}/../${b}`,
      `${a}/${b}`,
      `${a}\\${b}`,
      `..\\${a}`,
      `${a}%2f${b}`,
      `${a}%2F${b}`,
      `${a}%5c${b}`,
      `${a}%5C${b}`,
      `%2e%2e${a}`,
      `${a}\u0000${b}`,
      `C:\\${a}`,
      `c:${a}`,
      `/${a}`,
      `\\${a}`,
    ),
  );

interface Built {
  pkg: Record<string, any>;
  assetIds: string[];
  soundIds: string[];
}

const validPackageArb: fc.Arbitrary<Built> = fc
  .record({
    bookId: idArb,
    pageId: idArb,
    assetIds: fc.uniqueArray(idArb, { minLength: 1, maxLength: 4 }),
    soundIds: fc.uniqueArray(idArb, { minLength: 0, maxLength: 2 }),
    sentenceCount: fc.integer({ min: 1, max: 3 }),
    count: fc.integer({ min: 1, max: 6 }),
    height: fc.double({ min: 0.05, max: 2, noNaN: true }),
    pos: fc.double({ min: -3, max: 3, noNaN: true }),
    yaw: fc.option(fc.double({ min: -180, max: 180, noNaN: true }), { nil: undefined }),
    procedural: fc.boolean(),
  })
  .map(({ bookId, pageId, assetIds, soundIds, sentenceCount, count, height, pos, yaw, procedural }) => {
    const assets: Record<string, unknown> = {};
    assetIds.forEach((id, i) => {
      assets[id] = {
        url: procedural && i === 0 ? `procedural:${id}` : `assets/${id}.glb`,
        ...(yaw === undefined ? {} : { forwardYawOffsetDegrees: yaw }),
        sha256: 'x',
        bytes: 1,
        providerTaskIds: [],
      };
    });
    const sounds: Record<string, unknown> = {};
    for (const id of soundIds) sounds[id] = { url: `sounds/${id}.mp3`, durationSeconds: 2, sha256: 'x', bytes: 1 };
    const sentences = Array.from({ length: sentenceCount }, (_, i) => ({
      sentenceId: `s${i + 1}`,
      text: 'A sentence.',
      visibleEntitySlugs: assetIds,
      entities: assetIds.map((slug) => ({
        slug,
        label: slug,
        heightMeters: height,
        position: { x: pos, y: 0.9, z: -pos },
        footprint: { widthMeters: 0.2, depthMeters: 0.1 },
        interactionType: 'none',
        properName: false,
        instanceCount: count,
      })),
      activities: [],
    }));
    const plan = {
      schemaVersion: SCENE_PLAN_SCHEMA_VERSION,
      sentences,
      assetRequirements: assetIds.map((id) => ({
        assetId: id,
        source: { kind: 'generate', prompt: 'p' },
        heightMeters: height,
        entitySlugs: [id],
        sentenceIds: ['s1'],
      })),
      soundRequirements: soundIds.map((id) => ({ soundId: id, entitySlug: assetIds[0], prompt: 'p', durationSeconds: 2 })),
    };
    return {
      pkg: { schemaVersion: EXPERIENCE_PACKAGE_SCHEMA_VERSION, bookId, pageId, plan, assets, sounds, report: {} },
      assetIds,
      soundIds,
    };
  });

type Target = 'bookId' | 'pageId' | 'assetUrl' | 'soundUrl';

describe('validateExperiencePackage properties', () => {
  // Feature: dynamic-xr-scene-integration, Property 1: Package validation accepts valid packages and rejects unsafe references
  // **Validates: Requirements 1.4, 1.5, 2.3, 2.6**
  it('Property 1: Package validation accepts valid packages and rejects unsafe references', () => {
    fc.assert(
      fc.property(
        validPackageArb,
        unsafeArb,
        fc.constantFrom<Target>('bookId', 'pageId', 'assetUrl', 'soundUrl'),
        (built, unsafe, target) => {
          // Valid packages survive a JSON round trip unchanged.
          const reparsed = JSON.parse(JSON.stringify(built.pkg));
          const ok = validateExperiencePackage(reparsed);
          expect(ok.ok).toBe(true);
          if (ok.ok) expect(ok.pkg).toEqual(reparsed);

          // Unsafe replacement of an id or manifest file reference is rejected.
          const bad = JSON.parse(JSON.stringify(built.pkg));
          if (target === 'bookId' || target === 'pageId') {
            bad[target] = unsafe;
            expect(isSafeId(unsafe)).toBe(false);
          } else if (target === 'soundUrl' && built.soundIds.length > 0) {
            bad.sounds[built.soundIds[0]!].url = `sounds/${unsafe}`;
            expect(isSafeFileRef(`sounds/${unsafe}`, 'sounds')).toBe(false);
          } else {
            const id = built.assetIds[built.assetIds.length - 1]!;
            bad.assets[id].url = `assets/${unsafe}`;
            expect(isSafeFileRef(`assets/${unsafe}`, 'assets')).toBe(false);
          }
          expect(isSafeFileRef(unsafe, 'assets')).toBe(false);
          expect(isSafeFileRef(unsafe, 'sounds')).toBe(false);
          expect(validateExperiencePackage(bad).ok).toBe(false);
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });
});
