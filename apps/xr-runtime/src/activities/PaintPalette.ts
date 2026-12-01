// PaintPalette: the procedural painter's palette, paintbrush and paint burst of Color & Paint.
//
// Palette: an artist-palette board (a rounded, kidney-like ellipse with a thumb hole, cream wood,
// soft bevel) hangs in the activity panel's frame below the button rows, tilted toward the child.
// Each option is a slightly domed, glossy paint blob in its palette colour, in the plan's order,
// with no text (the colour name lives in `userData.accessibleName`). Every blob is its own poke
// entity (`<prefix><index>`). The selected blob lifts, wears a white ring and pulses gently.
//
// Paintbrush: a small procedural brush (wooden handle, metal ferrule, tapered bristle tip in the
// selected colour) that is parented to an index-fingertip space and angled like a pen held in the
// hand: the tip sits at the fingertip, the handle trails back and up. WebXR joint spaces look
// along -z, so the handle points to +z and +y. Every mesh is non-raycastable: it never blocks pokes.
//
// PaintBurst: a short spray of droplets and a ripple ring where the brush touches the model.
//
// Everything is procedural Three.js; `dispose()` frees all geometry, materials and entities.
import { PokeInteractable } from '@iwsdk/core';
import type { Entity } from '@iwsdk/core';
import { PALETTE_HEX, type PaletteColor } from '@wonderpages/xr-behaviors';
import {
  Color,
  ConeGeometry,
  CylinderGeometry,
  ExtrudeGeometry,
  Group,
  Mesh,
  MeshBasicMaterial,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  Object3D,
  Path,
  RingGeometry,
  Shape,
  SphereGeometry,
  Vector3,
  type BufferGeometry,
  type Material,
} from 'three';
import { EntityIdTag } from '../components/EntityIdTag';
import type { StageRoot, StageWorld } from '../stage/StageRoot';

export const BLOB_ID_PREFIX = 'wp-paint-';

const noRaycast = (object: Object3D): void => {
  object.traverse((n) => {
    n.raycast = () => {};
  });
};

const titleCase = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

// --- Palette -----------------------------------------------------------------------------------------

const BOARD_A = 0.28; // half width
const BOARD_B = 0.115; // half height
const BOARD_DEPTH = 0.012;
const BOARD_BEVEL = 0.004;
const BLOB_MAX_RADIUS = 0.028;
const BLOB_SPACING = 0.072;
const BLOB_AREA_CENTER_X = 0.045; // right of the thumb hole
const BLOB_AREA_WIDTH = 0.33;
const LIFT = 0.012;
const BASE_Z = BOARD_DEPTH + BOARD_BEVEL;
/** Extra lean (radians, negative = faces more upward) so the board reads from above. */
const BOARD_TILT = -0.3;

export interface PaintPaletteOptions {
  world: StageWorld;
  /** The activity panel's mount: the palette tilts with the panel. */
  mount: Pick<StageRoot, 'childOptions' | 'attachChild'>;
  colors: readonly PaletteColor[];
  /** Local y (panel frame) of the board's centre. */
  centerY: number;
  reducedMotion?: boolean;
}

export interface PaintPalette {
  readonly root: Group;
  readonly blobIds: readonly string[];
  indexOfId(id: string): number;
  /** World position of a blob (used to decide which hand poked it). */
  blobWorldPosition(index: number): Vector3;
  /** Selects one blob (lift, ring, pulse); undefined clears the selection. */
  select(index: number | undefined): void;
  update(deltaSeconds: number): void;
  dispose(): void;
}

function boardGeometry(): ExtrudeGeometry {
  const shape = new Shape();
  shape.absellipse(0, 0, BOARD_A, BOARD_B, 0, Math.PI * 2, false, 0);
  const thumb = new Path();
  thumb.absarc(-0.2, -0.032, 0.024, 0, Math.PI * 2, true);
  shape.holes.push(thumb);
  return new ExtrudeGeometry(shape, {
    depth: BOARD_DEPTH,
    bevelEnabled: true,
    bevelThickness: BOARD_BEVEL,
    bevelSize: 0.005,
    bevelSegments: 3,
    curveSegments: 40,
  });
}

interface Blob {
  group: Group;
  entity: Entity;
  ring: Mesh;
  material: MeshPhysicalMaterial;
  baseScale: number;
}

export function createPaintPalette(options: PaintPaletteOptions): PaintPalette {
  const { world, mount, colors } = options;
  const root = new Group();
  root.name = 'wonderpages-paint-palette';
  root.position.set(0, options.centerY, 0.05);
  root.rotation.x = BOARD_TILT;

  const rootEntity = world.createTransformEntity(root, mount.childOptions());
  if (!root.parent) mount.attachChild(root);

  const geometries: BufferGeometry[] = [];
  const materials: Material[] = [];

  const board = new Mesh(
    boardGeometry(),
    new MeshStandardMaterial({ color: 0xe9cfa6, roughness: 0.62, metalness: 0 }),
  );
  board.name = 'wonderpages-paint-board';
  geometries.push(board.geometry);
  materials.push(board.material as Material);
  root.add(board);

  // Blob layout: one gentle arc of up to 5, otherwise two rows.
  const n = colors.length;
  const perRow = n <= 5 ? Math.max(1, n) : Math.ceil(n / 2);
  const rows = Math.ceil(n / perRow);
  const spacing = perRow > 1 ? Math.min(BLOB_SPACING, BLOB_AREA_WIDTH / (perRow - 1)) : 0;
  const radius = perRow > 1 ? Math.min(BLOB_MAX_RADIUS, spacing * 0.42) : BLOB_MAX_RADIUS;

  const domeGeometry = new SphereGeometry(radius, 28, 14, 0, Math.PI * 2, 0, Math.PI / 2);
  domeGeometry.rotateX(Math.PI / 2); // dome axis +y -> +z (out of the board)
  domeGeometry.scale(1, 1, 0.45);
  const ringGeometry = new RingGeometry(radius * 1.14, radius * 1.34, 48);
  geometries.push(domeGeometry, ringGeometry);

  const blobs: Blob[] = colors.map((color, i) => {
    const row = Math.floor(i / perRow);
    const inRow = Math.min(perRow, n - row * perRow);
    const j = i - row * perRow;
    const u = inRow > 1 ? (j - (inRow - 1) / 2) / ((inRow - 1) / 2) : 0;
    const x = BLOB_AREA_CENTER_X + (j - (inRow - 1) / 2) * spacing;
    const y = ((rows - 1) / 2 - row) * 0.08 + 0.01 + 0.012 * (1 - u * u);

    const material = new MeshPhysicalMaterial({
      color: new Color(PALETTE_HEX[color]),
      roughness: 0.2,
      metalness: 0,
      clearcoat: 1,
      clearcoatRoughness: 0.12,
    });
    materials.push(material);
    const group = new Group();
    group.name = `wonderpages-paint-blob-${color}`;
    group.userData.accessibleName = `${titleCase(color)} paint`;
    group.position.set(x, y, BASE_Z);
    group.add(new Mesh(domeGeometry, material));
    const ringMaterial = new MeshBasicMaterial({ color: 0xffffff, toneMapped: false });
    materials.push(ringMaterial);
    const ring = new Mesh(ringGeometry, ringMaterial);
    ring.position.z = 0.002;
    ring.visible = false;
    group.add(ring);
    ring.raycast = () => {}; // decoration: the blob itself stays the poke target

    const entity = world.createTransformEntity(group, { parent: rootEntity });
    if (!group.parent) root.add(group);
    entity.addComponent(EntityIdTag, { value: `${BLOB_ID_PREFIX}${i}` });
    entity.addComponent(PokeInteractable);
    return { group, entity, ring, material, baseScale: 1 };
  });

  let selected: number | undefined;
  let time = 0;
  let disposed = false;

  const apply = (): void => {
    blobs.forEach((b, i) => {
      const on = i === selected;
      b.ring.visible = on;
      b.group.position.z = BASE_Z + (on ? LIFT : 0);
      b.group.scale.setScalar(1);
    });
  };

  return {
    root,
    blobIds: blobs.map((_, i) => `${BLOB_ID_PREFIX}${i}`),
    indexOfId: (id) => (id.startsWith(BLOB_ID_PREFIX) ? Number(id.slice(BLOB_ID_PREFIX.length)) : -1),
    blobWorldPosition(index) {
      const target = blobs[index]?.group ?? root;
      return target.getWorldPosition(new Vector3());
    },
    select(index) {
      selected = index !== undefined && blobs[index] ? index : undefined;
      time = 0;
      apply();
    },
    update(delta) {
      if (disposed || selected === undefined || options.reducedMotion) return;
      time += Math.max(0, delta);
      const b = blobs[selected];
      if (!b) return;
      b.group.scale.setScalar(1 + 0.05 * Math.sin(time * 4.2));
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const b of blobs) {
        try {
          b.entity.destroy();
        } catch (err) {
          console.warn('[WonderPages] paint blob destroy failed:', err instanceof Error ? err.message : String(err));
        }
        b.group.removeFromParent();
      }
      blobs.length = 0;
      try {
        rootEntity.destroy();
      } catch (err) {
        console.warn('[WonderPages] paint palette destroy failed:', err instanceof Error ? err.message : String(err));
      }
      root.removeFromParent();
      for (const g of geometries) g.dispose();
      for (const m of materials) m.dispose();
    },
  };
}

// --- Brush --------------------------------------------------------------------------------------------

const BRISTLE_LENGTH = 0.024;
const FERRULE_LENGTH = 0.016;
const HANDLE_LENGTH = 0.07;
/** Direction (in the fingertip space) the handle trails: back toward the wrist and a little up. */
const HANDLE_DIRECTION = new Vector3(0, 0.5, 0.86).normalize();

export interface PaintBrush {
  readonly group: Group;
  setColor(hex: string | number): void;
  /** World position of the bristle tip. */
  tipWorldPosition(): Vector3;
  /** Parents the brush to a fingertip space object (moves it from any previous one). */
  attach(parent: Object3D): void;
  detach(): void;
  dispose(): void;
}

export function createPaintBrush(): PaintBrush {
  const group = new Group();
  group.name = 'wonderpages-paint-brush';

  const bristleGeometry = new ConeGeometry(0.0062, BRISTLE_LENGTH, 20);
  bristleGeometry.rotateX(Math.PI); // apex to -y
  bristleGeometry.translate(0, BRISTLE_LENGTH / 2, 0); // apex at the origin (the fingertip)
  const bristleMaterial = new MeshStandardMaterial({ color: 0xffffff, roughness: 0.55, metalness: 0 });
  const bristle = new Mesh(bristleGeometry, bristleMaterial);

  const ferruleGeometry = new CylinderGeometry(0.0058, 0.0066, FERRULE_LENGTH, 20);
  ferruleGeometry.translate(0, BRISTLE_LENGTH + FERRULE_LENGTH / 2, 0);
  const ferruleMaterial = new MeshStandardMaterial({ color: 0xcdd2da, roughness: 0.3, metalness: 0.9 });
  const ferrule = new Mesh(ferruleGeometry, ferruleMaterial);

  const handleGeometry = new CylinderGeometry(0.0044, 0.0062, HANDLE_LENGTH, 20);
  handleGeometry.translate(0, BRISTLE_LENGTH + FERRULE_LENGTH + HANDLE_LENGTH / 2, 0);
  const handleMaterial = new MeshStandardMaterial({ color: 0xb9814a, roughness: 0.6, metalness: 0 });
  const handle = new Mesh(handleGeometry, handleMaterial);

  const body = new Group();
  body.add(bristle, ferrule, handle);
  body.quaternion.setFromUnitVectors(new Vector3(0, 1, 0), HANDLE_DIRECTION);
  group.add(body);
  group.position.set(0, 0, -0.004); // the tip sits just beyond the fingertip pad
  noRaycast(group);

  let disposed = false;
  return {
    group,
    setColor(hex) {
      bristleMaterial.color.set(hex);
    },
    tipWorldPosition: () => group.getWorldPosition(new Vector3()),
    attach(parent) {
      if (group.parent !== parent) parent.add(group);
    },
    detach() {
      group.removeFromParent();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      group.removeFromParent();
      for (const g of [bristleGeometry, ferruleGeometry, handleGeometry]) g.dispose();
      for (const m of [bristleMaterial, ferruleMaterial, handleMaterial]) m.dispose();
    },
  };
}

// --- Burst --------------------------------------------------------------------------------------------

const DROPLETS = 10;
const BURST_SECONDS = 0.7;
const GRAVITY = 1.6;

interface Droplet {
  mesh: Mesh;
  velocity: Vector3;
}

interface Burst {
  droplets: Droplet[];
  ripple: Mesh;
  material: MeshBasicMaterial;
  rippleMaterial: MeshBasicMaterial;
  age: number;
}

export interface PaintBurst {
  /** Sprays droplets and a ripple at a position in `parent`'s frame. */
  spawn(position: Vector3, hex: string | number): void;
  update(deltaSeconds: number): void;
  dispose(): void;
}

export function createPaintBurst(parent: Object3D): PaintBurst {
  const dropGeometry = new SphereGeometry(0.0065, 10, 8);
  const rippleGeometry = new RingGeometry(0.012, 0.018, 36);
  rippleGeometry.rotateX(-Math.PI / 2); // lies flat
  const bursts: Burst[] = [];
  let disposed = false;

  function end(burst: Burst): void {
    for (const d of burst.droplets) d.mesh.removeFromParent();
    burst.ripple.removeFromParent();
    burst.material.dispose();
    burst.rippleMaterial.dispose();
  }

  return {
    spawn(position, hex) {
      if (disposed) return;
      const material = new MeshBasicMaterial({ color: hex, transparent: true, toneMapped: false });
      const rippleMaterial = new MeshBasicMaterial({
        color: hex,
        transparent: true,
        opacity: 0.7,
        depthWrite: false,
        toneMapped: false,
      });
      const droplets: Droplet[] = [];
      for (let i = 0; i < DROPLETS; i++) {
        const angle = (i / DROPLETS) * Math.PI * 2 + Math.random() * 0.5;
        const speed = 0.22 + Math.random() * 0.2;
        const mesh = new Mesh(dropGeometry, material);
        mesh.position.copy(position);
        mesh.raycast = () => {};
        parent.add(mesh);
        droplets.push({
          mesh,
          velocity: new Vector3(Math.cos(angle) * speed, 0.35 + Math.random() * 0.3, Math.sin(angle) * speed),
        });
      }
      const ripple = new Mesh(rippleGeometry, rippleMaterial);
      ripple.position.copy(position);
      ripple.raycast = () => {};
      parent.add(ripple);
      bursts.push({ droplets, ripple, material, rippleMaterial, age: 0 });
    },
    update(delta) {
      if (bursts.length === 0) return;
      const dt = Math.max(0, delta);
      for (let i = bursts.length - 1; i >= 0; i--) {
        const b = bursts[i]!;
        b.age += dt;
        const t = Math.min(1, b.age / BURST_SECONDS);
        for (const d of b.droplets) {
          d.velocity.y -= GRAVITY * dt;
          d.mesh.position.addScaledVector(d.velocity, dt);
          d.mesh.scale.setScalar(Math.max(0.01, 1 - t * t));
        }
        b.ripple.scale.setScalar(1 + 3.2 * t);
        b.rippleMaterial.opacity = 0.7 * (1 - t);
        if (t >= 1) {
          end(b);
          bursts.splice(i, 1);
        }
      }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const b of bursts.splice(0)) end(b);
      dropGeometry.dispose();
      rippleGeometry.dispose();
    },
  };
}
