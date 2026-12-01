// ColorMaterials: per-instance material handling for Color & Paint.
//
// For ONE instance object it deep-clones every mesh material and turns the clones into a neutral
// light look (no colour map, light grey; roughness, metalness, normal and other maps are kept, so
// geometry and shading survive). The shared GLB materials are never modified, and no other
// instance is touched. `tint` lerps the neutral clones toward a colour; `toNeutral` lerps back.
//
// `reveal` cross-fades to the original textured look: a transparent overlay mesh (same geometry,
// clones of the original materials) sits on each mesh and fades in over the tinted neutral clones;
// when it is opaque the real originals go back on the meshes, the overlay and the clones are
// disposed, and the promise resolves. `restore` does the same instantly at any moment (idempotent).
// Shared textures are never disposed: only the materials this class cloned are.
//
// Call `update(deltaSeconds)` every frame. With `reducedMotion`, every change is instant.
import { Color, Mesh, type Material, type MeshStandardMaterial, type Object3D } from 'three';

export const NEUTRAL_HEX = '#e9e9ee';

type Tintable = Material & { color?: Color; map?: unknown };

interface Part {
  mesh: Mesh;
  original: Material | Material[];
  neutrals: Material[];
  overlay?: Mesh;
  overlayMaterials?: Material[];
  overlayBase?: number[];
}

export interface ColorMaterials {
  /** Fades the neutral clones toward `hex` over `ms`. */
  tint(hex: string | number, ms?: number): void;
  /** Fades the neutral clones back to the neutral light grey. */
  toNeutral(ms?: number): void;
  /** Cross-fades to the original textured materials, then restores them. Resolves when done. */
  reveal(ms?: number): Promise<void>;
  /** Puts the original materials back at once and disposes every clone. Idempotent. */
  restore(): void;
  readonly restored: boolean;
  update(deltaSeconds: number): void;
}

export interface ColorMaterialsOptions {
  reducedMotion?: boolean;
}

function neutralOf(source: Material): Material {
  const m = source.clone() as MeshStandardMaterial;
  const anyM = m as unknown as Record<string, unknown>;
  if ('map' in anyM) anyM.map = null;
  if ('vertexColors' in anyM) anyM.vertexColors = false;
  if ('emissiveMap' in anyM) anyM.emissiveMap = null;
  if (m.color) m.color.set(NEUTRAL_HEX);
  m.needsUpdate = true; // the shader changes when the map goes away
  return m;
}

export function createColorMaterials(object: Object3D, options: ColorMaterialsOptions = {}): ColorMaterials {
  const parts: Part[] = [];
  const reduced = options.reducedMotion ?? false;
  let isRestored = false;

  object.traverse((node) => {
    const mesh = node as Mesh;
    if (!mesh.isMesh || (mesh as { isSkinnedMesh?: boolean }).isSkinnedMesh) return;
    const original = mesh.material;
    const list = Array.isArray(original) ? original : [original];
    const neutrals = list.map(neutralOf);
    mesh.material = Array.isArray(original) ? neutrals : neutrals[0]!;
    parts.push({ mesh, original, neutrals });
  });

  const colorTween = { from: new Color(NEUTRAL_HEX), to: new Color(NEUTRAL_HEX), elapsed: 0, duration: 0, active: false };
  const current = new Color(NEUTRAL_HEX);
  let revealing: { elapsed: number; duration: number; resolve: () => void } | undefined;

  const applyColor = (c: Color): void => {
    for (const p of parts) for (const m of p.neutrals as Tintable[]) m.color?.copy(c);
  };

  function startColor(target: Color, ms: number): void {
    if (isRestored || revealing) return;
    if (reduced || ms <= 0) {
      current.copy(target);
      colorTween.active = false;
      applyColor(current);
      return;
    }
    colorTween.from.copy(current);
    colorTween.to.copy(target);
    colorTween.elapsed = 0;
    colorTween.duration = ms / 1000;
    colorTween.active = true;
  }

  function finishReveal(): void {
    const r = revealing;
    revealing = undefined;
    restore();
    r?.resolve();
  }

  function restore(): void {
    if (isRestored) return;
    isRestored = true;
    colorTween.active = false;
    for (const p of parts) {
      p.mesh.material = p.original;
      for (const m of p.neutrals) m.dispose();
      if (p.overlay) {
        p.overlay.removeFromParent();
        for (const m of p.overlayMaterials ?? []) m.dispose();
        p.overlay = undefined;
        p.overlayMaterials = undefined;
      }
      p.neutrals = [];
    }
    if (revealing) {
      const r = revealing;
      revealing = undefined;
      r.resolve();
    }
  }

  return {
    get restored() {
      return isRestored;
    },
    tint(hex, ms = 300) {
      startColor(new Color(hex), ms);
    },
    toNeutral(ms = 450) {
      startColor(new Color(NEUTRAL_HEX), ms);
    },
    reveal(ms = 700) {
      if (isRestored || revealing) return Promise.resolve();
      if (reduced || ms <= 0) {
        restore();
        return Promise.resolve();
      }
      // Overlay: clones of the original materials, transparent, sitting exactly on each mesh.
      for (const p of parts) {
        const list = Array.isArray(p.original) ? p.original : [p.original];
        const clones = list.map((m) => {
          const c = m.clone();
          c.userData = { ...c.userData, wpOpacity: m.opacity };
          c.transparent = true;
          c.opacity = 0;
          c.depthWrite = false;
          c.polygonOffset = true;
          c.polygonOffsetFactor = -1;
          return c;
        });
        const overlay = new Mesh(p.mesh.geometry, Array.isArray(p.original) ? clones : clones[0]!);
        overlay.name = 'wonderpages-color-reveal';
        overlay.renderOrder = p.mesh.renderOrder + 1;
        p.mesh.add(overlay);
        p.overlay = overlay;
        p.overlayMaterials = clones;
      }
      colorTween.active = false;
      return new Promise<void>((resolve) => {
        revealing = { elapsed: 0, duration: ms / 1000, resolve };
      });
    },
    restore,
    update(delta) {
      if (isRestored) return;
      const dt = Math.max(0, delta);
      if (revealing) {
        revealing.elapsed += dt;
        const t = Math.min(1, revealing.elapsed / revealing.duration);
        const eased = t * t * (3 - 2 * t);
        for (const p of parts) {
          for (const m of p.overlayMaterials ?? []) {
            m.opacity = ((m.userData as { wpOpacity?: number }).wpOpacity ?? 1) * eased;
          }
        }
        if (t >= 1) finishReveal();
        return;
      }
      if (colorTween.active) {
        colorTween.elapsed += dt;
        const t = Math.min(1, colorTween.elapsed / colorTween.duration);
        const eased = 1 - Math.pow(1 - t, 3);
        current.copy(colorTween.from).lerp(colorTween.to, eased);
        applyColor(current);
        if (t >= 1) colorTween.active = false;
      }
    },
  };
}
