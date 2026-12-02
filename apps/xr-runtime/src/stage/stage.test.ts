// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { Mesh, MeshStandardMaterial, Object3D, Scene, Vector3 } from 'three';
import { addStageLighting } from './addStageLighting';
import { Box3, Group } from 'three';
import {
  buildProceduralObject,
  disposeProceduralObject,
  parseProceduralUrl,
  PROCEDURAL_SHAPE_TOKENS,
} from './proceduralFactory';
import { StageMotion } from './StageMotion';
import { createStageRoot } from './StageRoot';

describe('proceduralFactory', () => {
  it('parses shape and colour, with defaults for bad input', () => {
    expect(parseProceduralUrl('procedural:sphere?color=ff0000')).toEqual({ shape: 'sphere', color: 0xff0000 });
    expect(parseProceduralUrl('procedural:box?color=%23abc')).toEqual({ shape: 'box', color: 0xaabbcc });
    expect(parseProceduralUrl('procedural:cone?color=zzz')?.color).toBe(0xb0b8c4);
    expect(parseProceduralUrl('assets/a.glb')).toBeNull();
  });
  it('builds a mesh for known and unknown shapes without network', () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (() => {
      throw new Error('network used');
    }) as never;
    try {
      for (const shape of ['sphere', 'box', 'cone', 'cylinder', 'blob']) {
        expect(buildProceduralObject(`procedural:${shape}?color=00ff00`)).toBeInstanceOf(Mesh);
      }
    } finally {
      globalThis.fetch = originalFetch;
    }
    expect(buildProceduralObject('assets/a.glb')).toBeNull();
  });
});

describe('proceduralFactory extended shapes', () => {
  const meshCount = (o: Object3D) => {
    let n = 0;
    o.traverse((c) => c instanceof Mesh && n++);
    return n;
  };
  it('builds every token at unit height, and unknown tokens fall back', () => {
    for (const token of [...PROCEDURAL_SHAPE_TOKENS, 'zzz', '']) {
      const obj = buildProceduralObject(`procedural:${token}?color=ff8800`)!;
      expect(meshCount(obj)).toBeGreaterThan(0);
      const size = new Box3().setFromObject(obj).getSize(new Vector3());
      expect(size.y).toBeCloseTo(1, 3);
      disposeProceduralObject(obj);
    }
  });
  it('composes parts with +, honouring per-part colors', () => {
    const obj = buildProceduralObject('procedural:crescent+star+star?color=ffcc00&colors=fff,000')!;
    expect(obj).toBeInstanceOf(Group);
    expect(meshCount(obj)).toBe(3);
    const mats = (obj as Group).children.map((c) => ((c as Mesh).material as MeshStandardMaterial).color.getHex());
    expect(mats.slice(0, 2)).toEqual([0xffffff, 0x000000]);
  });
});

describe('addStageLighting', () => {
  it('adds two lights, no background, and removes them', () => {
    const scene = new Scene();
    const remove = addStageLighting(scene);
    expect(scene.background).toBeNull();
    expect(scene.children).toHaveLength(2);
    remove();
    expect(scene.children).toHaveLength(0);
  });
});

describe('StageMotion', () => {
  it('scales in over 400 ms and out over 200 ms', async () => {
    const m = new StageMotion();
    const o = new Object3D();
    o.scale.setScalar(2);
    const done = m.scaleIn(o);
    expect(o.scale.x).toBeLessThan(0.01);
    m.update(0.2);
    expect(o.scale.x).toBeGreaterThan(0.01);
    expect(o.scale.x).toBeLessThan(2);
    m.update(0.2);
    await done;
    expect(o.scale.x).toBeCloseTo(2, 6);
    const out = m.scaleOut(o);
    m.update(0.2);
    await out;
    expect(o.scale.x).toBeLessThan(0.01);
    expect(m.activeCount).toBe(0);
  });
  it('jumps to the end state with reduced motion', async () => {
    const m = new StageMotion({ reducedMotion: true });
    const o = new Object3D();
    await m.scaleIn(o);
    expect(o.scale.x).toBe(1);
    expect(m.activeCount).toBe(0);
  });
});

describe('StageRoot', () => {
  it('creates a parent entity, recenters the group and passes it as parent', () => {
    const created: unknown[][] = [];
    const entity = { destroy: () => created.push(['destroy']) };
    const world = {
      createTransformEntity: (...args: unknown[]) => (created.push(args), entity),
    } as never;
    const root = createStageRoot(world, { plannedSurfaceHeightMeters: 0.9 });
    root.recenter({ origin: { x: 1, y: 0, z: 2 }, yawRadians: 0.5, surfaceOffsetY: 0.7 });
    expect(root.group.position.toArray()).toEqual([1, expect.closeTo(-0.2, 9), 2]);
    expect(root.group.rotation.y).toBe(0.5);
    expect(root.childOptions()).toEqual({ parent: entity });
    root.dispose();
    root.dispose();
    expect(created.filter((c) => c[0] === 'destroy')).toHaveLength(1);
  });
});
