// ExploreLabel: a small floating label (the word on a rounded plate, an "Explore" pill under it) that
// appears next to an object the child grabs or pokes, when that object has a Discovery.
//
// It follows the object the way ListenButtons do: each frame it is placed just above the object's
// bounds (cached once at show(), transformed by the world matrix: see ui/followBounds) and turned to
// face the head. It is not parented to the object, so rotating the object
// never rolls it, and it never touches the object's highlighting or interactions. When a Listen button
// already sits above the same object, the label rises above it so the two never overlap.
// The per-frame path allocates nothing: temporaries are module-level and reused.
//
// A round speaker button sits beside the plate (touch-to-hear): poking it asks the host to speak the name
// (the object itself never plays anything). It is shown only when the host says the entity can speak.
//
// Grab safety: the plate is not raycastable, and the Explore pill and speaker button are only pokeable while the object is
// NOT held (it becomes pokeable on release, then lingers). While a hand holds the object nothing of the
// label can be hit by the touch or grab pointers, and no PokeInteractable is added mid-grab.
import { Group, Mesh, MeshBasicMaterial, PlaneGeometry, Vector3, type Box3, type Object3D } from 'three';
import type { StageRoot, StageWorld } from '../stage/StageRoot';
import { onInteraction, type InteractionEvent } from '../systems/InteractionSystem';
import { createCanvasLabel, defaultCanvasFactory, type CanvasFactory, type CanvasLabel } from '../ui/canvasLabel';
import { computeLocalBounds, worldTopAndCentre } from '../ui/followBounds';
import { drawGlyph } from '../ui/glyphs';
import { createPillButton, type PillButton } from '../ui/PillButton';
import { NAME_SPEAK_ID } from '../touchToHear/TouchToHear';

export const EXPLORE_ID = 'wp-explore';
export const EXPLORE_PILL_WIDTH = 0.17;
export const EXPLORE_PILL_HEIGHT = 0.055;
/** Round speaker button beside the plate: same height as the Explore pill (5.5 cm hit area). */
export const SPEAKER_SIZE = EXPLORE_PILL_HEIGHT;
const SPEAKER_GAP = 0.008;
const SPEAKER_IDLE = { text: '', glyph: 'speaker', glyphSide: 'left', fill: '#1f7a8c', ink: '#ffffff' } as const;
const SPEAKER_PLAYING = { text: '', glyph: 'speaker', glyphSide: 'left', fill: '#f2b84a', ink: '#2f3a56' } as const;
const PLATE_WIDTH = 0.2;
const PLATE_HEIGHT = 0.052;
const PLATE_PPM = 1900;
const PLATE_GAP = 0.008;
/** Gap between the object's bounding box top and the bottom of the pill. */
const OBJECT_GAP = 0.06;
/** Seconds the label stays after the object is released. */
export const EXPLORE_LINGER_SECONDS = 5;

const centre = new Vector3();
const target = new Vector3();
const head = new Vector3();

export interface ExploreTarget {
  /** Identifies what the label is for (the shown instance id). */
  key: string;
  object: Object3D;
  word: string;
  /** False for a name-only panel (touch-to-hear on an entity without a Discovery): no Explore pill. Default true. */
  explore?: boolean;
}

export interface ExploreLabelOptions {
  world: StageWorld;
  stageRoot: Pick<StageRoot, 'group' | 'childOptions' | 'attachChild'>;
  camera: Pick<Object3D, 'getWorldPosition' | 'updateWorldMatrix'>;
  /** Extra height to clear above the object (a Listen button on the same object). Called every frame. */
  clearanceFor?(object: Object3D): number;
  /** Called when the Explore pill is pressed. */
  onExplore(key: string): void;
  /** Touch-to-hear speaker button. Absent: no button. `key` is the shown instance id. */
  speaker?: {
    canSpeak(key: string): boolean;
    speaking(key: string): boolean;
    onSpeak(key: string): void;
  };
  createCanvas?: CanvasFactory;
  subscribe?: (listener: (event: InteractionEvent) => void) => () => void;
}

export interface ExploreLabel {
  /**
   * Shows the label for `target` and keeps it up until `release()` (or `hide()`). While `held` the
   * Explore pill is not pokeable; it becomes pokeable on `release()`.
   */
  show(target: ExploreTarget, held?: boolean): void;
  /** True while the object is held (grab in progress). */
  readonly held: boolean;
  /** The object was released: the label lingers for a few seconds, then hides. */
  release(): void;
  hide(): void;
  readonly visible: boolean;
  /** Key of the target the label is currently attached to. */
  readonly key: string | undefined;
  /** Follows the object and faces the head. Call every frame. */
  update(deltaSeconds: number): void;
  dispose(): void;
}

function drawPlate(ctx: CanvasRenderingContext2D, w: number, h: number, word: string): void {
  ctx.save();
  ctx.fillStyle = 'rgba(255, 251, 243, 0.97)';
  ctx.strokeStyle = 'rgba(222, 208, 182, 0.95)';
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.roundRect(4, 4, w - 8, h - 8, (h - 8) / 2);
  ctx.fill();
  ctx.stroke();
  const family = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
  let px = Math.round(h * 0.5);
  ctx.font = `800 ${px}px ${family}`;
  const maxWidth = w - h * 1.1;
  while (px > 18 && ctx.measureText(word).width > maxWidth) {
    px -= 3;
    ctx.font = `800 ${px}px ${family}`;
  }
  ctx.fillStyle = '#2f3a56';
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'center';
  ctx.fillText(word, w / 2, h / 2 + px * 0.04);
  drawGlyph(ctx, 'star', h * 0.55, h / 2, h * 0.3, '#f2b84a');
  ctx.restore();
}

export function createExploreLabel(options: ExploreLabelOptions): ExploreLabel {
  const subscribe = options.subscribe ?? onInteraction;
  const group = new Group();
  group.name = 'wonderpages-explore-label';
  group.visible = false;
  const entity = options.world.createTransformEntity(group, options.stageRoot.childOptions());
  if (!group.parent) options.stageRoot.attachChild(group);
  const mount = { childOptions: () => ({ parent: entity }), attachChild: (o: Object3D) => void group.add(o) };

  const pill: PillButton = createPillButton({
    world: options.world,
    mount,
    id: EXPLORE_ID,
    widthMeters: EXPLORE_PILL_WIDTH,
    heightMeters: EXPLORE_PILL_HEIGHT,
    face: { text: 'Explore', glyph: 'star', glyphSide: 'left', fill: '#8a63d2', ink: '#ffffff' },
    createCanvas: options.createCanvas,
  });
  pill.mesh.position.set(0, 0, 0.002);
  pill.setVisible(false);

  const speaker: PillButton | undefined = options.speaker
    ? createPillButton({
        world: options.world,
        mount,
        id: NAME_SPEAK_ID,
        widthMeters: SPEAKER_SIZE,
        heightMeters: SPEAKER_SIZE,
        face: SPEAKER_IDLE,
        createCanvas: options.createCanvas,
      })
    : undefined;
  if (speaker) {
    speaker.mesh.position.set(PLATE_WIDTH / 2 + SPEAKER_GAP + SPEAKER_SIZE / 2, EXPLORE_PILL_HEIGHT / 2 + PLATE_GAP + PLATE_HEIGHT / 2, 0.002);
    speaker.setVisible(false);
  }
  let speakerPlaying = false;
  /** Shows the button only when the held/gating rules allow it, and lights it while the clip plays. */
  const syncSpeaker = (): void => {
    if (!speaker || !options.speaker) return;
    const key = active?.key;
    const show = key !== undefined && !held && options.speaker.canSpeak(key);
    speaker.setVisible(show);
    const playing = show && options.speaker.speaking(key);
    if (playing !== speakerPlaying) {
      speakerPlaying = playing;
      speaker.setFace(playing ? SPEAKER_PLAYING : SPEAKER_IDLE);
    }
  };
  const plateLabel: CanvasLabel = createCanvasLabel(
    Math.round(PLATE_WIDTH * PLATE_PPM),
    Math.round(PLATE_HEIGHT * PLATE_PPM),
    options.createCanvas ?? defaultCanvasFactory,
  );
  const plateGeometry = new PlaneGeometry(PLATE_WIDTH, PLATE_HEIGHT);
  const plateMaterial = new MeshBasicMaterial({
    transparent: true,
    depthWrite: false,
    toneMapped: false,
    ...(plateLabel.texture ? { map: plateLabel.texture } : { color: 0xfffbf3 }),
  });
  const plate = new Mesh(plateGeometry, plateMaterial);
  plate.name = 'wonderpages-explore-plate';
  plate.position.set(0, EXPLORE_PILL_HEIGHT / 2 + PLATE_GAP + PLATE_HEIGHT / 2, 0);
  plate.raycast = () => {}; // decoration only: never a pointer target
  group.add(plate);

  let active: ExploreTarget | undefined;
  let bounds: Box3 | undefined;
  let held = false;
  let drawnWord: string | undefined;
  /** Seconds until the label hides, or undefined while the object is still held. */
  let hideIn: number | undefined;
  let disposed = false;

  const hide = (): void => {
    active = undefined;
    bounds = undefined;
    held = false;
    hideIn = undefined;
    group.visible = false;
    pill.setVisible(false);
    speaker?.setVisible(false);
  };

  const unsubscribe = subscribe((e) => {
    if (e.type !== 'poke' || e.entityId !== EXPLORE_ID || !active || !pill.visible) return;
    options.onExplore(active.key);
  });
  const unsubscribeSpeak = subscribe((e) => {
    if (e.type !== 'poke' || e.entityId !== NAME_SPEAK_ID || !active || !speaker?.visible) return;
    options.speaker?.onSpeak(active.key);
  });

  return {
    get visible() {
      return group.visible;
    },
    get key() {
      return active?.key;
    },
    get held() {
      return held;
    },
    show(next, isHeld = false) {
      if (disposed) return;
      const same = active?.key === next.key && active.object === next.object;
      if (!same) bounds = computeLocalBounds(next.object); // once per attach, never per frame
      held = isHeld || (same && held);
      active = next;
      hideIn = undefined;
      if (drawnWord !== next.word) {
        drawnWord = next.word;
        plateLabel.redraw((ctx, w, h) => drawPlate(ctx, w, h, next.word));
      }
      pill.setVisible(!held && next.explore !== false);
      syncSpeaker();
      if (!same) group.visible = false; // until its first placement, so it never flashes at the origin
    },
    release() {
      if (!active) return;
      held = false;
      hideIn = EXPLORE_LINGER_SECONDS;
      pill.setVisible(active.explore !== false);
      syncSpeaker();
    },
    hide,
    update(dt) {
      if (disposed || !active) return;
      if (hideIn !== undefined) {
        hideIn -= Math.max(0, dt);
        if (hideIn <= 0) return hide();
      }
      syncSpeaker();
      const object = active.object;
      if (!bounds || bounds.isEmpty()) return;
      const top = worldTopAndCentre(object, bounds, centre);
      const clearance = options.clearanceFor?.(object) ?? 0;
      target.set(centre.x, top + OBJECT_GAP + clearance + EXPLORE_PILL_HEIGHT / 2, centre.z);
      options.camera.getWorldPosition(head);
      const parent = group.parent;
      if (parent) {
        parent.updateWorldMatrix(true, false);
        parent.worldToLocal(target);
      }
      group.position.copy(target);
      group.lookAt(head);
      group.visible = true;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      unsubscribe();
      unsubscribeSpeak();
      hide();
      pill.dispose();
      speaker?.dispose();
      try {
        entity.destroy();
      } catch (err) {
        console.warn('[WonderPages] explore label destroy failed:', err instanceof Error ? err.message : String(err));
      }
      group.removeFromParent();
      plateGeometry.dispose();
      plateMaterial.dispose();
      plateLabel.dispose();
    },
  };
}
