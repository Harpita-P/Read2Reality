/* eslint-disable @typescript-eslint/no-explicit-any */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { DISCOVERY_CONFIG, PROCEDURAL_SHAPES, type AssetManifest, type ScenePlan } from '@wonderpages/shared';
import { compileScenePlan, toSceneGraph } from '../src/planning/compiler';
import { compilableIntentArb } from './support/compilableIntent';
import { CAVE_PROMPT, DISCOVERY_REFS, ANALYSIS_WITH_DISCOVERIES as ANALYSIS } from './support/discoveryFixtures';
import { ENTITY_SLUGS } from './support/scenePlanArbitrary';

const height = fc.integer({ min: DISCOVERY_CONFIG.visualHeightMeters.min * 100, max: DISCOVERY_CONFIG.visualHeightMeters.max * 100 }).map((n) => n / 100);
const PROMPTS = [CAVE_PROMPT, 'A tiny brown moth with soft wings, cartoon style', 'A smooth grey pebble on a white background'];

const visualArb = fc.oneof(
  fc
    .tuple(fc.array(fc.constantFrom(...PROCEDURAL_SHAPES), { minLength: 1, maxLength: 3 }), fc.constantFrom('yellow', 'white', 'brown', 'green'), height)
    .map(([shapes, color, heightMeters]) => ({ kind: 'procedural', shape: shapes.join('+'), color, heightMeters })),
  fc.tuple(fc.constantFrom(...PROMPTS), height).map(([prompt, heightMeters]) => ({ kind: 'generate', prompt, heightMeters })),
  fc.tuple(fc.constantFrom(...ENTITY_SLUGS), height).map(([entitySlug, heightMeters]) => ({ kind: 'story-entity', entitySlug, heightMeters })),
);

const discoveriesArb = fc
  .uniqueArray(fc.constantFrom(...DISCOVERY_REFS), { minLength: 0, maxLength: DISCOVERY_CONFIG.maxPerPage })
  .chain((refs) =>
    fc.tuple(...refs.map(() => fc.tuple(visualArb, visualArb, visualArb))).map((visuals) =>
      refs.map((entityRef, i) => ({ entityRef, facts: visuals[i]!.map((visual, factIndex) => ({ factIndex, visual })) })),
    ),
  );

const manifestFor = (plan: ScenePlan): AssetManifest =>
  Object.fromEntries([...plan.assetRequirements, ...(plan.discoveryEntities ?? [])].map((a) => [a.assetId, { url: `assets/${a.assetId}.glb` }]));

describe('Word Discovery properties', () => {
  // Feature: word-discovery, Property 1: Discoveries never change story output
  // Story requirement keys are derived by the backend from `assetRequirements` / `soundRequirements`
  // (identical here), so their equality is checked in Task 2 against `requirementsFromPlan`.
  // **Validates: Requirements 5.3, 5.4, 5.5, 7.2**
  it('Feature: word-discovery, Property 1: Discoveries never change story output', () => {
    fc.assert(
      fc.property(compilableIntentArb, discoveriesArb, (intent, discoveries) => {
        const without = compileScenePlan(structuredClone(intent), ANALYSIS);
        const withD = compileScenePlan({ ...structuredClone(intent), discoveries }, ANALYSIS);
        expect(without.ok).toBe(true);
        expect(withD.ok, JSON.stringify((withD as any).error?.details?.issues?.slice(0, 3))).toBe(true);
        if (!without.ok || !withD.ok) return;
        const a = without.plan;
        const b = withD.plan;
        expect(b.sentences).toEqual(a.sentences); // scene configurations and activities
        expect(b.assetRequirements).toEqual(a.assetRequirements);
        expect(b.soundRequirements).toEqual(a.soundRequirements);
        for (const s of a.sentences) {
          expect(toSceneGraph(b, s.sentenceId, manifestFor(b))).toEqual(toSceneGraph(a, s.sentenceId, manifestFor(a)));
        }
        expect('discoveries' in a || 'discoveryEntities' in a).toBe(false);
        expect(b.discoveries?.length ?? 0).toBe(discoveries.length);
      }),
      { numRuns: 100 },
    );
  });
});
