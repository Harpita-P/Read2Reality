// startExperience: wires a generated Experience_Package into the running IWSDK world.
//
// Called by index.ts when the URL names a book and a page. It builds, in order: the stage root and
// lighting, the glTF loader and SentenceStage, the SceneDirector (with the generation-engine
// `toSceneGraph` projection), the SoundPlayer, the motion system, the status panel, the sentence
// panel with its Back/Next/Restart row, the word highlights and the contextual Listen buttons, the
// vocabulary activity runner (Spec 7: ActivityRunner, its own plan-mode stage and results); then
// it loads the package and shows the first sentence. Navigation is on by default (the old
// `controls=1` gate is no longer needed).
// The existing InteractionSystem, ChallengeSystem and PerformanceSystem are registered by index.ts
// unchanged. Nothing in here depends on a particular book: all content comes from the package.
//
// Never throws: failures are logged, shown as page text outside the headset, and as a neutral
// message in the headset.
import type { World } from '@iwsdk/core';
import type { ExperiencePackage } from '@wonderpages/shared';
import { DEFAULT_STAGE_CONFIG, toSceneGraph } from '@wonderpages/generation-engine/browser';
import {
  comfortZoneFromReachBox,
  layoutInstances,
  computeStagePose,
  entityDisplayName,
  DEFAULT_STAGE_POSE_CONFIG,
  relevantEntitySlugs,
  yawFromQuaternion,
} from '@wonderpages/xr-behaviors';
import { Quaternion, Vector3 } from 'three';
import { playCurrentSound } from '../audio/playCurrentSound';
import { createSoundPlayer, type SoundPlayer } from '../audio/SoundPlayer';
import { createSceneDirector, type SceneDirector, type SceneGraphProjector } from '../director/SceneDirector';
import { entityRegistry as defaultRegistry, type EntityRegistry } from '../EntityRegistry';
import { createGlbLoader, type GlbLoader } from '../GlbLoader';
import { addStageLighting } from '../stage/addStageLighting';
import { createSentenceStage, type InteractionMode } from '../stage/SentenceStage';
import { StageMotion, setActiveStageMotion } from '../stage/StageMotion';
import { createStageRoot } from '../stage/StageRoot';
import {
  createTerrain,
  createTerrainGrab,
  disposeTerrain,
  fitTerrain,
  resolveTerrainOptions,
  setActiveTerrainGrab,
  TERRAIN_DEFAULTS,
  type FootprintPoint,
} from '../environment';
import { createPreviewFramer } from '../preview/PreviewFramer';
import { setInstanceCountProvider } from '../systems/PerformanceSystem';
import { createActivityBridge } from '../activities/activityBridge';
import { createProgressReporter } from '../activities/reporter';
import { createActivityRunner, type ActivityRunner } from '../activities/ActivityRunner';
import { createActivityScene } from '../activities/ActivityScene';
import { createDiscoveryBridge } from '../discovery/discoveryBridge';
import { createConversationController } from '../conversation/ConversationController';
import { createDiscoveryController } from '../discovery/DiscoveryController';
import { createTouchToHear } from '../touchToHear/TouchToHear';
import { touchToHearAllowed } from '@wonderpages/xr-behaviors';
import { createStatusPanel, NEUTRAL_CONTINUE_MESSAGE, NEUTRAL_READY_MESSAGE } from '../ui/StatusPanel';
import { createListenButtons } from '../ui/ListenButtons';
import { createMicButton } from '../ui/MicButton';
import { createNavControls } from '../ui/NavControls';
import { createNarrationController, narrationAsSounds, type NarrationController } from '../narration/NarrationController';
import { createScribeRecognizer } from '../speech/ScribeRecognizer';
import { createSentencePanel, type SentencePanel } from '../ui/SentencePanel';
import {
  createExperienceClient,
  showPackageError,
  type ExperienceClient,
  type Selection,
} from './ExperienceClient';
import { setExperienceTick } from './ExperienceTickSystem';
import { createReadingProgression } from './readingProgression';
import { wireReading } from './readingWiring';
import './hooks';

/** A head lower than this (metres above the floor) is not a valid standing or seated pose. */
const MIN_VALID_HEAD_HEIGHT = 0.3;

export interface StartExperienceDeps {
  client?: ExperienceClient;
  loader?: GlbLoader;
  registry?: EntityRegistry;
  soundPlayer?: SoundPlayer;
  /** Defaults to `explore` (Read & Explore: everything grabbable). `plan` uses planned types. */
  interactionMode?: InteractionMode;
}

export interface ExperienceHandle {
  readonly director: SceneDirector;
  /** The sentence panel; Spec 6 reading aloud calls `highlight(span, 'speech')` on it. */
  readonly panel: SentencePanel;
  readonly soundPlayer: SoundPlayer;
  /** Runs the vocabulary activities (Spec 7). */
  readonly activities?: ActivityRunner;
  /** Applies to sentences shown afterwards. */
  setInteractionMode(mode: InteractionMode): void;
  /** Re-anchors the stage to the current head pose. False when there is no valid pose. */
  recenter(): boolean;
  teardown(): Promise<void>;
}

/**
 * The director's `toSceneGraph`: generation-engine's `toSceneGraph(plan, sentenceId, manifest)`,
 * called with the package's own plan and resolved asset manifest.
 */
export const projectSceneGraph: SceneGraphProjector = (plan, sentenceId, manifest) =>
  toSceneGraph(plan, sentenceId, manifest);

/**
 * Projector for Read & Explore: the generation-engine graph minus entities that exist only to serve
 * an activity (distractors, related-only). The plan is untouched, so `getSentence()` still returns
 * every activity. In `plan` mode the full graph is returned.
 */
export function createSceneGraphProjector(getMode: () => InteractionMode): SceneGraphProjector {
  return (plan, sentenceId, manifest) => {
    const projected = projectSceneGraph(plan, sentenceId, manifest);
    if (getMode() !== 'explore') return projected;
    const sentence = plan.sentences.find((s) => s.sentenceId === sentenceId);
    if (!sentence) return projected;
    const keep = relevantEntitySlugs(sentence);
    return {
      ...projected,
      graph: { ...projected.graph, entities: projected.graph.entities.filter((e) => keep.has(e.slug)) },
    };
  };
}

const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export async function startExperience(
  world: World,
  selection: Selection,
  deps: StartExperienceDeps = {},
): Promise<ExperienceHandle | undefined> {
  const { bookId, pageId } = selection;
  if (!bookId || !pageId) return undefined;

  const cleanups: Array<() => void | Promise<void>> = [];
  const teardownAll = async (): Promise<void> => {
    for (const fn of cleanups.splice(0).reverse()) {
      try {
        await fn();
      } catch (err) {
        console.warn('[WonderPages] experience teardown step failed:', errorText(err));
      }
    }
  };

  try {
    const client = deps.client ?? createExperienceClient();
    const registry = deps.registry ?? defaultRegistry;
    const zone = comfortZoneFromReachBox(DEFAULT_STAGE_CONFIG.reachBox);
    const surface = DEFAULT_STAGE_CONFIG.surfaceHeightMeters;
    const reducedMotion = selection.reducedMotion;

    // --- Stage, lighting, motion -------------------------------------------------------------
    const removeLighting = addStageLighting(world.scene);
    cleanups.push(removeLighting);
    const stageRoot = createStageRoot(world, { plannedSurfaceHeightMeters: surface });
    cleanups.push(() => stageRoot.dispose());
    // Non-immersive page only (before Enter VR): neutral background and a camera framed on the stage. It undoes
    // itself the moment an immersive session starts; see preview/PreviewFramer.ts.
    const previewFramer = createPreviewFramer(world, stageRoot.group);
    cleanups.push(() => previewFramer.dispose());
    const motion = new StageMotion({ reducedMotion });
    setActiveStageMotion(motion);
    cleanups.push(() => {
      setActiveStageMotion(undefined);
      motion.dispose();
    });

    // --- Loader, sentence stage, status panel --------------------------------------------------
    // Package file URLs are same-origin paths (`/api/experiences/...`); no asset base URL applies.
    const loader = deps.loader ?? createGlbLoader({ baseUrl: '' });
    const sentenceStage = createSentenceStage({ world, stageRoot, loader, registry, zone,
      motion,
      reducedMotion,
      interactionMode: deps.interactionMode ?? 'explore',
    });
    const setMode = (m: InteractionMode): void => sentenceStage.setInteractionMode(m);
    const statusPanel = createStatusPanel({
      stageRoot,
      position: { x: 0, y: surface + 0.5, z: (zone.minZ + zone.maxZ) / 2 },
      reducedMotion,
    });
    cleanups.push(() => statusPanel.dispose());

    // --- Director ------------------------------------------------------------------------------
    const director = createSceneDirector({
      stage: sentenceStage,
      toSceneGraph: createSceneGraphProjector(() => sentenceStage.getInteractionMode()),
      loadingIndicator: statusPanel,
      animate: true,
    });
    cleanups.push(() => director.dispose());
    director.on('sentence-will-change', () => statusPanel.clearMessage());
    director.on('error', (e) => {
      // Details to the console only; the child sees a calm message.
      console.warn(`[WonderPages] sentence problem (${e.code}): ${e.message}`);
      statusPanel.showMessage(NEUTRAL_CONTINUE_MESSAGE);
    });
    setInstanceCountProvider(() => director.getState().entities.reduce((n, e) => n + e.instanceIds.length, 0));
    cleanups.push(() => setInstanceCountProvider(undefined));

    // --- Sentence panel, navigation row, highlights --------------------------------------------
    // The panel's origin is the navigation row, just under the top of the comfort zone.
    const panel = createSentencePanel({
      world,
      stageRoot,
      zone,
      eyeHeight: surface + DEFAULT_STAGE_POSE_CONFIG.headToSurfaceMeters,
      navRowHeight: zone.maxHeight - 0.1,
      reducedMotion,
    });
    cleanups.push(() => panel.dispose());
    let activities: ActivityRunner | undefined;
    const nav = createNavControls({
      world,
      mount: panel.mount,
      y: 0,
      director,
      onActivities: () => void activities?.start(),
    });
    nav.setActivitiesVisible(false); // shown once the package has runnable activities
    cleanups.push(() => nav.dispose());

    // --- Sound ---------------------------------------------------------------------------------
    const soundPlayer = deps.soundPlayer ?? createSoundPlayer();
    cleanups.push(() => soundPlayer.dispose());
    const listen = createListenButtons({ world, stageRoot, camera: world.camera, soundPlayer });
    cleanups.push(() => listen.dispose());
    let loadedPkg: ExperiencePackage | undefined;
    cleanups.push(
      wireReading({
        director,
        panel,
        listen,
        getInstanceObject: (id) => sentenceStage.getInstanceObject(id),
        getPackage: () => loadedPkg,
      }),
    );

    // --- Live reading aloud (mic only opens when the mic button is poked) ---------------------
    const recognizer = createScribeRecognizer();
    cleanups.push(() => recognizer.stop());
    let progression: ReturnType<typeof createReadingProgression> | undefined;
    const mic = createMicButton({
      world,
      mount: panel.mount,
      y: 0,
      onToggle: () => void progression?.toggle(),
    });
    cleanups.push(() => mic.dispose());
    progression = createReadingProgression({
      director,
      panel,
      recognizer,
      soundPlayer,
      onPageRead: () => activities?.showReadingComplete(),
      onSpeechState: (s) => mic.setState(s),
      onSessionEnd: (listener) => {
        world.renderer.xr.addEventListener('sessionend', listener);
        return () => world.renderer.xr.removeEventListener('sessionend', listener);
      },
    });
    cleanups.push(() => progression?.dispose());
    // --- Read Aloud narration --------------------------------------------------------------------
    // The button appears only for sentences with narration; playback is always child-initiated.
    const narration: NarrationController = createNarrationController({
      world,
      mount: panel.mount,
      director,
      panel,
      soundPlayer,
      reading: { start: () => progression!.start(), stop: () => progression!.stop(), get state() { return progression!.state; } },
      getPackage: () => loadedPkg,
      onSessionEnd: (listener) => {
        world.renderer.xr.addEventListener('sessionend', listener);
        return () => world.renderer.xr.removeEventListener('sessionend', listener);
      },
      reducedMotion,
    });
    cleanups.push(() => narration.dispose());

    // --- Vocabulary activities (Spec 7) ---------------------------------------------------------
    // Their own stage (plan mode, same loader, registry and motion) so the Read & Explore stage's
    // mode is never touched. The director is suspended while they run, so entity ids never overlap.
    const activityStage = createSentenceStage({
      world,
      stageRoot,
      loader,
      registry,
      zone,
      reducedMotion,
      motion,
      interactionMode: 'plan',
    });
    const activityScene = createActivityScene({
      world,
      stage: activityStage,
      stageGroup: stageRoot.group,
      toSceneGraph: projectSceneGraph,
      getPackage: () => loadedPkg,
    });
    const activityBridge = createActivityBridge({ bookId, pageId });
    const progressReporter = createProgressReporter({ bookId, pageId });
    const flushProgress = (): void => void progressReporter.flush();
    world.renderer.xr.addEventListener('sessionend', flushProgress);
    cleanups.push(() => {
      world.renderer.xr.removeEventListener('sessionend', flushProgress);
      progressReporter.dispose();
    });
    activities = createActivityRunner({
      world,
      stageRoot,
      director,
      sentencePanel: panel,
      nav,
      mic,
      listen,
      stopReading: () => {
        narration.stop({ restoreMic: false });
        progression?.stop();
      },
      scene: activityScene,
      soundPlayer,
      motion,
      camera: world.camera,
      getPackage: () => loadedPkg,
      results: activityBridge,
      reporter: progressReporter,
      zone,
      reducedMotion,
    });
    const activityRunner = activities;
    cleanups.push(() => activityRunner.dispose());

    // --- Word Discovery (Spec 7B) ---------------------------------------------------------------
    // Its own explore-mode stage (same loader, registry and motion). Packages without discoveries
    // never get an Explore label. Activities and Discovery are mutually exclusive.
    const discoveryStage = createSentenceStage({
      world,
      stageRoot,
      loader,
      registry,
      zone,
      motion,
      interactionMode: 'explore',
    });
    // Talk to Me: its own speech session, separate from reading. It stops Read Aloud, Listen sounds and
    // (as a guard) the reading mic when a conversation starts; Discovery restores the reading UI on exit.
    const conversation = createConversationController({
      bookId,
      pageId,
      getPackage: () => loadedPkg,
      suspendOthers: () => {
        narration.stop({ restoreMic: false });
        soundPlayer.stop();
        if (progression && (progression.state === 'listening' || progression.state === 'connecting')) progression.stop();
      },
      onSessionEnd: (listener) => {
        world.renderer.xr.addEventListener('sessionend', listener);
        return () => world.renderer.xr.removeEventListener('sessionend', listener);
      },
    });
    cleanups.push(() => conversation.dispose());
    // Touch-to-hear: a poke on any shown entity shows its name panel (the label below) and speaks its name.
    // Its own audio context, so Listen sounds, Read Aloud and conversation audio are never touched.
    const pronunciationPlayer = createSoundPlayer();
    pronunciationPlayer.setGain(0.85);
    cleanups.push(() => pronunciationPlayer.dispose());
    let touchToHear: ReturnType<typeof createTouchToHear> | undefined;
    const discovery = createDiscoveryController({
      world,
      stageRoot,
      director,
      sentencePanel: panel,
      nav,
      mic,
      listen,
      // Narration holds the mic closed while it plays: report that as "was listening" so Discovery
      // restores it afterwards, and stop narration before the reading progress is parked.
      reading: {
        start: () => progression!.start(),
        holdProgress: () => {
          narration.stop({ restoreMic: false });
          progression!.holdProgress();
        },
        get state() {
          return narration.micSuspended ? 'listening' : progression!.state;
        },
      },
      stage: discoveryStage,
      soundPlayer,
      camera: world.camera,
      zone,
      surface,
      eyeHeight: surface + DEFAULT_STAGE_POSE_CONFIG.headToSurfaceMeters,
      toSceneGraph: projectSceneGraph,
      getPackage: () => loadedPkg,
      getInstanceObject: (id) => sentenceStage.getInstanceObject(id),
      isBlocked: () => activityRunner.view !== 'idle',
      nameFor: (slug) => (loadedPkg ? entityDisplayName(loadedPkg.plan, slug) : undefined),
      speaker: {
        canSpeak: (id) => touchToHear?.canSpeak(id) ?? false,
        speaking: (id) => touchToHear?.speaking(id) ?? false,
        onSpeak: (id) => touchToHear?.speak(id),
      },
      bridge: createDiscoveryBridge({ bookId, pageId }),
      conversation,
      reducedMotion,
    });
    cleanups.push(() => discovery.dispose());
    touchToHear = createTouchToHear({
      player: pronunciationPlayer,
      getPackage: () => loadedPkg,
      slugOf: (instanceId) => director.getState().entities.find((e) => e.instanceIds.includes(instanceId))?.slug,
      // Off while an assessed activity runs (so a name is never spoken as a hint), and while Discovery owns the stage.
      enabled: () => touchToHearAllowed(activityRunner.view, { discoveryOpen: discovery.state !== 'idle', directorSuspended: director.suspended }),
      activeVoices: () => ({
        narration: narration.state !== 'idle',
        conversation: conversation.state !== 'idle',
        sound: soundPlayer.isPlaying(),
        recognition: progression?.state === 'listening' || progression?.state === 'connecting',
      }),
    });
    cleanups.push(() => touchToHear?.dispose());

    // --- Head anchoring and session start ------------------------------------------------------
    const xr = world.renderer.xr;
    const head = new Vector3();
    const headRotation = new Quaternion();
    let anchorPending = false;

    /** Recenters from the current head pose if one is available. */
    const recenter = (): boolean => {
      if (!xr.isPresenting) return false;
      world.camera.updateWorldMatrix(true, false);
      world.camera.getWorldPosition(head);
      world.camera.getWorldQuaternion(headRotation);
      if (![head.x, head.y, head.z].every(Number.isFinite) || head.y < MIN_VALID_HEAD_HEIGHT) return false;
      stageRoot.recenter(
        computeStagePose({
          position: { x: head.x, y: head.y, z: head.z },
          yawRadians: yawFromQuaternion(headRotation),
        }),
      );
      return true;
    };

    const onSessionStart = (): void => {
      // This handler runs inside the XR entry gesture: create and resume the audio context now.
      void soundPlayer.unlock();
      void pronunciationPlayer.unlock();
      anchorPending = true; // place the stage once, after the first valid viewer pose
    };
    xr.addEventListener('sessionstart', onSessionStart);
    cleanups.push(() => xr.removeEventListener('sessionstart', onSessionStart));
    if (xr.isPresenting) onSessionStart(); // the session may have started before this ran

    setExperienceTick((delta) => {
      previewFramer.update(delta);
      statusPanel.update(delta);
      panel.update(delta);
      listen.update();
      narration.update(delta);
      activityRunner.update(delta);
      discovery.update(delta);
      touchToHear?.update();
      if (anchorPending && recenter()) anchorPending = false;
    });
    cleanups.push(() => setExperienceTick(undefined));

    // --- Debug hooks ---------------------------------------------------------------------------
    window.__wonderpages = {
      director,
      next: () => director.next(),
      previous: () => director.previous(),
      restart: () => director.restart(),
      goTo: (index) => director.goTo(index),
      playSound: (soundId) => playCurrentSound(director, soundPlayer, soundId),
      recenter,
      activities: {
        results: () => activityRunner.results(),
        current: () => activityRunner.current(),
        // Never while a Discovery is open: the two own the stage separately.
        start: () => (discovery.isOpen ? Promise.resolve() : activityRunner.start()),
        skip: () => activityRunner.skip(),
      },
      discovery: {
        events: () => discovery.events(),
        open: (slug) => discovery.open(slug),
        close: () => discovery.close(),
        get state() {
          return discovery.state;
        },
      },
      conversation: {
        get state() {
          return conversation.state;
        },
        talk: (id) => conversation.talk(id),
        ask: () => conversation.ask(),
        cancel: () => conversation.cancel('user'),
        events: () => conversation.events(),
      },
      narration: {
        play: () => narration.play(),
        stop: () => narration.stop(),
        get state() {
          return narration.state;
        },
      },
      speech: {
        start: () => progression!.start(),
        stop: () => progression!.stop(),
        get state() {
          return recognizer.state;
        },
      },
    };
    cleanups.push(() => {
      delete window.__wonderpages;
    });

    // --- Load the package ----------------------------------------------------------------------
    // The neutral message is up while the package downloads (a few small JSON files).
    statusPanel.showMessage(NEUTRAL_READY_MESSAGE);
    const loaded = await client.load(bookId, pageId);
    if (!loaded.ok) {
      showPackageError(loaded.error); // page text outside the headset, details in the console
      return { director, panel, soundPlayer, activities, setInteractionMode: setMode, recenter, teardown: teardownAll };
    }
    loadedPkg = loaded.pkg;
    touchToHear?.refresh();
    soundPlayer.load({ ...loaded.pkg.sounds, ...narrationAsSounds(loaded.pkg) });
    activityRunner.refresh();
    const count = loaded.pkg.plan.sentences.length;
    const start = selection.sentence !== undefined && selection.sentence < count ? selection.sentence : 0;
    statusPanel.clearMessage();
    // Decorative terrain: one per page, sized from every sentence's laid-out footprint. Its top face is at
    // the planned surface height (where entity bases already are), so no entity is moved.
    const terrainOptions = resolveTerrainOptions(loaded.pkg.environment, window.location.search);
    if (terrainOptions) {
      try {
        const points: FootprintPoint[] = [];
        for (const sentence of loaded.pkg.plan.sentences) {
          for (const e of projectSceneGraph(loaded.pkg.plan, sentence.sentenceId, loaded.pkg.assets).graph.entities) {
            const fp = e.footprint ?? { widthMeters: 0, depthMeters: 0 };
            const count = Math.max(1, Math.min(6, Math.floor(e.instanceCount ?? 1)));
            for (const p of layoutInstances({ position: e.position, footprint: fp, instanceCount: count }, zone)) {
              points.push({ x: p.x, z: p.z, width: count > 1 ? 0.2 : Math.max(fp.widthMeters, 0.2), depth: Math.max(fp.depthMeters, 0.2) });
            }
          }
        }
        const fit = fitTerrain(points);
        const terrain = createTerrain({ ...terrainOptions, radiusX: fit.radiusX, radiusZ: fit.radiusZ });
        terrain.position.set(fit.cx, surface - 0.002, fit.cz);
        stageRoot.attachChild(terrain);
        cleanups.push(() => disposeTerrain(terrain));
        // The rim of the terrain is the handle for the whole experience (the stage root is the anchor).
        const terrainGrab = createTerrainGrab({
          world,
          stageRoot,
          seed: terrainOptions.seed ?? TERRAIN_DEFAULTS.seed,
          radiusX: fit.radiusX,
          radiusZ: fit.radiusZ,
          centre: { x: fit.cx, z: fit.cz },
          surfaceLocalY: surface - 0.002,
        });
        setActiveTerrainGrab(terrainGrab);
        cleanups.push(() => {
          setActiveTerrainGrab(undefined);
          terrainGrab.dispose();
        });
      } catch (err) {
        console.warn('[WonderPages] terrain skipped:', errorText(err));
      }
    }
    const result = await director.load(loaded.pkg, start);
    if (!result.ok && result.code !== 'DISPOSED') {
      console.warn(`[WonderPages] could not show the first sentence: ${result.code}`);
      statusPanel.showMessage(NEUTRAL_READY_MESSAGE);
    }
    return { director, panel, soundPlayer, activities, setInteractionMode: setMode, recenter, teardown: teardownAll };
  } catch (err) {
    console.error('[WonderPages] experience setup failed:', err);
    await teardownAll();
    return undefined;
  }
}
