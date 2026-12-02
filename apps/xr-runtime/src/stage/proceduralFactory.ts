// Builds simple Three.js objects from `procedural:<shape>?color=<hex>` URLs
// (the asset manifest's way of saying "no Meshy model"). No network access.
import {
  Box3,
  BoxGeometry,
  Color,
  ConeGeometry,
  CylinderGeometry,
  DodecahedronGeometry,
  ExtrudeGeometry,
  Group,
  LatheGeometry,
  Mesh,
  MeshStandardMaterial,
  Path,
  Shape,
  SphereGeometry,
  Vector2,
  Vector3,
  type BufferGeometry,
  type Object3D,
} from 'three';
import { PROCEDURAL_SHAPES } from '@wonderpages/generation-engine/browser';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';

export const PROCEDURAL_PREFIX = 'procedural:';
export const DEFAULT_PROCEDURAL_COLOR = 0xb0b8c4;

export function isProceduralUrl(url: string): boolean {
  return url.startsWith(PROCEDURAL_PREFIX);
}

export interface ProceduralSpec {
  shape: string;
  color: number;
}

/** Parses a procedural URL. Returns null when it is not one. Unknown values fall back to defaults. */
export function parseProceduralUrl(url: string): ProceduralSpec | null {
  if (!isProceduralUrl(url)) return null;
  const rest = url.slice(PROCEDURAL_PREFIX.length);
  const q = rest.indexOf('?');
  const shape = (q === -1 ? rest : rest.slice(0, q)).trim().toLowerCase();
  let color = DEFAULT_PROCEDURAL_COLOR;
  if (q !== -1) {
    const raw = new URLSearchParams(rest.slice(q + 1)).get('color');
    const hex = raw?.trim().replace(/^#/, '');
    if (hex && /^[0-9a-fA-F]{6}$/.test(hex)) color = parseInt(hex, 16);
    else if (hex && /^[0-9a-fA-F]{3}$/.test(hex)) {
      color = parseInt(hex.replace(/./g, (c) => c + c), 16);
    }
  }
  return { shape, color };
}

const EXTRUDE = { depth: 0.16, bevelEnabled: true, bevelSize: 0.025, bevelThickness: 0.025, bevelSegments: 2, curveSegments: 14 };

function extruded(shape: Shape): BufferGeometry {
  return new ExtrudeGeometry(shape, EXTRUDE);
}

function crescentGeometry(): BufferGeometry {
  // Outer disc (R 0.5) minus an offset inner disc (r 0.42 at x 0.2); intersections precomputed.
  const s = new Shape();
  s.absarc(0, 0, 0.5, 0.967, Math.PI * 2 - 0.967, false);
  s.absarc(0.2, 0, 0.42, Math.PI * 2 - 1.37, 1.37, true);
  return extruded(s);
}

function starGeometry(): BufferGeometry {
  const s = new Shape();
  for (let i = 0; i < 10; i++) {
    const r = i % 2 === 0 ? 0.5 : 0.23;
    const a = Math.PI / 2 + (i * Math.PI) / 5;
    if (i === 0) s.moveTo(Math.cos(a) * r, Math.sin(a) * r);
    else s.lineTo(Math.cos(a) * r, Math.sin(a) * r);
  }
  s.closePath();
  return extruded(s);
}

function leafGeometry(): BufferGeometry {
  const s = new Shape();
  s.moveTo(0, -0.5);
  s.quadraticCurveTo(0.45, -0.1, 0, 0.5);
  s.quadraticCurveTo(-0.45, -0.1, 0, -0.5);
  return new ExtrudeGeometry(s, { ...EXTRUDE, depth: 0.04, bevelSize: 0.015, bevelThickness: 0.015 });
}

function archGeometry(): BufferGeometry {
  const s = new Shape();
  s.moveTo(-0.5, -0.5);
  s.lineTo(0.5, -0.5);
  s.lineTo(0.5, 0);
  s.absarc(0, 0, 0.5, 0, Math.PI, false);
  s.lineTo(-0.5, -0.5);
  const hole = new Path();
  hole.moveTo(-0.24, -0.5);
  hole.lineTo(-0.24, -0.05);
  hole.absarc(0, -0.05, 0.24, Math.PI, 0, true);
  hole.lineTo(0.24, -0.5);
  hole.lineTo(-0.24, -0.5);
  s.holes.push(hole);
  return new ExtrudeGeometry(s, { ...EXTRUDE, depth: 0.3 });
}

function eggGeometry(): BufferGeometry {
  const pts: Vector2[] = [];
  for (let i = 0; i <= 16; i++) {
    const t = (i / 16) * Math.PI; // 0 = bottom, PI = top
    const y = -Math.cos(t) * 0.5;
    const r = Math.sin(t) * 0.38 * (1 - 0.18 * Math.sin(t) * (y + 0.5));
    pts.push(new Vector2(Math.max(r, 0.0001), y));
  }
  return new LatheGeometry(pts, 24);
}

/** Geometry parts (each a unit-ish shape) for one token. Unknown tokens give a rounded box. */
function partsFor(token: string): BufferGeometry[] {
  switch (token) {
    case 'sphere':
      return [new SphereGeometry(0.5, 24, 16)];
    case 'box':
      return [new BoxGeometry(1, 1, 1)];
    case 'cone':
      return [new ConeGeometry(0.5, 1, 24)];
    case 'cylinder':
      return [new CylinderGeometry(0.5, 0.5, 1, 24)];
    case 'crescent':
      return [crescentGeometry()];
    case 'star':
      return [starGeometry()];
    case 'egg':
      return [eggGeometry()];
    case 'leaf':
      return [leafGeometry()];
    case 'arch':
      return [archGeometry()];
    case 'rock':
      return [new DodecahedronGeometry(0.5, 0).scale(1.1, 0.75, 0.9)];
    case 'stem': {
      const leaf = leafGeometry().scale(0.4, 0.4, 0.4).rotateZ(-0.9).translate(0.2, 0.15, 0);
      return [new CylinderGeometry(0.03, 0.045, 1, 10), leaf];
    }
    case 'twig': {
      const branch = (x: number, y: number, len: number, rot: number) =>
        new CylinderGeometry(0.025, 0.035, len, 8).rotateZ(rot).translate(x, y, 0);
      return [new CylinderGeometry(0.035, 0.05, 1, 8).rotateZ(0.25), branch(0.1, 0.1, 0.4, -0.7), branch(-0.05, -0.15, 0.3, 0.9)];
    }
    default:
      return [new RoundedBoxGeometry(1, 1, 1, 3, 0.12)];
  }
}

/**
 * Every token the factory draws as a dedicated shape (anything else becomes a rounded box). The list
 * lives in `@wonderpages/shared` (`PROCEDURAL_SHAPES`) so the planner and the runtime agree.
 */
export const PROCEDURAL_SHAPE_TOKENS = PROCEDURAL_SHAPES;
export const KNOWN_SHAPES = PROCEDURAL_SHAPE_TOKENS;

// Per-index cluster layout for `a+b+c`: first part is the hero, the rest orbit it, smaller.
const CLUSTER: ReadonlyArray<{ x: number; y: number; z: number; s: number }> = [
  { x: 0, y: 0, z: 0, s: 1 },
  { x: 0.7, y: 0.3, z: 0.05, s: 0.5 },
  { x: -0.65, y: -0.2, z: 0.05, s: 0.4 },
  { x: 0.25, y: -0.6, z: 0.05, s: 0.35 },
  { x: -0.3, y: 0.65, z: 0.05, s: 0.3 },
];

/** Moves/scales geometries so their joint box is centred with height 1. */
function normalizeUnitHeight(geoms: BufferGeometry[]): void {
  const box = new Box3();
  for (const g of geoms) {
    g.computeBoundingBox();
    if (g.boundingBox) box.union(g.boundingBox);
  }
  const h = box.max.y - box.min.y;
  if (!(h > 0) || !Number.isFinite(h)) return;
  const c = box.getCenter(new Vector3());
  for (const g of geoms) g.translate(-c.x, -c.y, -c.z).scale(1 / h, 1 / h, 1 / h);
}

/** Optional `colors=a,b,c` list of hex colours (invalid entries are skipped). */
function parseColorList(url: string): number[] {
  const q = url.indexOf('?');
  if (q === -1) return [];
  const raw = new URLSearchParams(url.slice(q + 1)).get('colors');
  if (!raw) return [];
  const out: number[] = [];
  for (const item of raw.split(',')) {
    const hex = item.trim().replace(/^#/, '');
    if (/^[0-9a-fA-F]{6}$/.test(hex)) out.push(parseInt(hex, 16));
    else if (/^[0-9a-fA-F]{3}$/.test(hex)) out.push(parseInt(hex.replace(/./g, (c) => c + c), 16));
  }
  return out;
}

/** Soft complementary tint of the main colour for non-hero parts. */
function tintFor(main: number, index: number): number {
  const hsl = { h: 0, s: 0, l: 0 };
  new Color(main).getHSL(hsl);
  const shift = index % 2 === 1 ? 0.5 : 0.08;
  return new Color().setHSL((hsl.h + shift) % 1, Math.min(hsl.s, 0.6), Math.min(0.8, hsl.l * 0.5 + 0.45)).getHex();
}

function material(color: number): MeshStandardMaterial {
  return new MeshStandardMaterial({ color, roughness: 0.5, metalness: 0.05 });
}

/**
 * A Mesh (single shape) or Group of Meshes (`a+b+c`) for a procedural URL, or
 * null if the URL is not procedural. The result is baked to a unit-height,
 * centred bounding box so callers can scale it with fitToHeight. Never throws.
 */
export function buildProceduralObject(url: string): Object3D | null {
  const spec = parseProceduralUrl(url);
  if (!spec) return null;
  const tokens = spec.shape.split('+').map((t) => t.trim()).filter(Boolean);
  if (tokens.length === 0) tokens.push('');
  const colors = parseColorList(url);

  const meshes: Mesh[] = [];
  const geoms: BufferGeometry[] = [];
  tokens.slice(0, CLUSTER.length).forEach((token, i) => {
    const parts = partsFor(token);
    if (tokens.length > 1) {
      normalizeUnitHeight(parts);
      const slot = CLUSTER[i]!;
      for (const g of parts) g.scale(slot.s, slot.s, slot.s).translate(slot.x, slot.y, slot.z);
    }
    const color = colors[i] ?? (i === 0 ? spec.color : tintFor(spec.color, i));
    const mat = material(color);
    for (const g of parts) {
      geoms.push(g);
      meshes.push(new Mesh(g, mat));
    }
  });
  normalizeUnitHeight(geoms);

  if (meshes.length === 1) {
    meshes[0]!.name = `procedural-${tokens[0] || 'shape'}`;
    return meshes[0]!;
  }
  const group = new Group();
  group.name = `procedural-${tokens.join('+')}`;
  group.add(...meshes);
  return group;
}

/** Disposes geometry and material of an object built by `buildProceduralObject`. */
export function disposeProceduralObject(object: Object3D): void {
  object.traverse((o) => {
    if (o instanceof Mesh) {
      o.geometry.dispose();
      (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => m.dispose()); // shared mats: dispose is idempotent
    }
  });
}
