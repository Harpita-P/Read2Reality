// Decorative grass platform: a flat, rounded organic blob a few centimetres thick, built once and reused
// by any experience. Its top face sits at local y = 0 (the group origin), so objects standing on the
// stage surface rest on it. Purely visual: raycast is disabled on every mesh, nothing here is an ECS
// entity or interactable, and no background is set (passthrough stays).
import {
  BufferGeometry,
  CanvasTexture,
  Color,
  ConeGeometry,
  DynamicDrawUsage,
  ExtrudeGeometry,
  Group,
  InstancedMesh,
  Material,
  Matrix4,
  Mesh,
  MeshLambertMaterial,
  Quaternion,
  RepeatWrapping,
  SRGBColorSpace,
  Shape,
  Vector3,
} from 'three';

export interface TerrainOptions {
  /** Half-extents in metres (an ellipse before the blob lobes). `radius` sets both. */
  radius?: number;
  radiusX?: number;
  radiusZ?: number;
  /** Deterministic: the same seed gives the same outline, texture and tufts. */
  seed?: number;
  /** Top colour, CSS hex such as '#9BD77A'. */
  color?: string;
  sideColor?: string;
  thickness?: number;
  tufts?: boolean;
}
export const TERRAIN_DEFAULTS = { color: '#9BD77A', sideColor: '#6E8F4E', thickness: 0.035, radius: 0.6, seed: 7 } as const;
const BEVEL = 0.008;
const TUFT_COUNT = 36;

function rng(seed: number): () => number {
  let a = (seed | 0) ^ 0x9e3779b9;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
/** Radius multiplier (about 0.88..1.0) at angle `theta` from three low-frequency sine lobes. */
export function outlineRadius(theta: number, seed: number): number {
  const r = rng(seed);
  const lobes: Array<[number, number]> = [[2, 0.05], [3, 0.04], [5, 0.025]];
  let v = 0;
  for (const [k, amp] of lobes) v += amp * Math.sin(k * theta + r() * Math.PI * 2);
  return 0.92 + v; // within [0.775, 1.065]; callers scale by radius, margin covers it
}
/** Closed outline as unit-ellipse points (first point is not repeated at the end). */
export function terrainOutline(seed: number, segments = 72): Array<[number, number]> {
  const pts: Array<[number, number]> = [];
  for (let i = 0; i < segments; i++) {
    const t = (i / segments) * Math.PI * 2;
    const r = outlineRadius(t, seed);
    pts.push([Math.cos(t) * r, Math.sin(t) * r]);
  }
  return pts;
}
const noRaycast = (): void => {};

function grassTexture(seed: number, base: string): CanvasTexture | undefined {
  if (typeof document === 'undefined') return undefined;
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return undefined;
  const rand = rng(seed + 101);
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, size, size);
  const baseColor = new Color(base);
  const tint = (d: number): string => `#${baseColor.clone().offsetHSL(0, 0, d).getHexString()}`;
  for (let i = 0; i < 260; i++) {
    ctx.fillStyle = tint((rand() - 0.5) * 0.12);
    ctx.globalAlpha = 0.45;
    ctx.beginPath();
    ctx.arc(rand() * size, rand() * size, 1 + rand() * 2.5, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 0.5;
  ctx.lineWidth = 1;
  for (let i = 0; i < 90; i++) {
    const x = rand() * size, y = rand() * size;
    ctx.strokeStyle = tint(rand() < 0.5 ? -0.08 : 0.07);
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + (rand() - 0.5) * 4, y - 3 - rand() * 4);
    ctx.stroke();
  }
  const tex = new CanvasTexture(canvas);
  tex.wrapS = tex.wrapT = RepeatWrapping;
  tex.colorSpace = SRGBColorSpace;
  tex.repeat.set(4, 4); // extrude caps use metre UVs: one tile per 25 cm
  return tex;
}

export function createTerrain(options: TerrainOptions = {}): Group {
  const D = TERRAIN_DEFAULTS;
  const seed = options.seed ?? D.seed;
  const rx = options.radiusX ?? options.radius ?? D.radius;
  const rz = options.radiusZ ?? options.radius ?? D.radius;
  const thickness = options.thickness ?? D.thickness;
  const top = options.color ?? D.color;
  const group = new Group();
  group.name = 'wonderpages-terrain';
  group.userData.decorative = true;

  const shape = new Shape();
  terrainOutline(seed).forEach(([x, y], i) => (i === 0 ? shape.moveTo(x * rx, y * rz) : shape.lineTo(x * rx, y * rz)));
  shape.closePath();
  const geometry = new ExtrudeGeometry(shape, {
    depth: thickness,
    bevelEnabled: true,
    bevelThickness: BEVEL,
    bevelSize: BEVEL,
    bevelSegments: 3,
    curveSegments: 1,
  });
  geometry.rotateX(-Math.PI / 2); // extrusion now points up
  geometry.translate(0, -(thickness + BEVEL), 0); // top face at y = 0
  const map = grassTexture(seed, top);
  const topMat = new MeshLambertMaterial({ color: map ? 0xffffff : top, map });
  const sideMat = new MeshLambertMaterial({ color: options.sideColor ?? D.sideColor });
  const body = new Mesh(geometry, [topMat, sideMat]);
  body.name = 'terrain-body';
  body.raycast = noRaycast;
  body.userData.decorative = true;
  group.add(body);

  if (options.tufts !== false) {
    const blade = new ConeGeometry(0.006, 0.022, 4);
    blade.translate(0, 0.011, 0);
    const mat = new MeshLambertMaterial({ color: 0xffffff });
    const tufts = new InstancedMesh(blade, mat, TUFT_COUNT);
    tufts.name = 'terrain-tufts';
    tufts.instanceMatrix.setUsage(DynamicDrawUsage);
    tufts.raycast = noRaycast;
    tufts.userData.decorative = true;
    const rand = rng(seed + 7);
    const m = new Matrix4();
    const q = new Quaternion();
    const c = new Color();
    for (let i = 0; i < TUFT_COUNT; i++) {
      // Biased to the rim so the middle (where objects stand) stays clear.
      const t = rand() * Math.PI * 2;
      const f = 0.78 + rand() * 0.14;
      const r = outlineRadius(t, seed) * f;
      const s = 0.8 + rand() * 0.9;
      m.compose(new Vector3(Math.cos(t) * r * rx, 0, Math.sin(t) * r * rz), q.setFromAxisAngle(new Vector3(0, 1, 0), rand() * 6), new Vector3(s, s, s));
      tufts.setMatrixAt(i, m);
      tufts.setColorAt(i, c.set(top).offsetHSL(0, 0.05, (rand() - 0.5) * 0.16));
    }
    group.add(tufts);
  }
  return group;
}

export function disposeTerrain(group: Group): void {
  group.traverse((o) => {
    const mesh = o as Mesh;
    if (!mesh.isMesh) return;
    (mesh.geometry as BufferGeometry).dispose();
    for (const m of ([] as Material[]).concat(mesh.material)) {
      (m as MeshLambertMaterial).map?.dispose();
      m.dispose();
    }
    (mesh as unknown as InstancedMesh).dispose?.();
  });
  group.removeFromParent();
}
