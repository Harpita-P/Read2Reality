// DiscoveryView: the miniature 3D exhibit for one word, as a three-item carousel.
//
// Three depth layers. Back: the three fact cards on a shallow arc, the active one centred above and
// behind the reference model, the others angled inward, smaller and dimmer. Middle: the original
// story model (the reference), stationary. Front: only the ACTIVE fact's 3D object, near the child.
// The carousel rotates in either direction, wrapping around, with a 450 ms ease-in-out: the cards
// travel along the arc while the outgoing object shrinks and slides toward its card's side and the
// incoming one grows from its card's side into the foreground slot. Driven by two arrow buttons, a
// lateral hand swipe (handSwipe.ts) or, in tests, `rotate()`. The three visible cards show the position.
//
// Held objects: rotation is BLOCKED while any object is held (arrows dim, swipes are ignored). That is
// safer than a forced release in the middle of a pinch. Inactive objects are invisible and have no grab
// or poke component (removed and re-added), so they cannot be touched unseen. They stay loaded, so a
// swap never reloads. An object the child carries away glides back into its slot when the carousel
// rotates, or a few seconds after it is released; the reference model glides home the same way.
//
// Lifecycle: `prepareDiscoveryView` loads every model (through the shared loader, so the story model is
// a cache hit) without touching the scene; `show()` puts it on the stage; `dispose()` releases every
// loader reference, entity, texture and geometry. There is no scoring, no timer and no right or wrong.
//
// Everything animates from one clock (`update(dt)`), so a reduced-motion session simply skips it.
import { OneHandGrabbable, PokeInteractable } from '@iwsdk/core';
import type { SceneEntity } from '@wonderpages/shared';
import { Box3, Mesh, MeshBasicMaterial, PlaneGeometry, Quaternion, Vector3, type Object3D } from 'three';
import type { SentenceStage, ShownInstance, ShownSentence } from '../stage/SentenceStage';
import type { StageRoot, StageWorld } from '../stage/StageRoot';
import { onInteraction, onInteractionEnd, type InteractionEvent } from '../systems/InteractionSystem';
import { createCanvasLabel, defaultCanvasFactory, type CanvasFactory, type CanvasLabel } from '../ui/canvasLabel';
import { createPillButton, type PillButton } from '../ui/PillButton';
import {
  CARD_PALETTE,
  directionForSwipe,
  easeInOutCubic,
  offsetAt,
  poseAt,
  ROTATION_MS,
  slotOffset,
  stepActive,
  type CarouselConfig,
  type CarouselDirection,
} from './carousel';
import {
  createMeasure,
  drawCard,
  drawTitle,
  layoutCard,
  TITLE_HEIGHT,
  TITLE_HEIGHT_PX,
  TITLE_WIDTH,
  TITLE_WIDTH_PX,
  type CardLayout,
} from './cards';
import { createHandSwipe, type HandSwipe } from './handSwipe';
import {
  ARROW_HEIGHT,
  ARROW_WIDTH,
  BACK_HEIGHT,
  BACK_WIDTH,
  computeDiscoveryLayout,
  OBJECT_MAX_HEIGHT,
  OBJECT_MIN_HEIGHT,
  type Layout,
  type LayoutZone,
} from './layout';
import { PLACEHOLDER_URLS, type FactVisualSpec } from './resolve';
import { createSparkles, type Sparkles } from './sparkles';

export const DISCOVERY_BACK_ID = 'wp-discovery-back';
export const DISCOVERY_PREVIOUS_ID = 'wp-discovery-previous';
export const DISCOVERY_NEXT_ID = 'wp-discovery-next';
const CENTRE_SLUG = 'discovery-centre';
const factSlug = (i: number): string => `discovery-fact-${i}`;
const MIN_SCALE = 1e-4;
const PLACEHOLDER_HEIGHT = 0.08;
/** Seconds a card stays lit after the last touch of its object ends. */
const HIGHLIGHT_HOLD_S = 1.4;
const LIFT_TOUCHED = 0.03;
const LIFT_ACTIVE = 0.012;
/** Seconds after a released object before it glides back to its slot. */
export const HOME_DELAY_S = 4;
/** A hand this close (m) to an object's surface or a button counts as poking range. */
const POKE_MARGIN = 0.08;
const UP = new Vector3(0, 1, 0);

export type DiscoveryTarget = { kind: 'fact' | 'object'; factIndex?: number };

export interface DiscoveryViewDeps {
  world: StageWorld;
  stageRoot: Pick<StageRoot, 'group' | 'childOptions' | 'attachChild'>;
  /** A dedicated explore-mode stage: grabbable and pokeable instances, shared loader and registry. */
  stage: Pick<SentenceStage, 'prepare' | 'show' | 'hide' | 'discard'>;
  zone: LayoutZone;
  /** Stage-local y of the table surface. */
  surface: number;
  /** Stage-local y of the child's eyes; cards tilt to face it. */
  eyeHeight: number;
  reducedMotion?: boolean;
  createCanvas?: CanvasFactory;
  /** Called when the child presses "Back to Story". */
  onBack(): void;
  /** Called when the child touches or grabs an object, or the carousel brings a pair forward. */
  onInteract(target: DiscoveryTarget): void;
  /** Hand-swipe rotation (default true). */
  enableSwipe?: boolean;
  subscribe?: (listener: (event: InteractionEvent) => void) => () => void;
  subscribeEnd?: (listener: (event: InteractionEvent) => void) => () => void;
  warn?: (message: string) => void;
}

export interface DiscoveryViewInput {
  word: string;
  /** The story entity for the centre (position is ignored; `fitHeight` is the display height). */
  centre: SceneEntity;
  /** One visual per fact, in fact order. */
  visuals: readonly FactVisualSpec[];
}

export interface DiscoveryView {
  /** Puts the view on the stage and starts the entrance. Call once. */
  show(): void;
  update(deltaSeconds: number): void;
  /** Rotates the carousel one step. False when it cannot rotate now (held object, mid-rotation). */
  rotate(direction: CarouselDirection): boolean;
  /** Releases everything (idempotent). */
  dispose(): void;
  readonly shown: boolean;
  /** Fact index of the active pair. */
  readonly activeFactIndex: number;
  /** Fact indices whose visual is a stand-in (missing from the manifest or failed to load). */
  readonly placeholders: readonly number[];
}

interface CardPiece {
  mesh: Mesh;
  material: MeshBasicMaterial;
  geometry: PlaneGeometry;
  label: CanvasLabel;
  layout: CardLayout;
  fill: string;
  /** Current lift (m) and the drawn look, so the canvas is only redrawn on change. */
  lift: number;
  drawnKey: string;
  highlighted: boolean;
  holds: Set<string>;
  releaseAt: number | undefined;
}

interface Anim {
  /** Milliseconds into the animation. */
  t: number;
  from: number;
  to: number;
  /** Where the object was, relative to the slot it started from (a carried object glides home). */
  residual: Vector3;
  startQuat: Quaternion;
}

interface Pair {
  factIndex: number;
  root: Object3D;
  baseYaw: number;
  height: number;
  radius: number;
  card: CardPiece;
  placeholder: boolean;
  /** Fractional slot offset the pair is currently drawn at. */
  offset: number;
  anim: Anim | undefined;
  delay: number;
  entered: boolean;
  burst: boolean;
  /** Seconds into a touch pulse, or -1. */
  pulse: number;
  entity: ShownInstance['entity'] | undefined;
  instanceId: string | undefined;
  grabbable: boolean;
  held: boolean;
  /** `age` at which a released object glides home. */
  homeAt: number | undefined;
}

interface Centre {
  root: Object3D;
  delay: number;
  height: number;
  baseScale: number;
  entered: boolean;
  burst: boolean;
  pulse: number;
  held: boolean;
  /** Where the reference model stands; it glides back here when the child moves it. */
  homePos: Vector3;
  homeQuat: Quaternion;
  homeAt: number | undefined;
  glide: { t: number; from: Vector3; fromQuat: Quaternion } | undefined;
}

const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));
const easeOutBack = (t: number): number => {
  const c1 = 1.4;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
};

const sizeOf = (object: Object3D): { width: number; depth: number; height: number } => {
  const size = new Box3().setFromObject(object).getSize(new Vector3());
  const ok = (v: number, fallback: number): number => (Number.isFinite(v) && v > 0 ? v : fallback);
  return { width: ok(size.x, 0.1), depth: ok(size.z, 0.1), height: ok(size.y, 0.1) };
};

/**
 * Loads the models and computes the layout. Resolves `undefined` when the centre model cannot be
 * shown (the Discovery is then not offered); a missing fact visual only becomes a placeholder.
 */
export async function prepareDiscoveryView(
  deps: DiscoveryViewDeps,
  input: DiscoveryViewInput,
  signal?: AbortSignal,
): Promise<DiscoveryView | undefined> {
  const warn = deps.warn ?? ((m: string) => console.warn(`[WonderPages] ${m}`));
  const createCanvas = deps.createCanvas ?? defaultCanvasFactory;
  const { stage, surface, zone } = deps;
  const origin = { x: 0, y: surface, z: (zone.minZ + zone.maxZ) / 2 };

  const entity = (
    slug: string,
    label: string,
    assetUrl: string,
    fitHeight: number,
    yaw: number,
    scale = 1,
  ): SceneEntity => ({
    slug,
    label,
    assetUrl,
    interactionType: 'poke', // explore mode adds grabbing on top
    position: origin,
    rotation: { x: 0, y: yaw, z: 0 },
    scale,
    fitHeight,
    instanceCount: 1,
    footprint: { widthMeters: 0, depthMeters: 0 },
  });

  const visuals = input.visuals.slice(0, 3);
  const centreEntity: SceneEntity = {
    ...input.centre,
    slug: CENTRE_SLUG,
    interactionType: 'poke',
    position: origin,
    instanceCount: 1,
    footprint: { widthMeters: 0, depthMeters: 0 },
  };
  const first = await stage.prepare(
    {
      entities: [
        centreEntity,
        ...visuals.map((v) =>
          entity(
            factSlug(v.factIndex),
            `fact ${v.factIndex + 1}`,
            v.assetUrl,
            Math.min(OBJECT_MAX_HEIGHT, Math.max(OBJECT_MIN_HEIGHT, v.heightMeters)),
            v.yawRadians,
          ),
        ),
      ],
    },
    signal,
    'discovery',
  );
  const find = (p: typeof first, slug: string) => p.instances.find((i) => i.slug === slug);
  if (signal?.aborted || !find(first, CENTRE_SLUG)) {
    stage.discard(first);
    if (!signal?.aborted) warn('discovery: the centre model could not be loaded; the Discovery is skipped');
    return undefined;
  }

  // A visual that failed to load becomes a small neutral stand-in; the fact is still shown.
  const missing = visuals.filter((v) => !find(first, factSlug(v.factIndex)));
  let second: typeof first | undefined;
  if (missing.length > 0) {
    try {
      second = await stage.prepare(
        {
          entities: missing.map((v) =>
            entity(factSlug(v.factIndex), `fact ${v.factIndex + 1}`, PLACEHOLDER_URLS[v.factIndex % PLACEHOLDER_URLS.length]!, PLACEHOLDER_HEIGHT, 0),
          ),
        },
        signal,
        'discovery',
      );
    } catch (err) {
      warn(`discovery: placeholders failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (signal?.aborted) {
      stage.discard(first);
      if (second) stage.discard(second);
      return undefined;
    }
  }
  const placeholderIndices = new Set(missing.map((v) => v.factIndex));
  for (const v of visuals) if (v.placeholder) placeholderIndices.add(v.factIndex);

  // --- Sizes, cards and layout (no scene side effects yet) --------------------------------------
  const rootOf = (v: FactVisualSpec): Object3D | undefined =>
    (find(first, factSlug(v.factIndex)) ?? (second ? find(second, factSlug(v.factIndex)) : undefined))?.root;
  const centreRoot = find(first, CENTRE_SLUG)!.root;
  const measure = createMeasure(createCanvas);
  const usable = visuals.flatMap((v) => {
    const root = rootOf(v);
    return root ? [{ v, root }] : [];
  });
  const cards = usable.map(({ v }) => layoutCard(v.text, measure));
  const sizes = usable.map(({ root }) => sizeOf(root));
  const centreSize = sizeOf(centreRoot);
  const layout: Layout = computeDiscoveryLayout({
    zone,
    surface,
    centre: centreSize,
    pairs: usable.map((_, i) => ({
      width: sizes[i]!.width,
      depth: sizes[i]!.depth,
      height: sizes[i]!.height,
      cardWidth: cards[i]!.widthMeters,
      cardHeight: cards[i]!.heightMeters,
    })),
    titleHeight: TITLE_HEIGHT,
  });
  centreRoot.position.set(layout.centre.x, surface, layout.centre.z);

  return createView(deps, input.word, {
    first,
    second,
    centreRoot,
    centreHeight: centreSize.height * layout.centre.scale,
    usable,
    sizes,
    cards,
    layout,
    placeholders: [...placeholderIndices].sort(),
  });
}

interface Prepared {
  first: Awaited<ReturnType<SentenceStage['prepare']>>;
  second: Awaited<ReturnType<SentenceStage['prepare']>> | undefined;
  centreRoot: Object3D;
  centreHeight: number;
  usable: Array<{ v: FactVisualSpec; root: Object3D }>;
  sizes: Array<{ width: number; depth: number; height: number }>;
  cards: CardLayout[];
  layout: Layout;
  placeholders: number[];
}

function createView(deps: DiscoveryViewDeps, word: string, p: Prepared): DiscoveryView {
  const { stage, stageRoot, surface } = deps;
  const { layout } = p;
  const cfg: CarouselConfig = layout.carousel;
  const warn = deps.warn ?? ((m: string) => console.warn(`[WonderPages] ${m}`));
  const createCanvas = deps.createCanvas ?? defaultCanvasFactory;
  const reduced = deps.reducedMotion ?? false;
  const subscribe = deps.subscribe ?? onInteraction;
  const subscribeEnd = deps.subscribeEnd ?? onInteractionEnd;
  const tilt = (y: number, z: number): number => Math.atan2(y - deps.eyeHeight, -z);
  const rotationMs = reduced ? 0 : ROTATION_MS;
  const count = p.usable.length;

  const sparkles: Sparkles = createSparkles({ reducedMotion: reduced });
  const centre: Centre = {
    root: p.centreRoot,
    delay: 0.15,
    height: p.centreHeight,
    baseScale: layout.centre.scale,
    entered: false,
    burst: false,
    pulse: -1,
    held: false,
    homePos: p.centreRoot.position.clone(),
    homeQuat: p.centreRoot.quaternion.clone(),
    homeAt: undefined,
    glide: undefined,
  };
  const disposables: Array<() => void> = [];

  // Title plate.
  const titleLabel = createCanvasLabel(TITLE_WIDTH_PX, TITLE_HEIGHT_PX, createCanvas);
  titleLabel.redraw((ctx, w, h) => drawTitle(ctx, w, h, word));
  const titleGeometry = new PlaneGeometry(TITLE_WIDTH, TITLE_HEIGHT);
  const titleMaterial = new MeshBasicMaterial({
    transparent: true,
    opacity: 0,
    depthWrite: false,
    toneMapped: false,
    ...(titleLabel.texture ? { map: titleLabel.texture } : { color: 0xfffbf3 }),
  });
  const title = new Mesh(titleGeometry, titleMaterial);
  title.name = 'wonderpages-discovery-title';
  title.renderOrder = 2;
  title.position.set(layout.title.x, layout.title.y, layout.title.z);
  title.rotation.x = tilt(layout.title.y, layout.title.z);
  title.raycast = () => {};
  disposables.push(() => {
    title.removeFromParent();
    titleGeometry.dispose();
    titleMaterial.dispose();
    titleLabel.dispose();
  });

  let active = 0;
  const pairs: Pair[] = p.usable.map(({ v, root }, i) => {
    const layoutCardPx = p.cards[i]!;
    const fill = CARD_PALETTE[v.factIndex % CARD_PALETTE.length]!;
    const label = createCanvasLabel(layoutCardPx.widthPx, layoutCardPx.heightPx, createCanvas);
    const geometry = new PlaneGeometry(layoutCardPx.widthMeters, layoutCardPx.heightMeters);
    const material = new MeshBasicMaterial({
      transparent: true,
      opacity: 0,
      depthWrite: false,
      toneMapped: false,
      ...(label.texture ? { map: label.texture } : { color: 0xfffbf3 }),
    });
    const mesh = new Mesh(geometry, material);
    mesh.name = `wonderpages-discovery-card-${v.factIndex}`;
    mesh.renderOrder = 2;
    mesh.rotation.order = 'YXZ';
    mesh.raycast = () => {}; // cards are never pointer targets
    const size = p.sizes[i]!;
    return {
      factIndex: v.factIndex,
      root,
      baseYaw: root.rotation.y,
      height: size.height,
      radius: Math.max(size.width, size.depth) / 2,
      card: {
        mesh,
        material,
        geometry,
        label,
        layout: layoutCardPx,
        fill,
        lift: 0,
        drawnKey: '',
        highlighted: false,
        holds: new Set<string>(),
        releaseAt: undefined,
      },
      placeholder: p.placeholders.includes(v.factIndex),
      offset: slotOffset(i, 0, count),
      anim: undefined,
      delay: 0.7 + 0.35 * slotOrder(slotOffset(i, 0, count)),
      entered: reduced,
      burst: reduced,
      pulse: -1,
      entity: undefined,
      instanceId: undefined,
      grabbable: true,
      held: false,
      homeAt: undefined,
    };
  });
  for (const pair of pairs) {
    disposables.push(() => {
      pair.card.mesh.removeFromParent();
      pair.card.geometry.dispose();
      pair.card.material.dispose();
      pair.card.label.dispose();
    });
  }

  let shown = false;
  let disposed = false;
  let age = reduced ? 100 : 0;
  let pendingBurst: Pair | undefined;
  const shownSentences: ShownSentence[] = [];
  const buttons: PillButton[] = [];
  let previousButton: PillButton | undefined;
  let nextButton: PillButton | undefined;
  let arrowsDimmed = false;
  let swipe: HandSwipe | undefined;
  let offStart: (() => void) | undefined;
  let offEnd: (() => void) | undefined;
  /** instance id -> what it is. */
  const targets = new Map<string, { centre?: true; pair?: Pair }>();

  const tmpQuat = new Quaternion();

  // --- Drawing helpers --------------------------------------------------------------------------

  function refreshLook(pair: Pair, isActive: boolean): void {
    const key = `${isActive ? 1 : 0}${pair.card.highlighted ? 1 : 0}`;
    if (pair.card.drawnKey === key) return;
    pair.card.drawnKey = key;
    pair.card.label.redraw((ctx) =>
      drawCard(ctx, pair.card.layout, pair.card.fill, { active: isActive, highlighted: pair.card.highlighted }),
    );
  }

  const enterOf = (pair: Pair): number =>
    pair.entered ? 1 : Math.max(MIN_SCALE, easeOutBack(clamp01((age - pair.delay) / 0.55)));

  /** Weight of the foreground slot at a fractional offset: 1 when active, 0 once a full slot away. */
  const fgWeight = (offset: number): number => clamp01(1 - Math.abs(offset));
  /** Where the object stands at an offset: the foreground slot, drawn toward its card's side as it leaves. */
  const objectSlot = (offset: number): { x: number; z: number } => ({
    x: layout.foreground.x + poseAt(offset, cfg).x * (1 - fgWeight(offset)),
    z: layout.foreground.z,
  });

  /** Places the object and the card for the pair's current fractional offset (and, mid-animation, residual). */
  function place(pair: Pair, residualFade: number, snap = false): void {
    const pose = poseAt(pair.offset, cfg);
    const w = fgWeight(pair.offset);
    const root = pair.root;

    // Object: only the (nearly) active one is visible; it scales in and out about its base.
    const slot = objectSlot(pair.offset);
    if (snap) {
      root.position.set(slot.x, surface, slot.z);
      root.quaternion.setFromAxisAngle(UP, pair.baseYaw);
    } else if (pair.anim) {
      const r = pair.anim.residual;
      root.position.set(slot.x + r.x * residualFade, surface + r.y * residualFade, slot.z + r.z * residualFade);
      tmpQuat.setFromAxisAngle(UP, pair.baseYaw);
      root.quaternion.slerpQuaternions(pair.anim.startQuat, tmpQuat, 1 - residualFade);
    }
    const pulseK = pair.pulse >= 0 ? 1 + 0.07 * Math.sin((pair.pulse / 0.5) * Math.PI) : 1;
    // A held object's scale belongs to the grab handle (it rewrites it every frame).
    if (!pair.held) root.scale.setScalar(Math.max(MIN_SCALE, w * enterOf(pair) * pulseK));
    root.visible = w > 0.02;

    // Card: on the arc, its bottom above the reference model's top.
    const card = pair.card;
    const cardScale = pose.scale * (0.88 + 0.12 * clamp01((age - pair.delay - 0.25) / 0.45));
    const y = surface + layout.cardBase + (card.layout.heightMeters * cardScale) / 2 + card.lift;
    const cz = layout.cardZ + pose.z;
    card.mesh.position.set(pose.x, y, cz);
    card.mesh.rotation.set(tilt(y, cz), pose.yaw, 0);
    card.mesh.scale.setScalar(Math.max(MIN_SCALE, cardScale));
    card.material.opacity = pose.opacity * clamp01((age - pair.delay - 0.25) / 0.45);
    card.mesh.visible = card.material.opacity > 0.01;
  }

  /** Grab and poke components exist only while the object is the settled, visible, active one. */
  function setInteractive(pair: Pair, on: boolean): void {
    if (!pair.entity || pair.grabbable === on) return;
    pair.grabbable = on;
    try {
      for (const component of [OneHandGrabbable, PokeInteractable]) {
        if (on) {
          if (!pair.entity.hasComponent(component)) pair.entity.addComponent(component);
        } else if (pair.entity.hasComponent(component)) pair.entity.removeComponent(component);
      }
    } catch (err) {
      warn(`discovery: interactable toggle failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  function syncGrabbable(): void {
    pairs.forEach((pair, i) => setInteractive(pair, i === active && pair.anim === undefined));
  }

  const anyHeld = (): boolean => centre.held || pairs.some((pr) => pr.held);
  const anyAnim = (): boolean => pairs.some((pr) => pr.anim !== undefined);

  function beginAnim(pair: Pair, from: number, to: number): void {
    const slot = objectSlot(from);
    pair.anim = {
      t: 0,
      from,
      to,
      residual: new Vector3(pair.root.position.x - slot.x, pair.root.position.y - surface, pair.root.position.z - slot.z),
      startQuat: pair.root.quaternion.clone(),
    };
    pair.homeAt = undefined;
  }

  function rotate(direction: CarouselDirection): boolean {
    if (!shown || disposed || count < 2 || anyAnim() || anyHeld()) return false;
    const next = stepActive(active, direction, count);
    pairs.forEach((pair, i) => beginAnim(pair, pair.offset, slotOffset(i, next, count)));
    active = next;
    pendingBurst = pairs[active];
    syncGrabbable();
    pairs.forEach((pair, i) => refreshLook(pair, i === active));
    deps.onInteract({ kind: 'fact', factIndex: pairs[active]!.factIndex });
    return true;
  }

  function stepAnim(pair: Pair, index: number, dtMs: number): void {
    const a = pair.anim!;
    a.t += dtMs;
    const k = rotationMs <= 0 ? 1 : Math.min(1, a.t / rotationMs);
    const e = easeInOutCubic(k);
    pair.offset = offsetAt(a.from, a.to, e);
    place(pair, 1 - e);
    if (k >= 1) {
      pair.offset = a.to;
      pair.anim = undefined;
      place(pair, 0, true);
      syncGrabbable();
      if (pendingBurst === pair && index === active && !reduced) {
        sparkles.burst(pair.root.position.x, surface + pair.height * 0.55, pair.root.position.z, 8);
        pendingBurst = undefined;
      }
    }
  }

  // --- Interaction ------------------------------------------------------------------------------

  const setHighlighted = (pair: Pair, on: boolean): void => {
    if (pair.card.highlighted === on) return;
    pair.card.highlighted = on;
    refreshLook(pair, pairs[active] === pair);
  };

  function onStart(e: InteractionEvent): void {
    if (e.type === 'poke') {
      if (e.entityId === DISCOVERY_BACK_ID) return deps.onBack();
      if (e.entityId === DISCOVERY_PREVIOUS_ID) return void rotate('previous');
      if (e.entityId === DISCOVERY_NEXT_ID) return void rotate('next');
    }
    const t = targets.get(e.entityId);
    if (!t) return;
    if (t.pair) {
      const pair = t.pair;
      deps.onInteract({ kind: 'fact', factIndex: pair.factIndex });
      // No scale pulse on touch: a grab handle writes the object's scale every frame while held, so a
      // pulse (or an entrance tween) running at the same time makes the two fight and the object flicker.
      if (e.type === 'grab') {
        pair.held = true;
        pair.anim = undefined; // the hand owns it now
        pair.homeAt = undefined;
      }
      pair.card.holds.add(e.entityId);
      pair.card.releaseAt = undefined;
      setHighlighted(pair, true);
    } else {
      deps.onInteract({ kind: 'object' });
      if (e.type === 'grab') {
        centre.held = true;
        centre.glide = undefined;
        centre.homeAt = undefined;
      }
    }
  }
  function onEnd(e: InteractionEvent): void {
    const target = targets.get(e.entityId);
    if (target?.centre && e.type === 'grab') {
      centre.held = false;
      centre.homeAt = age + HOME_DELAY_S;
      return;
    }
    const pair = target?.pair;
    if (!pair) return;
    if (e.type === 'grab') {
      pair.held = false;
      pair.homeAt = age + HOME_DELAY_S; // tidy up: glide back to the slot a few seconds after release
    }
    if (e.type === 'grab' || !pair.held) {
      pair.card.holds.delete(e.entityId);
      if (pair.card.holds.size === 0) pair.card.releaseAt = age + HIGHLIGHT_HOLD_S;
    }
  }

  const nearPokeable = (pt: Vector3): boolean => {
    for (const pair of pairs) {
      const r = pair.root;
      if (!r.visible) continue; // a hidden object is not an obstacle
      const s = Math.max(r.scale.x, 0.5);
      const dx = pt.x - r.position.x;
      const dz = pt.z - r.position.z;
      const dy = pt.y - (r.position.y + (pair.height * s) / 2);
      const reach = Math.max(pair.radius, pair.height / 2) * s + POKE_MARGIN;
      if (dx * dx + dy * dy + dz * dz < reach * reach) return true;
    }
    {
      const r = centre.root;
      const reach = Math.max(centre.height, 0.1) * 0.6 + POKE_MARGIN;
      const dx = pt.x - r.position.x;
      const dz = pt.z - r.position.z;
      const dy = pt.y - (r.position.y + centre.height / 2);
      if (dx * dx + dy * dy + dz * dz < reach * reach) return true;
    }
    const buttonsNear: Array<[Layout['back'], number]> = [
      [layout.back, layout.backRange],
      [layout.previous, layout.arrowRange],
      [layout.next, layout.arrowRange],
    ];
    for (const [b, range] of buttonsNear) {
      const dx = pt.x - b.x;
      const dy = pt.y - b.y;
      const dz = pt.z - b.z;
      if (dx * dx + dy * dy + dz * dz < range * range) return true;
    }
    return false;
  };

  const scaleCentre = (): void => {
    if (centre.entered || centre.held) return; // a held object's scale belongs to the grab handle
    const t = clamp01((age - centre.delay) / 0.55);
    if (t >= 1) {
      centre.root.scale.setScalar(centre.baseScale);
      centre.entered = true;
    } else {
      centre.root.scale.setScalar(Math.max(MIN_SCALE, easeOutBack(t) * centre.baseScale));
    }
    if (!centre.burst && age >= centre.delay && !reduced) {
      centre.burst = true;
      sparkles.burst(centre.root.position.x, surface + centre.height * 0.55, centre.root.position.z, 8);
    }
  };

  /** The reference model is stationary: once released it glides back to its spot with the rotation ease. */
  function stepCentreHome(step: number): void {
    if (!centre.entered || centre.held) return;
    const root = centre.root;
    if (!centre.glide && centre.homeAt !== undefined && age >= centre.homeAt) {
      centre.homeAt = undefined;
      centre.glide = { t: 0, from: root.position.clone(), fromQuat: root.quaternion.clone() };
    }
    const g = centre.glide;
    if (!g) return;
    g.t += step * 1000;
    const k = rotationMs <= 0 ? 1 : Math.min(1, g.t / rotationMs);
    const e = easeInOutCubic(k);
    root.position.lerpVectors(g.from, centre.homePos, e);
    root.quaternion.slerpQuaternions(g.fromQuat, centre.homeQuat, e);
    if (k >= 1) centre.glide = undefined;
  }

  // Initial placement (no scene side effects: nothing is on the stage yet).
  pairs.forEach((pair, i) => {
    pair.offset = slotOffset(i, 0, count);
    place(pair, 0, true);
  });
  pairs.forEach((pair, i) => refreshLook(pair, i === 0));

  return {
    get shown() {
      return shown;
    },
    get activeFactIndex() {
      return pairs[active]?.factIndex ?? 0;
    },
    placeholders: p.placeholders,
    rotate,
    show() {
      if (shown || disposed) return;
      shown = true;
      shownSentences.push(stage.show(p.first, { animate: false }));
      if (p.second) shownSentences.push(stage.show(p.second, { animate: false }));
      for (const sentence of shownSentences) {
        for (const inst of sentence.instances) {
          if (inst.slug === CENTRE_SLUG) targets.set(inst.instanceId, { centre: true });
          else {
            const pair = pairs.find((pr) => factSlug(pr.factIndex) === inst.slug);
            if (pair) {
              pair.entity = inst.entity;
              pair.instanceId = inst.instanceId;
              targets.set(inst.instanceId, { pair });
            }
          }
        }
      }
      syncGrabbable(); // side objects are not grabbable until they become active
      const group = stageRoot.group;
      group.add(title, sparkles.object);
      for (const pair of pairs) group.add(pair.card.mesh);
      centre.root.scale.setScalar(reduced ? centre.baseScale : MIN_SCALE);

      const make = (id: string, width: number, height: number, face: Parameters<typeof createPillButton>[0]['face'], at: { x: number; y: number; z: number }): PillButton => {
        const button = createPillButton({
          world: deps.world,
          mount: stageRoot,
          id,
          widthMeters: width,
          heightMeters: height,
          face,
          createCanvas: deps.createCanvas,
        });
        button.mesh.position.set(at.x, at.y, at.z);
        // Face the child: tilt toward the eyes and turn inward (buttons stand off to the sides).
        button.mesh.rotation.order = 'YXZ';
        button.mesh.rotation.set(tilt(at.y, at.z), -Math.atan2(at.x, -at.z), 0);
        buttons.push(button);
        return button;
      };
      make(DISCOVERY_BACK_ID, BACK_WIDTH, BACK_HEIGHT, { text: 'Back to Story', glyph: 'book', glyphSide: 'left', fill: '#5f86d9', ink: '#ffffff' }, layout.back);
      if (count > 1) {
        previousButton = make(DISCOVERY_PREVIOUS_ID, ARROW_WIDTH, ARROW_HEIGHT, { text: '', glyph: 'arrow-left', glyphSide: 'left', fill: '#8a63d2', ink: '#ffffff' }, layout.previous);
        nextButton = make(DISCOVERY_NEXT_ID, ARROW_WIDTH, ARROW_HEIGHT, { text: '', glyph: 'arrow-right', glyphSide: 'left', fill: '#8a63d2', ink: '#ffffff' }, layout.next);
      }
      offStart = subscribe(onStart);
      offEnd = subscribeEnd(onEnd);
      if (count > 1 && deps.enableSwipe !== false) {
        swipe = createHandSwipe({
          world: deps.world,
          stageGroup: stageRoot.group,
          zone: layout.swipeZone,
          isBlocked: () => !shown || anyHeld() || anyAnim(),
          nearPokeable,
          onSwipe: (dir) => void rotate(directionForSwipe(dir)),
        });
      }
      this.update(0);
    },
    update(dt) {
      if (!shown || disposed) return;
      const step = Math.max(0, dt);
      age += step;

      titleMaterial.opacity = clamp01(age / 0.45);
      scaleCentre();
      stepCentreHome(step);
      if (centre.pulse >= 0) {
        centre.pulse += step;
        if (centre.pulse >= 0.5) {
          centre.pulse = -1;
          centre.root.scale.setScalar(centre.baseScale);
        } else if (centre.entered) {
          centre.root.scale.setScalar(centre.baseScale * (1 + 0.07 * Math.sin((centre.pulse / 0.5) * Math.PI)));
        }
      }

      pairs.forEach((pair, i) => {
        const card = pair.card;
        const wasPulsing = pair.pulse >= 0;
        if (wasPulsing) {
          pair.pulse += step;
          if (pair.pulse >= 0.5) pair.pulse = -1;
        }
        if (card.highlighted && card.holds.size === 0 && card.releaseAt !== undefined && age >= card.releaseAt) {
          setHighlighted(pair, false);
        }
        const targetLift = card.highlighted ? LIFT_TOUCHED : i === active ? LIFT_ACTIVE : 0;
        const liftMoving = card.lift !== targetLift;
        if (liftMoving) {
          const d = targetLift - card.lift;
          card.lift = Math.abs(d) < 5e-4 || reduced ? targetLift : card.lift + d * Math.min(1, step * 9);
        }

        // A released object glides back to its slot a few seconds later.
        if (pair.homeAt !== undefined && age >= pair.homeAt && !pair.held && !pair.anim) {
          beginAnim(pair, pair.offset, pair.offset);
        }

        if (pair.anim) stepAnim(pair, i, step * 1000);
        else if (!pair.entered || wasPulsing || liftMoving) {
          place(pair, 0);
        }
        if (!pair.entered && age >= pair.delay + 0.7) {
          pair.entered = true;
          place(pair, 0);
        }
        if (!pair.burst && age >= pair.delay && !reduced && i === active) {
          pair.burst = true;
          sparkles.burst(pair.root.position.x, surface + pair.height * 0.55, pair.root.position.z, 6);
        }
      });

      // Arrows dim while an object is held, because rotation is blocked then.
      const dim = anyHeld();
      if (dim !== arrowsDimmed) {
        arrowsDimmed = dim;
        previousButton?.setFace({ text: '', glyph: 'arrow-left', glyphSide: 'left', fill: '#8a63d2', ink: '#ffffff', alpha: dim ? 0.4 : 1 });
        nextButton?.setFace({ text: '', glyph: 'arrow-right', glyphSide: 'left', fill: '#8a63d2', ink: '#ffffff', alpha: dim ? 0.4 : 1 });
      }

      sparkles.update(step);
      swipe?.update(step);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      offStart?.();
      offEnd?.();
      swipe?.dispose();
      swipe = undefined;
      for (const b of buttons.splice(0)) b.dispose();
      previousButton = nextButton = undefined;
      // No animation: the hide completes synchronously, so ids and loader references are free at once.
      for (const s of shownSentences.splice(0)) void stage.hide(s, { animate: false });
      if (!shown) {
        stage.discard(p.first);
        if (p.second) stage.discard(p.second);
      }
      targets.clear();
      sparkles.dispose();
      for (const d of disposables.splice(0)) {
        try {
          d();
        } catch (err) {
          warn(`discovery dispose step failed: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    },
  };
}

/** Entrance order: the active pair first, then the right, then the left one. */
function slotOrder(offset: number): number {
  return offset === 0 ? 0 : offset > 0 ? 1 : 2;
}
