// Focused regression tests for the AI-generated orange kitten fixture.
import { readFileSync } from 'node:fs';
import { resolve as resolvePath } from 'node:path';
import { describe, expect, it } from 'vitest';
import { resolveUrl } from '../GlbLoader';
import { formatPrompt } from './TestScenePresenter';
import { fitToHeight } from '../stage/fitToHeight';
import { ORANGE_KITTEN_ASSET, TEST_SCENE_ENTITIES } from './testScene';

const glbPath = resolvePath(__dirname, '../../public/test-assets', ORANGE_KITTEN_ASSET);

function readGlbJson(file: string): Record<string, any> {
  const buf = readFileSync(file);
  expect(buf.subarray(0, 4).toString('ascii')).toBe('glTF');
  expect(buf.readUInt32LE(4)).toBe(2); // glTF 2.0 container
  expect(buf.readUInt32LE(8)).toBe(buf.length); // declared length matches file
  expect(buf.readUInt32LE(16)).toBe(0x4e4f534a); // first chunk is JSON
  return JSON.parse(buf.subarray(20, 20 + buf.readUInt32LE(12)).toString('utf8'));
}

describe('orange kitten asset', () => {
  const json = readGlbJson(glbPath);

  it('is self-contained: embedded buffers and images, no required extensions', () => {
    // Anything external (or a required extension such as Draco/meshopt that
    // needs a decoder download) would need the network at runtime.
    expect(json.extensionsRequired ?? []).toEqual([]);
    for (const b of json.buffers ?? []) expect(b.uri).toBeUndefined();
    for (const img of json.images ?? []) {
      expect(img.uri).toBeUndefined();
      expect(typeof img.bufferView).toBe('number');
    }
  });

  it('keeps a textured PBR material for GLTFLoader to load as-is', () => {
    expect(json.materials.length).toBeGreaterThan(0);
    expect(json.materials[0].pbrMetallicRoughness.baseColorTexture).toBeDefined();
    expect(json.meshes[0].primitives[0].attributes.TEXCOORD_0).toBeDefined();
  });

  it('fits to 28 cm tall standing on its base point from the measured bounds', () => {
    const pos = json.accessors[json.meshes[0].primitives[0].attributes.POSITION];
    // Single identity node, so accessor bounds are the model bounds.
    expect(json.nodes).toHaveLength(1);
    const spec = TEST_SCENE_ENTITIES.find((e) => e.slug === 'orange-kitten')!;
    const bounds = { min: { x: pos.min[0], y: pos.min[1], z: pos.min[2] }, max: { x: pos.max[0], y: pos.max[1], z: pos.max[2] } };
    const fit = fitToHeight(bounds, spec.fitHeight!, spec.position, spec.rotation.y)!;
    const height = (bounds.max.y - bounds.min.y) * fit.scale;
    expect(height).toBeCloseTo(0.28, 6);
    expect(fit.position.y + bounds.min.y * fit.scale).toBeCloseTo(spec.position.y, 6);
    // Footprint stays graspable (raw bounds are about 1.0 x 1.9 x 1.7 units).
    expect((bounds.max.x - bounds.min.x) * fit.scale).toBeLessThan(0.3);
    expect((bounds.max.z - bounds.min.z) * fit.scale).toBeLessThan(0.3);
  });
});

describe('orange kitten fixture entry', () => {
  const spec = TEST_SCENE_ENTITIES.find((e) => e.slug === 'orange-kitten')!;

  it('is a grab entity with a stable slug and a custom prompt', () => {
    expect(spec).toBeDefined();
    expect(spec.interactionType).toBe('grab');
    expect(spec.fitHeight).toBeGreaterThanOrEqual(0.25);
    expect(spec.fitHeight).toBeLessThanOrEqual(0.3);
    expect(formatPrompt(spec.label, spec.prompt)).toBe('Can you pick up the orange kitten?');
    expect(formatPrompt('Ball')).toBe('Can you find the Ball?');
  });

  it('resolves under the default test-assets base to the local public file', () => {
    const resolved = resolveUrl('/test-assets/', spec.assetUrl);
    expect(new URL(resolved, 'https://localhost:5173/').pathname).toBe('/assets/generated/orange-kitten.glb');
  });
});

describe('fitToHeight', () => {
  const unit = { min: { x: -1, y: -2, z: -1 }, max: { x: 1, y: 2, z: 3 } };

  it('scales to the target height and puts the bottom-center on the base point', () => {
    const fit = fitToHeight(unit, 0.4, { x: 0.5, y: 1, z: -0.5 })!;
    expect(fit.scale).toBeCloseTo(0.1);
    expect(fit.position.x).toBeCloseTo(0.5);
    expect(fit.position.y).toBeCloseTo(1.2); // min.y -2 * 0.1 lifted back up
    expect(fit.position.z).toBeCloseTo(-0.5 - 0.1); // center z = 1 (scaled 0.1)
  });

  it('keeps the bottom-center on the base point under yaw', () => {
    const yaw = 0.8;
    const fit = fitToHeight(unit, 0.4, { x: 0, y: 0, z: 0 }, yaw)!;
    // Rotate the scaled local bottom-center (0, -0.2, 0.1) and add the root position.
    const cx = 0, cz = 0.1;
    const wx = fit.position.x + (cx * Math.cos(yaw) + cz * Math.sin(yaw));
    const wz = fit.position.z + (-cx * Math.sin(yaw) + cz * Math.cos(yaw));
    expect(wx).toBeCloseTo(0);
    expect(wz).toBeCloseTo(0);
  });

  it('returns null for flat, empty or non-finite bounds', () => {
    const flat = { min: { x: 0, y: 1, z: 0 }, max: { x: 1, y: 1, z: 1 } };
    const empty = { min: { x: Infinity, y: Infinity, z: Infinity }, max: { x: -Infinity, y: -Infinity, z: -Infinity } };
    expect(fitToHeight(flat, 0.3, { x: 0, y: 0, z: 0 })).toBeNull();
    expect(fitToHeight(empty, 0.3, { x: 0, y: 0, z: 0 })).toBeNull();
    expect(fitToHeight(unit, 0, { x: 0, y: 0, z: 0 })).toBeNull();
  });
});
