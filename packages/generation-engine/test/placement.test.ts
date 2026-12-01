import { describe, expect, it } from 'vitest';
import type { SpatialRelation } from '@wonderpages/shared';
import { deriveFootprint, footprintsOverlap, resolveAnchor, resolveRelative, withinReachBox } from '../src/planning/placement';
import { DEFAULT_STAGE_CONFIG } from '../src/planning/stageConfig';

const cfg = DEFAULT_STAGE_CONFIG;

describe('DEFAULT_STAGE_CONFIG', () => {
  it('matches the default stage: surface 0.9 m, facing -z, comfort box of the test scene', () => {
    expect(cfg.surfaceHeightMeters).toBe(0.9);
    expect(cfg.originFacing).toBe('z-negative');
    expect(cfg.footprintAspectRatio).toBe(0.6);
    expect(cfg.reachBox.minZ).toBe(-0.8);
    expect(cfg.reachBox.maxZ).toBe(-0.3);
    expect(cfg.reachBox.maxHeightMeters).toBe(1.4);
    expect(cfg.anchors.left.x).toBe(-2 * cfg.anchorSpacingMeters);
    expect(cfg.anchors.right.x).toBe(2 * cfg.anchorSpacingMeters);
    expect(cfg.anchors['front-left'].x).toBe(-cfg.anchorSpacingMeters);
    expect(cfg.anchors['front-right'].x).toBe(cfg.anchorSpacingMeters);
    expect(cfg.anchors.center.x).toBe(0);
    expect(cfg.anchors['front-center'].x).toBe(0);
  });

  it('keeps a kitten-sized (0.28 m) entity at every anchor inside the reach box without overlap', () => {
    const fp = deriveFootprint(0.28, cfg);
    const anchors = Object.keys(cfg.anchors) as Array<keyof typeof cfg.anchors>;
    const placed = anchors.map((a) => ({ position: resolveAnchor(a, cfg), footprint: fp }));
    placed.forEach((p) => expect(withinReachBox(p.position, p.footprint, cfg)).toBe(true));
    for (let i = 0; i < placed.length; i++)
      for (let j = i + 1; j < placed.length; j++) expect(footprintsOverlap(placed[i]!, placed[j]!)).toBe(false);
  });
});

describe('resolveRelative: unaffordanced relations accepted', () => {
  it.each(['near', 'beside', 'above', 'in-front-of', 'behind'] as SpatialRelation[])(
    '%s resolves without any declared Affordance',
    (relation) => {
      const ref = { x: 0, y: cfg.surfaceHeightMeters, z: -0.55 }; // mid-depth of the reach box
      const result = resolveRelative(relation, ref, deriveFootprint(0.2, cfg), deriveFootprint(0.1, cfg), cfg);
      expect(result.rejected).toBe(false);
    },
  );

  it('rejects a placement that leaves the reach box', () => {
    const ref = resolveAnchor('right', cfg);
    const result = resolveRelative('beside', ref, deriveFootprint(0.4, cfg), deriveFootprint(0.4, cfg), cfg);
    expect(result.rejected).toBe(true);
  });
});

describe('resolveRelative: below boundary agrees with the validator rule (elevation >= subject height)', () => {
  const subject = deriveFootprint(0.1, cfg); // height 0.1 m
  const subjectH = subject.heightMeters;
  const tol = 0.05;
  const at = (elevation: number) =>
    resolveRelative('below', { x: 0, y: cfg.surfaceHeightMeters + elevation, z: -0.55 }, deriveFootprint(0.1, cfg), subject, cfg);

  it('accepts an elevation exactly equal to the subject height (flush on the surface)', () => {
    const r = at(subjectH);
    expect(r.rejected).toBe(false);
    if (!r.rejected) expect(r.position.y).toBe(cfg.surfaceHeightMeters);
  });
  it('accepts every elevation in [h, h + tolerance) and keeps the tolerance gap from h + tolerance up', () => {
    for (const e of [subjectH, subjectH + 0.01, subjectH + tol - 0.001]) {
      const r = at(e);
      expect(r.rejected).toBe(false);
      if (!r.rejected) {
        expect(r.position.y).toBeGreaterThanOrEqual(cfg.surfaceHeightMeters);
        expect(r.position.y + subjectH).toBeLessThanOrEqual(cfg.surfaceHeightMeters + e + 1e-9);
      }
    }
    const roomy = at(subjectH + tol + 0.1);
    expect(roomy.rejected).toBe(false);
    if (!roomy.rejected) expect(roomy.position.y).toBeCloseTo(cfg.surfaceHeightMeters + 0.1, 9);
  });
  it('rejects an elevation below the subject height', () => {
    expect(at(subjectH - 0.001).rejected).toBe(true);
    expect(at(0).rejected).toBe(true);
  });
});
