// ActivityRunner: runs the page's vocabulary activities one after another.
//
// Flow: Read & Explore -> (page read, or the "Activities" pill) -> director.suspend() hides the
// sentence -> one controller per item, in category order (spatial, word building, listen, color;
// legacy see-and-speak is skipped by `buildActivityItems`) -> page-complete screen -> back to the
// story (director.resume()). The pure order/progress/attempt/result logic is the Activity_Sequencer
// in xr-behaviors; this file wires it to panels, buttons and controllers.
//
// Item states: running (controller active) -> done (the sequencer already recorded and advanced;
// the child sees positive feedback and presses Next at their own pace). `pending` marks the done
// state, so Back and Restart act on the item on screen, not on the one after it. Retries never
// restart the sequence: a wrong answer only adds an attempt.
//
// Controllers for categories without an entry in `controllers.ts` (Task 4: word building, color &
// paint) are replaced by a "Coming soon" placeholder so the runner works end to end.
import type { World } from '@iwsdk/core';
import { WORD_BUILDING_PROMPT, type ActivityResult, type CompiledActivity, type ExperiencePackage } from '@wonderpages/shared';
import {
  buildActivityItems,
  buildOutcome,
  createActivitySequencer,
  type ActivityItem,
  type ActivitySequencer,
  type ResultsStore,
} from '@wonderpages/xr-behaviors';
import type { Camera } from 'three';
import type { SoundPlayer } from '../audio/SoundPlayer';
import type { SceneDirector } from '../director/SceneDirector';
import type { ActivityStatus } from '../experience/hooks';
import type { StageMotion } from '../stage/StageMotion';
import type { StageRoot } from '../stage/StageRoot';
import { onInteraction, onInteractionEnd, type InteractionEvent } from '../systems/InteractionSystem';
import type { CanvasFactory } from '../ui/canvasLabel';
import type { PillOptions } from '../ui/glyphs';
import type { ListenButtons } from '../ui/ListenButtons';
import type { MicButton } from '../ui/MicButton';
import type { NavControls } from '../ui/NavControls';
import type { SentencePanel } from '../ui/SentencePanel';
import { ACCESSORY_ROW_Y, createActivityPanel, type PanelContent, type RowButtonSpec } from './ActivityPanel';
import type { ActivityScene } from './ActivityScene';
import { createComingSoonController } from './ComingSoonController';
import { defaultControllerFactories } from './controllers';
import { createGlowEffects } from './effects';
import type { ProgressReporter } from './reporter';
import type {
  ActivityContext,
  ActivityController,
  ActivityPanelHandle,
  ControllerFactory,
  FeedbackTone,
} from './types';

export type ActivityView = ActivityStatus['view'];

export interface ActivityRunnerOptions {
  world: World;
  stageRoot: Pick<StageRoot, 'group' | 'childOptions' | 'attachChild'>;
  director: Pick<SceneDirector, 'suspend' | 'resume' | 'suspended' | 'on' | 'getState'>;
  /** The Read & Explore panel: the runner borrows its group and hides its plate. */
  sentencePanel: Pick<SentencePanel, 'group' | 'mount' | 'plate'>;
  nav: Pick<NavControls, 'setVisible' | 'setActivitiesVisible'>;
  mic: Pick<MicButton, 'setVisible'>;
  listen: Pick<ListenButtons, 'clear'>;
  /** Stops live reading (closes the microphone). */
  stopReading(): void;
  scene: ActivityScene;
  soundPlayer: Pick<SoundPlayer, 'play' | 'unlock' | 'isPlaying'>;
  motion: StageMotion;
  camera: Pick<Camera, 'getWorldPosition' | 'updateWorldMatrix'>;
  getPackage(): ExperiencePackage | undefined;
  results: { store: ResultsStore; save(): void };
  zone: { minX: number; maxX: number };
  reducedMotion?: boolean;
  /** Overrides or extends the default category -> controller map. */
  controllers?: Partial<Record<ActivityItem['type'], ControllerFactory>>;
  subscribe?: (listener: (event: InteractionEvent) => void) => () => void;
  subscribeEnd?: (listener: (event: InteractionEvent) => void) => () => void;
  createCanvas?: CanvasFactory;
  /** Receives every judged answer (Spec 9). Failures never reach the activity flow. */
  reporter?: Pick<ProgressReporter, 'add' | 'flush'>;
}

export interface ActivityRunner {
  readonly view: ActivityView;
  /** True when the loaded page has at least one runnable activity. */
  hasActivities(): boolean;
  /** Re-reads the plan (call after the package loads): shows or hides the "Activities" pill. */
  refresh(): void;
  /** Enters the activities from the first item (suspends reading). */
  start(): Promise<void>;
  /** Shows the "You read the whole page!" panel (no-op while activities run or none exist). */
  showReadingComplete(): void;
  /** Leaves the activities and resumes Read & Explore (`readAgain` resumes at the first sentence). */
  stop(options?: { readAgain?: boolean }): Promise<void>;
  /** Skips the current item, or moves on after a finished one. */
  skip(): void;
  results(): ActivityResult[];
  current(): ActivityStatus;
  update(deltaSeconds: number): void;
  dispose(): void;
}

const FILL = '#5f86d9';
const GREEN = '#3f9a6a';
const INK = '#ffffff';
const STORY_WIDTH = 0.29;
const BUTTON_WIDTH = 0.2;

const storyButton: RowButtonSpec = {
  id: 'story',
  width: STORY_WIDTH,
  face: { text: 'Back to story', glyph: 'book', glyphSide: 'left', fill: FILL, ink: INK },
};

const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export function createActivityRunner(options: ActivityRunnerOptions): ActivityRunner {
  const { director, nav, mic, listen } = options;
  const subscribe = options.subscribe ?? onInteraction;
  const subscribeEnd = options.subscribeEnd ?? onInteractionEnd;
  const store = options.results.store;

  const panel = createActivityPanel({
    world: options.world,
    panel: options.sentencePanel,
    motion: options.motion,
    createCanvas: options.createCanvas,
    onAction: (id) => onAction(id),
  });
  const glow = createGlowEffects({ reducedMotion: options.reducedMotion });
  const updaters = new Set<(dt: number) => void>();
  /** Unsubscribes handed out through the context; run when the controller is disposed. */
  let contextCleanups: Array<() => void> = [];

  let view: ActivityView = 'idle';
  let sequencer: ActivitySequencer | undefined;
  let controller: ActivityController | undefined;
  /** The item on screen is finished (or skipped); the sequencer has already moved on. */
  let pending = false;
  /** Invalidates async work (controller start, suspend) from an earlier screen. */
  let token = 0;
  let starting = false;
  let disposed = false;
  let content: PanelContent = { title: '' };

  const warn = (m: string): void => console.warn(`[WonderPages] ${m}`);
  // Progress outcomes (Spec 9): every logged attempt becomes one AttemptOutcome for the reporter.
  const flushProgress = (): void => {
    try { void options.reporter?.flush(); } catch { /* silent */ }
  };
  const offLog = store.onLog((entry) => {
    try {
      const item = sequencer?.items().find((i) => i.id === entry.activityId);
      const outcome = item ? buildOutcome(item, entry) : undefined;
      if (outcome) options.reporter?.add(outcome);
    } catch {
      // silent: reporting never disturbs the child's activity
    }
  });

  // --- Plan lookups ------------------------------------------------------------------------------

  const plannedItems = (): ActivityItem[] => {
    const pkg = options.getPackage();
    return pkg ? buildActivityItems(pkg.plan.sentences) : [];
  };
  const hasActivities = (): boolean => plannedItems().length > 0;

  const compiledFor = (pkg: ExperiencePackage, item: ActivityItem): CompiledActivity | undefined =>
    pkg.plan.sentences.find((s) => s.sentenceId === item.sentenceId)?.activities.find((a) => a.id === item.id);

  const promptOf = (a: CompiledActivity): { title: string; subtitle?: string } => {
    if (a.category === 'spatial-placement' && a.question) return { title: a.question, subtitle: a.prompt };
    // Whatever an (older) package carries, the spelling question never names the word.
    if (a.category === 'word-building') return { title: WORD_BUILDING_PROMPT, subtitle: a.cue ?? 'Build the word for this picture!' };
    const prompt = 'prompt' in a && typeof a.prompt === 'string' ? a.prompt : undefined;
    return { title: prompt ?? 'Let’s play!' };
  };

  // --- Reading UI (the Read & Explore row, mic and sentence plate) -----------------------------------

  const hideReadingUi = (): void => {
    options.stopReading();
    listen.clear();
    nav.setVisible(false);
    mic.setVisible(false);
    options.sentencePanel.plate.visible = false;
  };
  const showReadingUi = (): void => {
    nav.setVisible(true);
    mic.setVisible(true);
    options.sentencePanel.plate.visible = director.getState().text !== undefined;
  };

  // --- Rows ------------------------------------------------------------------------------------------

  /** 0-based index of the item on screen. */
  const displayedIndex = (): number => {
    if (!sequencer) return 0;
    const p = sequencer.progress();
    const cur = sequencer.isFinished() ? p.total : p.index - 1;
    return pending ? cur - 1 : cur;
  };

  const activityRow = (): RowButtonSpec[] => {
    const back: PillOptions = {
      text: 'Back',
      glyph: 'arrow-left',
      glyphSide: 'left',
      fill: FILL,
      ink: INK,
      alpha: displayedIndex() > 0 ? 1 : 0.45,
    };
    const skip: PillOptions = pending
      ? { text: 'Next', glyph: 'arrow-right', glyphSide: 'right', fill: GREEN, ink: INK }
      : { text: 'Skip', glyph: 'arrow-right', glyphSide: 'right', fill: FILL, ink: INK };
    return [
      storyButton,
      { id: 'back', width: BUTTON_WIDTH, face: back },
      { id: 'skip', width: BUTTON_WIDTH, face: skip },
      { id: 'restart', width: BUTTON_WIDTH, face: { text: 'Restart', glyph: 'restart', glyphSide: 'right', fill: FILL, ink: INK } },
    ];
  };

  // --- Controller lifecycle --------------------------------------------------------------------------

  function disposeController(): void {
    const c = controller;
    controller = undefined;
    for (const off of contextCleanups.splice(0)) off();
    updaters.clear();
    glow.dispose(); // put the original materials back before the instances go
    try {
      c?.dispose();
    } catch (err) {
      warn(`activity dispose failed: ${errorText(err)}`);
    }
    options.scene.disposeAll();
  }

  function buildContext(item: ActivityItem, compiled: CompiledActivity, pkg: ExperiencePackage, myToken: number): ActivityContext {
    const alive = (): boolean => myToken === token && !disposed;
    const track = (off: () => void): (() => void) => {
      contextCleanups.push(off);
      return off;
    };
    const handle: ActivityPanelHandle = {
      setPrompt(text, subtitle) {
        if (!alive()) return;
        content = { ...content, title: text, subtitle };
        panel.setContent(content);
      },
      setFeedback(text, tone: FeedbackTone = 'neutral') {
        if (alive()) panel.setFeedback(text, tone);
      },
      mount: panel.mount,
      accessoryY: ACCESSORY_ROW_Y,
    };
    return {
      item,
      compiled,
      pkg,
      world: options.world,
      stageRoot: options.stageRoot,
      scene: options.scene,
      panel: handle,
      soundPlayer: options.soundPlayer,
      motion: options.motion,
      glow,
      camera: options.camera,
      zone: options.zone,
      reducedMotion: options.reducedMotion ?? false,
      onInteraction: (l) => track(subscribe(l)),
      onInteractionEnd: (l) => track(subscribeEnd(l)),
      onUpdate: (l) => {
        updaters.add(l);
        return track(() => void updaters.delete(l));
      },
      recordHint: () => (alive() ? sequencer?.recordHint() : undefined),
      recordReplay: () => (alive() ? sequencer?.recordReplay() : undefined),
    };
  }

  // --- Screens ---------------------------------------------------------------------------------------

  async function showCurrent(): Promise<void> {
    const myToken = ++token;
    disposeController();
    if (!sequencer || disposed) return;
    if (sequencer.isFinished()) return showPageComplete();

    const item = sequencer.current()!;
    const pkg = options.getPackage();
    const compiled = pkg ? compiledFor(pkg, item) : undefined;
    if (!pkg || !compiled) {
      warn(`activity ${item.id} is not in the plan; skipping`);
      sequencer.skip();
      options.results.save();
      return showCurrent();
    }

    view = 'running';
    pending = false;
    content = { header: sequencer.progress().label, ...promptOf(compiled) };
    panel.setContent(content);
    panel.setFeedback(undefined);
    panel.setRow(activityRow());

    const factory = options.controllers?.[item.type] ?? defaultControllerFactories[item.type] ?? createComingSoonController;
    const c = factory();
    controller = c;
    const live = (): boolean => myToken === token && controller === c && !disposed;
    c.onAttempt = (correct, info) => {
      if (live()) sequencer?.recordAttempt(correct, info);
    };
    c.onComplete = () => {
      if (live() && !pending) completeCurrent();
    };
    c.onUnavailable = () => {
      if (live() && !pending) markUnavailable();
    };
    try {
      await c.start(buildContext(item, compiled, pkg, myToken));
    } catch (err) {
      warn(`activity ${item.id} failed to start: ${errorText(err)}`);
      if (live() && !pending) markUnavailable();
    }
  }

  function completeCurrent(): void {
    if (!sequencer || pending) return;
    sequencer.complete();
    options.results.save();
    flushProgress();
    pending = true;
    panel.setRow(activityRow()); // Skip becomes a green Next
  }

  function markUnavailable(): void {
    if (!sequencer || pending) return;
    sequencer.skip(); // recorded as skipped, so the parent can see it was not played
    options.results.save();
    pending = true;
    panel.setFeedback('Let’s try the next one!', 'neutral');
    panel.setRow(activityRow());
  }

  function showPageComplete(): void {
    view = 'page-complete';
    pending = false;
    content = { title: 'Page complete! ⭐', subtitle: 'You finished all the activities. Great job!' };
    panel.setContent(content);
    panel.setFeedback(undefined);
    panel.setRow([
      storyButton,
      { id: 'again', width: STORY_WIDTH, face: { text: 'Read again', glyph: 'restart', glyphSide: 'right', fill: GREEN, ink: INK } },
    ]);
    panel.celebrate();
  }

  // --- Navigation ------------------------------------------------------------------------------------

  /** Moves the sequencer back onto the item on screen after it finished. */
  function toDisplayed(): void {
    if (pending && sequencer) {
      sequencer.back();
      pending = false;
    }
  }

  function skip(): void {
    if (!sequencer || view !== 'running') return;
    if (pending) {
      pending = false; // Next: the sequencer already moved on
    } else {
      sequencer.skip();
      options.results.save();
      flushProgress();
    }
    void showCurrent();
  }

  function back(): void {
    if (!sequencer || view !== 'running' || displayedIndex() <= 0) return;
    toDisplayed();
    sequencer.back();
    void showCurrent();
  }

  function restartItem(): void {
    if (!sequencer || view !== 'running') return;
    toDisplayed();
    sequencer.restart(); // attempts and assistance start over; results are untouched
    void showCurrent();
  }

  async function start(): Promise<void> {
    if (disposed || starting) return;
    const items = plannedItems();
    if (items.length === 0) return;
    starting = true;
    const myToken = ++token;
    try {
      disposeController();
      panel.hide();
      hideReadingUi();
      view = 'running';
      await director.suspend();
      if (disposed || myToken !== token) return;
      store.clear();
      sequencer = createActivitySequencer(items, store);
      pending = false;
      await showCurrent();
    } catch (err) {
      warn(`could not start the activities: ${errorText(err)}`);
    } finally {
      starting = false;
    }
  }

  async function stop(opts: { readAgain?: boolean } = {}): Promise<void> {
    if (disposed) return;
    token++;
    disposeController();
    panel.hide();
    sequencer = undefined;
    pending = false;
    view = 'idle';
    showReadingUi();
    if (director.suspended) {
      const r = await director.resume(opts.readAgain ? 0 : undefined);
      if (!r.ok && r.code !== 'DISPOSED') warn(`could not resume reading: ${r.code}`);
    }
  }

  function showReadingComplete(): void {
    if (disposed || view !== 'idle' || director.suspended || !hasActivities()) return;
    view = 'reading-complete';
    options.stopReading();
    nav.setVisible(false);
    mic.setVisible(false);
    options.sentencePanel.plate.visible = false;
    content = { title: 'You read the whole page!', subtitle: 'Ready to practise the words?' };
    panel.setContent(content);
    panel.setFeedback(undefined);
    panel.setRow([
      { id: 'keep', width: STORY_WIDTH, face: { text: 'Keep reading', glyph: 'book', glyphSide: 'left', fill: FILL, ink: INK } },
      { id: 'start', width: STORY_WIDTH, face: { text: 'Start Activities', glyph: 'star', glyphSide: 'left', fill: GREEN, ink: INK } },
    ]);
    panel.celebrate();
  }

  function dismissReadingComplete(): void {
    if (view !== 'reading-complete') return;
    view = 'idle';
    panel.hide();
    showReadingUi();
  }

  function onAction(id: string): void {
    switch (id) {
      case 'story':
        void stop();
        break;
      case 'again':
        void stop({ readAgain: true });
        break;
      case 'back':
        back();
        break;
      case 'skip':
        skip();
        break;
      case 'restart':
        restartItem();
        break;
      case 'start':
        void start();
        break;
      case 'keep':
        dismissReadingComplete();
        break;
    }
  }

  // The last sentence's Next press and a finished reading both end here.
  const offEnd = director.on('end-reached', () => showReadingComplete());
  const offWill = director.on('sentence-will-change', () => dismissReadingComplete());

  return {
    get view() {
      return view;
    },
    hasActivities,
    refresh() {
      nav.setActivitiesVisible(hasActivities());
    },
    start,
    showReadingComplete,
    stop,
    skip,
    results: () => store.all(),
    current() {
      const total = sequencer?.items().length ?? plannedItems().length;
      const item = view === 'running' && sequencer ? sequencer.items()[displayedIndex()] : undefined;
      return {
        view,
        total,
        ...(item
          ? { id: item.id, type: item.type, targetWord: item.targetWord, index: displayedIndex() + 1 }
          : {}),
      };
    },
    update(dt) {
      if (disposed) return;
      panel.update(dt);
      glow.update(dt);
      for (const u of [...updaters]) u(dt);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      token++;
      offEnd();
      offWill();
      offLog();
      flushProgress();
      disposeController();
      panel.dispose();
    },
  };
}
