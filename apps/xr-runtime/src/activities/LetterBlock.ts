// LetterBlock: a soft, rounded toy block with a bold letter on its front and back faces, used by
// the Word Building activity.
//
// The body is a RoundedBoxGeometry (the rounded edges catch light like a bevel) in a pastel
// MeshStandardMaterial. The letter is a transparent canvas texture on two thin planes (front and
// back), so a block reads from either side. Geometry and letter textures/materials are shared by
// all blocks of a factory (one texture per distinct letter); each block owns only its body material
// and its ECS entity. `factory.dispose()` frees everything the factory created.
//
// Orientation: the front face looks toward +z, i.e. toward the child (stage-local z grows toward
// the child). A block at rest is upright with identity rotation.
import { OneHandGrabbable } from '@iwsdk/core';
import type { Entity } from '@iwsdk/core';
import {
  CanvasTexture,
  DoubleSide,
  Group,
  Mesh,
  MeshStandardMaterial,
  PlaneGeometry,
  SRGBColorSpace,
  type BufferGeometry,
} from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { EntityIdTag } from '../components/EntityIdTag';
import type { StageRoot, StageWorld } from '../stage/StageRoot';
import { defaultCanvasFactory, type CanvasFactory } from '../ui/canvasLabel';

/** Nominal edge length of the block's face in metres (about 9.5 cm: easy to see, pinch and line up). */
export const BLOCK_SIZE = 0.095;
/** Smallest block edge used when a long word has to fit the comfort zone (about 6 cm). */
export const MIN_BLOCK_SIZE = 0.06;
/** Depth and corner radius as fractions of the edge length (same shape at every size). */
const DEPTH_RATIO = 0.8;
const CORNER_RATIO = 0.2;
const FACE_RATIO = 0.86;
const LETTER_PX = 512;
const INK = '#1c2230';

/** Soft pastels; blocks cycle through them by index so neighbours differ. */
export const BLOCK_COLORS: readonly string[] = [
  '#ffb7c5', '#ffd3a1', '#fff2a8', '#c5efb0', '#a8e6f0', '#aecbff', '#cdbcff', '#ffc8ec',
];

export interface LetterBlock {
  readonly letter: string;
  /** Root group (stage-local position); this is what is grabbed, moved and tweened. */
  readonly group: Group;
  /** Registry-style id carried by InteractionSystem events. */
  readonly id: string;
  readonly entity: Entity;
  /** A soft emissive tint on the body (e.g. gentle red for a letter that does not fit); undefined clears it. */
  setTint(hex: number | undefined, intensity?: number): void;
  dispose(): void;
}

export interface LetterBlockFactoryOptions {
  world: StageWorld;
  mount: Pick<StageRoot, 'childOptions' | 'attachChild'>;
  /** Prefix that makes block ids unique across the scene, e.g. `wp-letter-<n>`. */
  idPrefix: string;
  createCanvas?: CanvasFactory;
  /** Block edge length in metres (default BLOCK_SIZE); depth, corners and letter face scale with it. */
  size?: number;
}

export interface LetterBlockFactory {
  create(letter: string, colorIndex: number): LetterBlock;
  dispose(): void;
}

function drawLetter(canvas: HTMLCanvasElement, letter: string): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `900 ${Math.round(canvas.height * 0.82)}px "Arial Rounded MT Bold", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`;
  const x = canvas.width / 2;
  const y = canvas.height * 0.54;
  // Thin white edge for separation from the pastel, then a thick dark ink letter on top.
  ctx.lineJoin = 'round';
  ctx.lineWidth = canvas.height * 0.06;
  ctx.strokeStyle = 'rgba(255,255,255,0.9)';
  ctx.strokeText(letter, x, y);
  ctx.fillStyle = INK;
  ctx.fillText(letter, x, y);
  // Extra stroke in the ink colour thickens the glyph.
  ctx.lineWidth = canvas.height * 0.025;
  ctx.strokeStyle = INK;
  ctx.strokeText(letter, x, y);
}

export function createLetterBlockFactory(options: LetterBlockFactoryOptions): LetterBlockFactory {
  const makeCanvas = options.createCanvas ?? defaultCanvasFactory;
  const size = options.size ?? BLOCK_SIZE;
  const depth = size * DEPTH_RATIO;
  const bodyGeometry: BufferGeometry = new RoundedBoxGeometry(size, size, depth, 4, size * CORNER_RATIO);
  const faceGeometry = new PlaneGeometry(size * FACE_RATIO, size * FACE_RATIO);
  const letters = new Map<string, { texture: CanvasTexture; material: MeshStandardMaterial } | null>();
  const live = new Set<LetterBlock>();
  let counter = 0;
  let disposed = false;

  function letterMaterial(letter: string): MeshStandardMaterial | undefined {
    const key = letter.toUpperCase();
    if (!letters.has(key)) {
      const canvas = makeCanvas(LETTER_PX, LETTER_PX);
      if (!canvas) {
        letters.set(key, null);
      } else {
        drawLetter(canvas, key);
        const texture = new CanvasTexture(canvas);
        texture.colorSpace = SRGBColorSpace;
        texture.anisotropy = 8;
        const material = new MeshStandardMaterial({
          map: texture,
          transparent: true,
          depthWrite: false,
          roughness: 0.6,
          metalness: 0,
          polygonOffset: true,
          polygonOffsetFactor: -2,
          side: DoubleSide,
        });
        letters.set(key, { texture, material });
      }
    }
    return letters.get(key)?.material;
  }

  return {
    create(letter, colorIndex) {
      if (disposed) throw new Error('LetterBlockFactory is disposed');
      const id = `${options.idPrefix}-${counter++}`;
      const bodyMaterial = new MeshStandardMaterial({
        color: BLOCK_COLORS[((colorIndex % BLOCK_COLORS.length) + BLOCK_COLORS.length) % BLOCK_COLORS.length],
        roughness: 0.55,
        metalness: 0,
      });
      const group = new Group();
      group.name = `wonderpages-letter-${letter}`;
      const body = new Mesh(bodyGeometry, bodyMaterial);
      group.add(body);
      const faceMaterial = letterMaterial(letter);
      if (faceMaterial) {
        const front = new Mesh(faceGeometry, faceMaterial);
        front.position.z = depth / 2 + 0.0006;
        const back = new Mesh(faceGeometry, faceMaterial);
        back.position.z = -(depth / 2 + 0.0006);
        back.rotation.y = Math.PI;
        group.add(front, back);
      }

      const entity = options.world.createTransformEntity(group, options.mount.childOptions());
      if (!group.parent) options.mount.attachChild(group);
      entity.addComponent(EntityIdTag, { value: id });
      entity.addComponent(OneHandGrabbable);

      let blockDisposed = false;
      const block: LetterBlock = {
        letter,
        group,
        id,
        entity,
        setTint(hex, intensity = 0.3) {
          if (blockDisposed) return;
          if (hex === undefined) {
            bodyMaterial.emissive.setHex(0x000000);
            bodyMaterial.emissiveIntensity = 0;
          } else {
            bodyMaterial.emissive.setHex(hex);
            bodyMaterial.emissiveIntensity = intensity;
          }
        },
        dispose() {
          if (blockDisposed) return;
          blockDisposed = true;
          live.delete(block);
          try {
            entity.destroy();
          } catch (err) {
            console.warn('[WonderPages] letter block destroy failed:', err instanceof Error ? err.message : String(err));
          }
          group.removeFromParent();
          bodyMaterial.dispose();
        },
      };
      live.add(block);
      return block;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const b of [...live]) b.dispose();
      bodyGeometry.dispose();
      faceGeometry.dispose();
      for (const entry of letters.values()) {
        entry?.material.dispose();
        entry?.texture.dispose();
      }
      letters.clear();
    },
  };
}
