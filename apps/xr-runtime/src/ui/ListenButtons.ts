// ListenButtons: a small floating "Listen" button beside each model that has a sound.
//
// Which model owns which sound is decided by the caller from the plan (see `associateSounds` in
// xr-behaviors); this module only renders and follows. Each frame a button is placed just above
// its model's world bounding box and turned to face the head. It is not parented to the model, so
// grabbing and rotating the model moves the button but never rolls it. The model's local bounds are
// computed once when the button is created; each frame only transforms their 8 corners (followBounds). Poking it unlocks audio and
// plays the sound.
//
// The per-frame path allocates nothing: temporaries are module-level and reused.
import { Vector3, type Box3, type Object3D } from 'three';
import type { SoundPlayer } from '../audio/SoundPlayer';
import type { StageRoot, StageWorld } from '../stage/StageRoot';
import { onInteraction, type InteractionEvent } from '../systems/InteractionSystem';
import type { CanvasFactory } from './canvasLabel';
import { computeLocalBounds, worldTopAndCentre } from './followBounds';
import { createPillButton, type PillButton } from './PillButton';

export const LISTEN_ID_PREFIX = 'wp-listen:';
export const LISTEN_WIDTH = 0.15;
export const LISTEN_HEIGHT = 0.055;
/** Gap between the model's bounding box top and the button's bottom edge. */
const LISTEN_GAP = 0.03;

const centre = new Vector3();
const target = new Vector3();
const head = new Vector3();

export interface ListenTarget {
  soundId: string;
  /** The shown model the button follows. */
  object: Object3D;
}

export interface ListenButtonsOptions {
  world: StageWorld;
  stageRoot: Pick<StageRoot, 'childOptions' | 'attachChild'>;
  /** The head camera; the buttons turn to face it. */
  camera: Pick<Object3D, 'getWorldPosition' | 'updateWorldMatrix'>;
  soundPlayer: Pick<SoundPlayer, 'play' | 'unlock'>;
  createCanvas?: CanvasFactory;
  /** Defaults to the InteractionSystem event stream. */
  subscribe?: (listener: (event: InteractionEvent) => void) => () => void;
  warn?: (message: string) => void;
}

export interface ListenButtons {
  /** Replaces the current buttons: one per target. */
  show(targets: readonly ListenTarget[]): void;
  /** Removes all buttons. */
  clear(): void;
  /** Follows the models and faces the head. Call every frame. */
  update(): void;
  readonly buttons: readonly PillButton[];
  /** True when a Listen button currently follows `object` (lets other floating labels keep clear). */
  hasButtonFor(object: Object3D): boolean;
  dispose(): void;
}

/** Vertical space a Listen button occupies above its model's bounding box. */
export const LISTEN_CLEARANCE = LISTEN_GAP + LISTEN_HEIGHT;

export function createListenButtons(options: ListenButtonsOptions): ListenButtons {
  const warn = options.warn ?? ((m: string) => console.warn(`[WonderPages] ${m}`));
  const subscribe = options.subscribe ?? onInteraction;
  let active: Array<{ button: PillButton; object: Object3D; soundId: string; bounds: Box3 }> = [];
  let disposed = false;

  function clear(): void {
    for (const a of active) a.button.dispose();
    active = [];
  }

  const unsubscribe = subscribe((event) => {
    if (event.type !== 'poke' || !event.entityId.startsWith(LISTEN_ID_PREFIX)) return;
    const hit = active.find((a) => a.button.id === event.entityId);
    if (!hit) return;
    void (async () => {
      await options.soundPlayer.unlock();
      await options.soundPlayer.play(hit.soundId);
    })().catch((err: unknown) => warn(`listen ${hit.soundId} failed: ${err instanceof Error ? err.message : String(err)}`));
  });

  return {
    get buttons() {
      return active.map((a) => a.button);
    },
    hasButtonFor(object) {
      for (const a of active) if (a.object === object) return true;
      return false;
    },
    show(targets) {
      if (disposed) return;
      clear();
      const seen = new Set<string>();
      for (const t of targets) {
        if (seen.has(t.soundId)) continue; // one button per sound
        seen.add(t.soundId);
        const button = createPillButton({
          world: options.world,
          mount: options.stageRoot,
          id: `${LISTEN_ID_PREFIX}${t.soundId}`,
          widthMeters: LISTEN_WIDTH,
          heightMeters: LISTEN_HEIGHT,
          face: { text: 'Listen', glyph: 'speaker', glyphSide: 'left', fill: '#ef9f4f', ink: '#ffffff' },
          createCanvas: options.createCanvas,
        });
        button.mesh.visible = false; // until its first placement
        active.push({ button, object: t.object, soundId: t.soundId, bounds: computeLocalBounds(t.object) }); // bounds once, not per frame
      }
    },
    clear,
    update() {
      if (disposed || active.length === 0) return;
      options.camera.getWorldPosition(head);
      for (const a of active) {
        const mesh = a.button.mesh;
        if (a.bounds.isEmpty()) continue;
        const top = worldTopAndCentre(a.object, a.bounds, centre);
        target.set(centre.x, top + LISTEN_GAP + LISTEN_HEIGHT / 2, centre.z);
        const parent = mesh.parent;
        if (parent) {
          parent.updateWorldMatrix(true, false);
          parent.worldToLocal(target);
        }
        mesh.position.copy(target);
        mesh.lookAt(head);
        mesh.visible = true;
      }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      unsubscribe();
      clear();
    },
  };
}
