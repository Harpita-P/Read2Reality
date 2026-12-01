// Builds simple Three.js objects from `procedural:<shape>?color=<hex>` URLs
// (the asset manifest's way of saying "no Meshy model"). No network access.
import {
  BoxGeometry,
  ConeGeometry,
  CylinderGeometry,
  Mesh,
  MeshStandardMaterial,
  SphereGeometry,
  type BufferGeometry,
  type Object3D,
} from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';

export const PROCEDURAL_PREFIX = 'procedural:';
export const DEFAULT_PROCEDURAL_COLOR = 0xb0b8c4;
export const KNOWN_SHAPES = ['sphere', 'box', 'cone', 'cylinder'] as const;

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

// Unit-height shapes (1 m tall); callers scale them with fitToHeight.
function geometryFor(shape: string): BufferGeometry {
  switch (shape) {
    case 'sphere':
      return new SphereGeometry(0.5, 24, 16);
    case 'box':
      return new BoxGeometry(1, 1, 1);
    case 'cone':
      return new ConeGeometry(0.5, 1, 24);
    case 'cylinder':
      return new CylinderGeometry(0.5, 0.5, 1, 24);
    default:
      return new RoundedBoxGeometry(1, 1, 1, 3, 0.12);
  }
}

/** A Mesh for a procedural URL, or null if the URL is not procedural. */
export function buildProceduralObject(url: string): Object3D | null {
  const spec = parseProceduralUrl(url);
  if (!spec) return null;
  const mesh = new Mesh(geometryFor(spec.shape), new MeshStandardMaterial({ color: spec.color }));
  mesh.name = `procedural-${spec.shape || 'shape'}`;
  return mesh;
}

/** Disposes geometry and material of an object built by `buildProceduralObject`. */
export function disposeProceduralObject(object: Object3D): void {
  object.traverse((o) => {
    if (o instanceof Mesh) {
      o.geometry.dispose();
      (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => m.dispose());
    }
  });
}
