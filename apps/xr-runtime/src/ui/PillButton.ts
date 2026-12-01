// A poke-driven pill button: a canvas-textured plane that is an ECS entity tagged with an id
// outside the EntityRegistry. Pokes reach it through the InteractionSystem `onInteraction` stream.
import { PokeInteractable } from '@iwsdk/core';
import type { Entity } from '@iwsdk/core';
import { Mesh, MeshBasicMaterial, PlaneGeometry, type BufferGeometry } from 'three';
import { EntityIdTag } from '../components/EntityIdTag';
import type { StageRoot, StageWorld } from '../stage/StageRoot';
import { createCanvasLabel, defaultCanvasFactory, type CanvasFactory, type CanvasLabel } from './canvasLabel';
import { onInteraction, onInteractionEnd } from '../systems/InteractionSystem';
import { drawPill, type PillOptions } from './glyphs';

/** Background while a finger presses the button. */
export const PRESSED_FILL = '#23262b';

/** Canvas pixels per metre; 1900 keeps small text crisp at arm's length on Quest. */
export const PILL_PIXELS_PER_METER = 1900;

export interface PillButtonOptions {
  world: StageWorld;
  /**
   * What the button is parented to, in both the ECS and the scene graph. A plain Object3D will not
   * do: IWSDK's TransformSystem re-parents any entity whose parent is not an entity's object.
   */
  mount: Pick<StageRoot, 'childOptions' | 'attachChild'>;
  id: string;
  widthMeters: number;
  heightMeters: number;
  face: PillOptions;
  createCanvas?: CanvasFactory;
}

export interface PillButton {
  readonly id: string;
  readonly mesh: Mesh;
  readonly entity: Entity;
  /** Redraws the face (only call on change). */
  setFace(face: PillOptions): void;
  /** Hides the button and makes it untouchable (it stops being a PokeInteractable), or restores it. */
  setVisible(visible: boolean): void;
  readonly visible: boolean;
  dispose(): void;
}

export function createPillButton(options: PillButtonOptions): PillButton {
  const { world, mount, id, widthMeters, heightMeters } = options;
  const pxW = Math.round(widthMeters * PILL_PIXELS_PER_METER);
  const pxH = Math.round(heightMeters * PILL_PIXELS_PER_METER);
  const label: CanvasLabel = createCanvasLabel(pxW, pxH, options.createCanvas ?? defaultCanvasFactory);
  let currentFace = options.face;
  let pressed = false;
  const draw = (face: PillOptions): void => label.redraw((ctx, w, h) => drawPill(ctx, w, h, face));
  /** A disabled (dimmed) face keeps its look while pressed. */
  const shownFace = (): PillOptions =>
    pressed && (currentFace.alpha ?? 1) >= 1 ? { ...currentFace, fill: PRESSED_FILL } : currentFace;
  draw(shownFace());

  const geometry: BufferGeometry = new PlaneGeometry(widthMeters, heightMeters);
  const material = new MeshBasicMaterial({
    transparent: true,
    toneMapped: false,
    depthWrite: false,
    ...(label.texture ? { map: label.texture } : { color: options.face.fill }),
  });
  const mesh = new Mesh(geometry, material);
  mesh.name = `wonderpages-button-${id}`;

  const entity = world.createTransformEntity(mesh, mount.childOptions());
  if (!mesh.parent) mount.attachChild(mesh);
  entity.addComponent(EntityIdTag, { value: id });
  entity.addComponent(PokeInteractable);

  // Redraw only when the pressed state actually changes.
  const setPressed = (next: boolean): void => {
    if (next === pressed) return;
    pressed = next;
    draw(shownFace());
  };
  const offStart = onInteraction((e) => {
    if (e.type === 'poke' && e.entityId === id) setPressed(true);
  });
  const offEnd = onInteractionEnd((e) => {
    if (e.type === 'poke' && e.entityId === id) setPressed(false);
  });

  let disposed = false;
  let visible = true;
  return {
    id,
    mesh,
    entity,
    get visible() {
      return visible;
    },
    setFace(face) {
      currentFace = face;
      draw(shownFace());
    },
    setVisible(next) {
      if (disposed || next === visible) return;
      visible = next;
      mesh.visible = next;
      try {
        if (next) entity.addComponent(PokeInteractable);
        else {
          entity.removeComponent(PokeInteractable);
          setPressed(false);
        }
      } catch (err) {
        console.warn('[WonderPages] button visibility failed:', err instanceof Error ? err.message : String(err));
      }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      offStart();
      offEnd();
      try {
        entity.destroy();
      } catch (err) {
        console.warn('[WonderPages] button destroy failed:', err instanceof Error ? err.message : String(err));
      }
      mesh.removeFromParent();
      geometry.dispose();
      material.dispose();
      label.dispose();
    },
  };
}
