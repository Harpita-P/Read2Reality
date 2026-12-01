import { afterAll, describe, expect, it } from 'vitest';
import fc from 'fast-check';
import type { SpatialRelation, StageAnchorName, StageConfig } from '@wonderpages/shared';
import {
  deriveFootprint,
  findPlacementViolations,
  resolveAnchor,
  resolveRelative,
  withinReachBox,
} from '../src/planning/placement';
import { DEFAULT_STAGE_CONFIG } from '../src/planning/stageConfig';

const NUM_RUNS = 150;
const runCounts: Record<string, number> = {};
function counter(name: string): () => void {
  runCounts[name] = 0;
  return () => {
    runCounts[name]++;
  };
}

afterAll(() => {
  console.log('[Placement PBT runs]', JSON.stringify(runCounts));
});

const ANCHORS: StageAnchorName[] = ['left', 'center', 'right', 'front-left', 'front-center', 'front-right'];
const RELATIONS: SpatialRelation[] = [
  'near', 'beside', 'inside', 'on', 'under', 'above', 'below', 'in-front-of', 'behind', 'give-to',
];

/** Multiples of 1/8 so every derived quantity below is exactly representable. */
const eighths = (min: number, max: number) => fc.integer({ min: min * 8, max: max * 8 }).map((n) => n / 8);

const anchorPointArb = fc.record({ x: fc.double({ min: -5, max: 5, noNaN: true }), z: fc.double({ min: -5, max: 5, noNaN: true }) });
const stageConfigArb: fc.Arbitrary<StageConfig> = fc.record({
  surfaceHeightMeters: fc.double({ min: 0, max: 2, noNaN: true }),
  originFacing: fc.constant('z-negative' as const),
  anchorSpacingMeters: fc.double({ min: 0.05, max: 1, noNaN: true }),
  anchors: fc.record({
    left: anchorPointArb, center: anchorPointArb, right: anchorPointArb,
    'front-left': anchorPointArb, 'front-center': anchorPointArb, 'front-right': anchorPointArb,
  }),
  reachBox: fc.record({
    minX: fc.double({ min: -2, max: 0, noNaN: true }), maxX: fc.double({ min: 0, max: 2, noNaN: true }),
    minZ: fc.double({ min: -2, max: -1, noNaN: true }), maxZ: fc.double({ min: -1, max: 0, noNaN: true }),
    maxHeightMeters: fc.double({ min: 1, max: 3, noNaN: true }),
  }),
  footprintAspectRatio: fc.double({ min: 0.1, max: 2, noNaN: true }),
});

describe('Placement properties', () => {
  // Feature: scene-interaction-planner, Property 1: Anchor resolution is deterministic and configuration-only
  it('Property 1: Anchor resolution is deterministic and configuration-only', () => {
    const count = counter('property1');
    fc.assert(
      fc.property(stageConfigArb, stageConfigArb, fc.constantFrom(...ANCHORS), (cfg, other, anchor) => {
        count();
        const first = resolveAnchor(anchor, cfg);
        const second = resolveAnchor(anchor, structuredClone(cfg));
        expect(second).toEqual(first);
        // Derived only from the anchor definition and the surface height.
        expect(first).toEqual({ x: cfg.anchors[anchor].x, y: cfg.surfaceHeightMeters, z: cfg.anchors[anchor].z });
        // Fields unrelated to the anchor cannot change the result.
        const unrelated: StageConfig = {
          ...cfg,
          reachBox: other.reachBox,
          footprintAspectRatio: other.footprintAspectRatio,
          anchorSpacingMeters: other.anchorSpacingMeters,
        };
        expect(resolveAnchor(anchor, unrelated)).toEqual(first);
      }),
      { numRuns: NUM_RUNS },
    );
    expect(runCounts.property1).toBeGreaterThanOrEqual(100);
  });

  // Feature: scene-interaction-planner, Property 2: Reach-box and footprint-overlap rejection is exact
  it('Property 2: Reach-box and footprint-overlap rejection is exact', () => {
    const count = counter('property2');
    const cfg: StageConfig = {
      ...DEFAULT_STAGE_CONFIG,
      surfaceHeightMeters: 1,
      footprintAspectRatio: 0.5,
      reachBox: { minX: -1, maxX: 1, minZ: -1, maxZ: -0.25, maxHeightMeters: 1.5 },
    };
    const entityArb = fc.record({
      height: eighths(0.125, 1),
      x: eighths(-1.5, 1.5),
      y: fc.constantFrom(1, 1.125),
      z: eighths(-1.5, 0.25),
    });
    fc.assert(
      fc.property(fc.array(entityArb, { minLength: 1, maxLength: 5 }), (list) => {
        count();
        const entities = list.map((e, i) => ({
          slug: `e${i}`,
          position: { x: e.x, y: e.y, z: e.z },
          footprint: deriveFootprint(e.height, cfg),
        }));
        // Footprint derivation: aspect ratio times height, height preserved.
        entities.forEach((e, i) => {
          expect(e.footprint).toEqual({ widthMeters: list[i]!.height * 0.5, depthMeters: list[i]!.height * 0.5, heightMeters: list[i]!.height });
        });

        // Independent oracle written with explicit intervals.
        const expectedOut = list
          .map((e, i) => {
            const half = (e.height * 0.5) / 2;
            const inside =
              e.x - half >= -1 && e.x + half <= 1 && e.z - half >= -1 && e.z + half <= -0.25 && e.y + e.height <= 1.5;
            return inside ? null : `e${i}`;
          })
          .filter((s): s is string => s !== null);
        const expectedOverlaps: Array<[string, string]> = [];
        for (let i = 0; i < list.length; i++) {
          for (let j = i + 1; j < list.length; j++) {
            const hi = (list[i]!.height * 0.5) / 2;
            const hj = (list[j]!.height * 0.5) / 2;
            const xOverlap = Math.max(list[i]!.x - hi, list[j]!.x - hj) < Math.min(list[i]!.x + hi, list[j]!.x + hj);
            const zOverlap = Math.max(list[i]!.z - hi, list[j]!.z - hj) < Math.min(list[i]!.z + hi, list[j]!.z + hj);
            if (xOverlap && zOverlap) expectedOverlaps.push([`e${i}`, `e${j}`]);
          }
        }

        const actual = findPlacementViolations(entities, cfg);
        expect(actual.outOfReach).toEqual(expectedOut);
        expect(actual.overlaps).toEqual(expectedOverlaps);
        // Rejection happens iff either list is non-empty; single-entity check agrees.
        entities.forEach((e) =>
          expect(withinReachBox(e.position, e.footprint, cfg)).toBe(!actual.outOfReach.includes(e.slug)),
        );
      }),
      { numRuns: NUM_RUNS },
    );
    expect(runCounts.property2).toBeGreaterThanOrEqual(100);
  });

  // Feature: scene-interaction-planner, Property 5: Every spatial-placement activity compiles a Target_Region derived from its relation and reference
  it('Property 5: Every spatial-placement activity compiles a Target_Region derived from its relation and reference', () => {
    const count = counter('property5');
    const wide = (box: StageConfig['reachBox']): StageConfig => ({ ...DEFAULT_STAGE_CONFIG, surfaceHeightMeters: 0, reachBox: box });
    const bigBox = { minX: -50, maxX: 50, minZ: -50, maxZ: 50, maxHeightMeters: 100 };
    const footprintArb = fc.record({
      widthMeters: fc.double({ min: 0.02, max: 0.5, noNaN: true }),
      depthMeters: fc.double({ min: 0.02, max: 0.5, noNaN: true }),
      heightMeters: fc.double({ min: 0.02, max: 0.5, noNaN: true }),
    });
    const positionArb = fc.record({
      x: fc.double({ min: -2, max: 2, noNaN: true }),
      y: fc.double({ min: 0.6, max: 2, noNaN: true }), // elevated enough for any 'below' subject
      z: fc.double({ min: -2, max: 2, noNaN: true }),
    });
    fc.assert(
      fc.property(fc.constantFrom(...RELATIONS), positionArb, footprintArb, footprintArb, (relation, refPos, refFp, subFp) => {
        count();
        const result = resolveRelative(relation, refPos, refFp, subFp, wide(bigBox));
        expect(result.rejected).toBe(false);
        if (result.rejected) return;
        const r = result.targetRegion;
        // Non-empty on every axis.
        expect(r.maxX).toBeGreaterThan(r.minX);
        expect(r.maxY).toBeGreaterThan(r.minY);
        expect(r.maxZ).toBeGreaterThan(r.minZ);
        // Contains the reference's resolved horizontal position.
        expect(refPos.x).toBeGreaterThanOrEqual(r.minX);
        expect(refPos.x).toBeLessThanOrEqual(r.maxX);
        expect(refPos.z).toBeGreaterThanOrEqual(r.minZ);
        expect(refPos.z).toBeLessThanOrEqual(r.maxZ);
        // Deterministic function of relation + reference footprint (and subject size): independent of
        // the reach box and of repeated calls.
        const again = resolveRelative(relation, refPos, refFp, subFp, wide({ ...bigBox, maxHeightMeters: 200 }));
        expect(again).toEqual(result);
      }),
      { numRuns: NUM_RUNS },
    );
    expect(runCounts.property5).toBeGreaterThanOrEqual(100);
  });
});
