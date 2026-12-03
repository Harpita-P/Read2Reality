// DiscoveryController: owns Word Discovery inside Read & Explore.
//
//   idle --Explore pressed--> opening (models load, nothing changes on screen) --> open --Back--> idle
//
// Enter: the sentence, its reading progress and the mic state are remembered; the mic stops and its
// progress is parked (`holdProgress`); the director is suspended (reading entities and their loader
// references are released, the package is NOT reloaded); the reading controls are hidden; the view is
// shown. Exit: the view is disposed (entities, UI, sparkles, audio), the director resumes the same
// sentence (the parked progress comes back with it), the controls return and the mic restarts only if
// it was on. Activities and Discovery never run together: Explore is not offered while activities run,
// and the Activities pill is hidden while a Discovery is open.
//
// No AI service is called here; everything comes from the loaded package.
import type { World } from '@iwsdk/core';
import type { CompiledDiscovery, DiscoveryEvent, ExperiencePackage } from '@wonderpages/shared';
import type { Camera, Object3D } from 'three';
import type { SoundPlayer } from '../audio/SoundPlayer';
import type { SceneDirector, SceneGraphProjector } from '../director/SceneDirector';
import type { ReadingProgression } from '../experience/readingProgression';
import type { SentenceStage } from '../stage/SentenceStage';
import type { StageRoot } from '../stage/StageRoot';
import { onInteraction, onInteractionEnd, type InteractionEvent } from '../systems/InteractionSystem';
import type { CanvasFactory } from '../ui/canvasLabel';
import type { ListenButtons } from '../ui/ListenButtons';
import { LISTEN_CLEARANCE } from '../ui/ListenButtons';
import type { MicButton } from '../ui/MicButton';
import type { NavControls } from '../ui/NavControls';
import type { SentencePanel } from '../ui/SentencePanel';
import type { ConversationController } from '../conversation/ConversationController';
import type { DiscoveryBridge } from './discoveryBridge';
import { createExploreLabel, EXPLORE_ID, type ExploreLabel } from './ExploreLabel';
import type { LayoutZone } from './layout';
import { findDiscovery, resolveCentre, resolveFactVisuals } from './resolve';
import { prepareDiscoveryView, type DiscoveryTarget, type DiscoveryView } from './DiscoveryView';

export type DiscoveryState = 'idle' | 'opening' | 'open' | 'closing';

/** Interactions on the same target closer together than this are one event. */
const EVENT_THROTTLE_MS = 700;

export interface DiscoveryControllerOptions {
  world: World;
  stageRoot: Pick<StageRoot, 'group' | 'childOptions' | 'attachChild'>;
  director: Pick<SceneDirector, 'suspend' | 'resume' | 'suspended' | 'getState' | 'on'>;
  sentencePanel: Pick<SentencePanel, 'plate'>;
  nav: Pick<NavControls, 'setVisible'>;
  mic: Pick<MicButton, 'setVisible'>;
  listen: Pick<ListenButtons, 'clear' | 'hasButtonFor'>;
  reading: Pick<ReadingProgression, 'holdProgress' | 'start' | 'state'>;
  /** The Discovery models are shown through this stage (explore mode, shared loader and registry). */
  stage: Pick<SentenceStage, 'prepare' | 'show' | 'hide' | 'discard'>;
  soundPlayer: Pick<SoundPlayer, 'stop'>;
  camera: Pick<Camera, 'getWorldPosition' | 'updateWorldMatrix'>;
  zone: LayoutZone;
  surface: number;
  eyeHeight: number;
  toSceneGraph: SceneGraphProjector;
  getPackage(): ExperiencePackage | undefined;
  /** The root object of a shown story instance, by instance id. */
  getInstanceObject(instanceId: string): Object3D | undefined;
  /** True while something else owns the stage (the vocabulary activities). */
  isBlocked(): boolean;
  /** The name to show for an entity without a Discovery (touch-to-hear). Absent: only Discovery entities get a label. */
  nameFor?(slug: string): string | undefined;
  /** Touch-to-hear speaker button on the name panel (instance ids). Absent: no button. */
  speaker?: { canSpeak(instanceId: string): boolean; speaking(instanceId: string): boolean; onSpeak(instanceId: string): void };
  bridge: DiscoveryBridge;
  /** Talk to Me. Absent when the experience has no conversations. */
  conversation?: ConversationController;
  reducedMotion?: boolean;
  createCanvas?: CanvasFactory;
  subscribe?: (listener: (event: InteractionEvent) => void) => () => void;
  subscribeEnd?: (listener: (event: InteractionEvent) => void) => () => void;
  now?: () => number;
  warn?: (message: string) => void;
}

export interface DiscoveryController {
  readonly state: DiscoveryState;
  readonly isOpen: boolean;
  /** Opens the Discovery of the story entity `slug`. False when there is none or it cannot open now. */
  open(slug: string): Promise<boolean>;
  close(): Promise<void>;
  events(): DiscoveryEvent[];
  update(deltaSeconds: number): void;
  dispose(): void;
}

const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export function createDiscoveryController(options: DiscoveryControllerOptions): DiscoveryController {
  const { director, nav, mic, listen, reading, bridge } = options;
  const warn = options.warn ?? ((m: string) => console.warn(`[WonderPages] ${m}`));
  const subscribe = options.subscribe ?? onInteraction;
  const subscribeEnd = options.subscribeEnd ?? onInteractionEnd;
  const now = options.now ?? (() => Date.now());

  let state: DiscoveryState = 'idle';
  let disposed = false;
  /** Invalidates an `open()` that is still loading when the controller is torn down or re-entered. */
  let token = 0;
  let current:
    | { view: DiscoveryView; discovery: CompiledDiscovery; sentenceId: string; index: number; micWasOn: boolean }
    | undefined;
  const lastTouch = new Map<string, number>();

  const record = (
    discovery: CompiledDiscovery,
    sentenceId: string,
    type: DiscoveryEvent['type'],
    target?: DiscoveryTarget,
  ): void => {
    bridge.record({
      discoveryId: discovery.id,
      word: discovery.word,
      sentenceId,
      type,
      ...(target ? { target } : {}),
      at: new Date().toISOString(),
    });
  };

  // --- Explore label ------------------------------------------------------------------------------

  const label: ExploreLabel = createExploreLabel({
    world: options.world,
    stageRoot: options.stageRoot,
    camera: options.camera,
    clearanceFor: (object) => (listen.hasButtonFor(object) ? LISTEN_CLEARANCE + 0.012 : 0),
    onExplore: (instanceId) => {
      const slug = slugOf(instanceId);
      label.hide();
      if (slug) void open(slug);
    },
    speaker: options.speaker,
    createCanvas: options.createCanvas,
  });

  function slugOf(instanceId: string): string | undefined {
    return director.getState().entities.find((e) => e.instanceIds.includes(instanceId))?.slug;
  }

  const offStart = subscribe((e) => {
    if (disposed || state !== 'idle' || options.isBlocked() || director.suspended) return;
    if (e.entityId === EXPLORE_ID) return; // pressing the pill is not touching the object
    const slug = slugOf(e.entityId);
    const pkg = options.getPackage();
    const discovery = slug && pkg ? findDiscovery(pkg, slug) : undefined;
    // An entity without a Discovery still gets its name panel (no Explore pill) when the host provides a name.
    const word = discovery?.word ?? (slug ? options.nameFor?.(slug) : undefined);
    const object = word ? options.getInstanceObject(e.entityId) : undefined;
    if (!word || !object) return;
    label.show({ key: e.entityId, object, word, ...(discovery ? {} : { explore: false }) }, e.type === 'grab');
  });
  const offEnd = subscribeEnd((e) => {
    if (label.key !== e.entityId) return;
    if (e.type === 'poke' && label.held) return; // the touch pointer lets go while the pinch still holds
    label.release();
  });
  const offWill = director.on('sentence-will-change', () => label.hide());
  const offSuspended = director.on('suspended', () => label.hide());

  // --- Open / close ---------------------------------------------------------------------------------

  const restoreReadingUi = (): void => {
    nav.setVisible(true);
    mic.setVisible(true);
    options.sentencePanel.plate.visible = director.getState().text !== undefined;
  };

  async function open(slug: string): Promise<boolean> {
    if (disposed || state !== 'idle' || options.isBlocked() || director.suspended) return false;
    const pkg = options.getPackage();
    const discovery = findDiscovery(pkg, slug);
    const st = director.getState();
    if (!pkg || !discovery || st.sentenceId === undefined) return false;
    const centre = resolveCentre(pkg, discovery, st.sentenceId, options.toSceneGraph);
    if (!centre) return false;

    state = 'opening';
    const myToken = ++token;
    label.hide();
    let view: DiscoveryView | undefined;
    // Eligible only when the package has an enabled character for exactly this entity.
    const characterId = pkg.characters?.find((c) => c.enabled === true && c.persona.entityRef === discovery.entityRef)?.persona.entityRef;
    const conversation =
      characterId && options.conversation?.canTalk(characterId) ? { controller: options.conversation, characterId } : undefined;
    try {
      view = await prepareDiscoveryView(
        {
          world: options.world,
          stageRoot: options.stageRoot,
          stage: options.stage,
          zone: options.zone,
          surface: options.surface,
          eyeHeight: options.eyeHeight,
          reducedMotion: options.reducedMotion,
          createCanvas: options.createCanvas,
          onBack: () => void close(),
          onInteract: (target) => onViewInteract(target),
          ...(conversation ? { conversation } : {}),
          subscribe: options.subscribe,
          subscribeEnd: options.subscribeEnd,
          warn,
        },
        { word: discovery.word, centre, visuals: resolveFactVisuals(pkg, discovery) },
      );
    } catch (err) {
      warn(`could not prepare the Discovery: ${errorText(err)}`);
    }
    // The child may have moved on, or the experience was torn down, while the models loaded.
    if (!view || disposed || myToken !== token || director.getState().sentenceId !== st.sentenceId || director.suspended) {
      view?.dispose();
      if (!disposed && myToken === token) state = 'idle';
      return false;
    }

    const micWasOn = reading.state === 'listening' || reading.state === 'connecting';
    try {
      reading.holdProgress(); // stops the microphone and parks the sentence's reading marks
      options.soundPlayer.stop();
      listen.clear();
      nav.setVisible(false);
      mic.setVisible(false);
      options.sentencePanel.plate.visible = false;
      await director.suspend();
      if (disposed || myToken !== token) throw new Error('closed while opening');
      view.show();
    } catch (err) {
      warn(`Discovery failed to open: ${errorText(err)}`);
      view.dispose();
      current = undefined;
      await restore({ index: st.index, micWasOn });
      state = 'idle';
      return false;
    }
    current = { view, discovery, sentenceId: st.sentenceId, index: st.index, micWasOn };
    state = 'open';
    record(discovery, st.sentenceId, 'opened');
    return true;
  }

  /** Resumes the reading scene and its controls. */
  async function restore(saved: { index: number; micWasOn: boolean }): Promise<void> {
    options.soundPlayer.stop();
    if (director.suspended) {
      const r = await director.resume(saved.index);
      if (!r.ok && r.code !== 'DISPOSED') warn(`could not resume reading: ${r.code}`);
    }
    if (disposed) return;
    restoreReadingUi();
    if (saved.micWasOn) reading.start().catch((err: unknown) => warn(`microphone did not restart: ${errorText(err)}`));
  }

  async function close(): Promise<void> {
    if (state !== 'open' || !current) return;
    state = 'closing';
    const c = current;
    current = undefined;
    token++;
    options.conversation?.cancel('exit'); // Back to Story ends any conversation first
    record(c.discovery, c.sentenceId, 'exited');
    try {
      c.view.dispose();
    } catch (err) {
      warn(`Discovery dispose failed: ${errorText(err)}`);
    }
    lastTouch.clear();
    await restore({ index: c.index, micWasOn: c.micWasOn });
    state = 'idle';
  }

  function onViewInteract(target: DiscoveryTarget): void {
    const c = current;
    if (!c) return;
    const key = `${target.kind}:${target.factIndex ?? ''}`;
    const t = now();
    if (t - (lastTouch.get(key) ?? -Infinity) < EVENT_THROTTLE_MS) return;
    lastTouch.set(key, t);
    record(c.discovery, c.sentenceId, 'interacted', target);
  }

  return {
    get state() {
      return state;
    },
    get isOpen() {
      return state === 'open' || state === 'opening' || state === 'closing';
    },
    open,
    close,
    events: () => bridge.events(),
    update(dt) {
      if (disposed) return;
      label.update(dt);
      if (state !== 'open' || !current) return;
      try {
        current.view.update(dt);
      } catch (err) {
        // A broken view must never strand the child: close it and go back to reading.
        warn(`Discovery view failed: ${errorText(err)}`);
        void close();
      }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      token++;
      offStart();
      offEnd();
      offWill();
      offSuspended();
      label.dispose();
      options.conversation?.cancel('exit');
      current?.view.dispose();
      current = undefined;
    },
  };
}
