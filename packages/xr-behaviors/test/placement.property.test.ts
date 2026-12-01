import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { DEFAULT_STAGE_CONFIG } from '@wonderpages/generation-engine';
import {
  comfortZoneFromReachBox,
  computeStagePose,
  layoutInstances,
  yawFromQuaternion,
  type ComfortZone,
} from '../src/experience';

const NUM_RUNS = 200;
const EPS = 1e-9;
const f = (min: number, max: number) => fc.double({ min, max, noNaN: true, noDefaultInfinity: true });

const zoneArb: fc.Arbitrary<ComfortZone> = fc
  .record({
    minX: f(-2, 0),
    width: f(0.3, 4),
    minZ: f(-2, 0),
    depth: f(0, 2),
    maxHeight: f(0.5, 3),
    minPitchMeters: f(0.02, 0.2),
  })
  .map(({ minX, width, minZ, depth, maxHeight, minPitchMeters }) => ({
    minX,
    maxX: minX + width,
    minZ,
    maxZ: minZ + depth,
    maxHeight,
    minPitchMeters,
  }));

const entityArb = fc.record({
  // Planned positions may lie anywhere, including outside the zone.
  position: fc.record({ x: f(-5, 5), y: f(-1, 4), z: f(-5, 5) }),
  footprint: fc.record({ widthMeters: f(0, 5), depthMeters: f(0, 2) }),
  instanceCount: fc.integer({ min: 1, max: 6 }),
});

describe('placement', () => {
  it('Feature: dynamic-xr-scene-integration, Property 2: placement stays inside the comfort zone (layout)', () => {
    // **Validates: Requirements 3.2, 4.2, 4.3**
    fc.assert(
      fc.property(entityArb, zoneArb, (entity, zone) => {
        const out = layoutInstances(entity, zone);
        expect(out).toHaveLength(entity.instanceCount);
        for (const p of out) {
          expect(p.x).toBeGreaterThanOrEqual(zone.minX - EPS);
          expect(p.x).toBeLessThanOrEqual(zone.maxX + EPS);
          expect(p.z).toBeGreaterThanOrEqual(zone.minZ - EPS);
          expect(p.z).toBeLessThanOrEqual(zone.maxZ + EPS);
          expect(p.y).toBeGreaterThanOrEqual(0);
          expect(p.y).toBeLessThanOrEqual(zone.maxHeight + EPS);
        }
        for (let i = 1; i < out.length; i++) {
          const gap = out[i].x - out[i - 1].x;
          expect(gap).toBeGreaterThanOrEqual(-EPS); // ordered along x
          // Enough room for the minimum pitch -> neighbours are never closer than it.
          if ((entity.instanceCount - 1) * zone.minPitchMeters <= zone.maxX - zone.minX) {
            expect(gap).toBeGreaterThanOrEqual(zone.minPitchMeters - 1e-7);
          }
        }
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it('Feature: dynamic-xr-scene-integration, Property 2: placement stays inside the comfort zone (stage pose)', () => {
    // **Validates: Requirements 3.2, 4.2, 4.3**
    fc.assert(
      fc.property(
        fc.record({ x: f(-10, 10), y: f(0, 2.5), z: f(-10, 10) }),
        f(-Math.PI, Math.PI),
        (position, yawRadians) => {
          const pose = computeStagePose({ position, yawRadians });
          expect(pose.origin.x).toBe(position.x);
          expect(pose.origin.z).toBe(position.z);
          expect(pose.yawRadians).toBe(yawRadians);
          expect(pose.surfaceOffsetY).toBeGreaterThanOrEqual(0.55);
          expect(pose.surfaceOffsetY).toBeLessThanOrEqual(1.0);
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  it('Feature: dynamic-xr-scene-integration, Property 2: yaw ignores head pitch and roll', () => {
    // **Validates: Requirements 4.2, 4.3**
    fc.assert(
      fc.property(f(-3, 3), f(-1.2, 1.2), f(-1, 1), (yaw, pitch, roll) => {
        // Intrinsic Y (yaw) * X (pitch) * Z (roll) quaternion.
        const qy = { x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) };
        const qx = { x: Math.sin(pitch / 2), y: 0, z: 0, w: Math.cos(pitch / 2) };
        const qz = { x: 0, y: 0, z: Math.sin(roll / 2), w: Math.cos(roll / 2) };
        const mul = (a: typeof qy, b: typeof qy) => ({
          x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
          y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
          z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
          w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z,
        });
        const q = mul(mul(qy, qx), qz);
        // Skip near-vertical gaze, where the floor projection is ill-conditioned.
        fc.pre(Math.abs(Math.cos(pitch) * Math.cos(roll)) > 0.1);
        expect(Math.abs(yawFromQuaternion(q) - yaw)).toBeLessThan(1e-6);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it('uses the generation-engine reach box as the default zone', () => {
    const zone = comfortZoneFromReachBox(DEFAULT_STAGE_CONFIG.reachBox);
    const out = layoutInstances(
      { position: { x: 0, y: 0, z: -0.5 }, footprint: { widthMeters: 0.9, depthMeters: 0.3 }, instanceCount: 3 },
      zone,
    );
    expect(out.map((p) => p.x)).toEqual([-0.3, 0, 0.3].map((x) => expect.closeTo(x, 9)));
  });

  it('keeps a single instance at the planned position and clamps it', () => {
    const zone = comfortZoneFromReachBox(DEFAULT_STAGE_CONFIG.reachBox);
    const [p] = layoutInstances(
      { position: { x: 3, y: 0.2, z: -0.5 }, footprint: { widthMeters: 0.3, depthMeters: 0.3 }, instanceCount: 1 },
      zone,
    );
    expect(p).toEqual({ x: zone.maxX, y: 0.2, z: -0.5 });
  });
});
