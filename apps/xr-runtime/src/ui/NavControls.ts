// NavControls: "Back", "Next" and "Restart" buttons for Read & Explore (until speech progression,
// Spec 6, drives the story). They sit in a row under the sentence panel and are poked through the
// InteractionSystem event stream. Each has an icon and a word. An "Activities" pill sits at the left
// end of the row (mirroring the mic button on the right) and enters the vocabulary activities.
import type { SceneDirector, DirectorState } from '../director/SceneDirector';
import type { StageRoot, StageWorld } from '../stage/StageRoot';
import { onInteraction, type InteractionEvent } from '../systems/InteractionSystem';
import type { CanvasFactory } from './canvasLabel';
import { createPillButton, type PillButton } from './PillButton';

export type NavAction = 'previous' | 'next' | 'restart';

export const NAV_IDS: Readonly<Record<NavAction, string>> = {
  previous: 'wp-nav-previous',
  next: 'wp-nav-next',
  restart: 'wp-nav-restart',
};

export const ACTIVITIES_ID = 'wp-nav-activities';
export const ACTIVITIES_BUTTON_WIDTH = 0.29;
export const NAV_BUTTON_WIDTH = 0.2;
export const NAV_BUTTON_HEIGHT = 0.07;
export const NAV_GAP = 0.025;

const FILL = '#5f86d9';
const INK = '#ffffff';
const FACES = {
  previous: { text: 'Back', glyph: 'arrow-left', glyphSide: 'left' },
  next: { text: 'Next', glyph: 'arrow-right', glyphSide: 'right' },
  restart: { text: 'Restart', glyph: 'restart', glyphSide: 'right' },
} as const;

const ORDER: readonly NavAction[] = ['previous', 'next', 'restart'];

/** Total width of the row, so a caller can centre it. */
export const NAV_ROW_WIDTH = ORDER.length * NAV_BUTTON_WIDTH + (ORDER.length - 1) * NAV_GAP;

export interface NavControlsOptions {
  world: StageWorld;
  /** Where the buttons are mounted (the sentence panel, so they tilt with it). */
  mount: Pick<StageRoot, 'childOptions' | 'attachChild'>;
  /** Local y of the row's centre inside `parent`. */
  y: number;
  director: Pick<SceneDirector, 'previous' | 'next' | 'restart' | 'getState' | 'on'>;
  /** Called when the "Activities" pill is poked. Without it the pill is not created. */
  onActivities?: () => void;
  createCanvas?: CanvasFactory;
  /** Defaults to the InteractionSystem event stream. */
  subscribe?: (listener: (event: InteractionEvent) => void) => () => void;
  warn?: (message: string) => void;
}

export interface NavControls {
  readonly buttons: ReadonlyArray<PillButton & { readonly action: NavAction }>;
  /** The "Activities" pill, when `onActivities` was given. */
  readonly activities?: PillButton;
  /** Shows or hides (and disables) the whole row, e.g. while the activities own the panel. */
  setVisible(visible: boolean): void;
  /** Shows or hides only the "Activities" pill (hidden when the page has no runnable activity). */
  setActivitiesVisible(visible: boolean): void;
  dispose(): void;
}

export function createNavControls(options: NavControlsOptions): NavControls {
  const { director } = options;
  const warn = options.warn ?? ((m: string) => console.warn(`[WonderPages] ${m}`));
  const subscribe = options.subscribe ?? onInteraction;

  const buttons = ORDER.map((action, i) => {
    const button = createPillButton({
      world: options.world,
      mount: options.mount,
      id: NAV_IDS[action],
      widthMeters: NAV_BUTTON_WIDTH,
      heightMeters: NAV_BUTTON_HEIGHT,
      face: { ...FACES[action], fill: FILL, ink: INK },
      createCanvas: options.createCanvas,
    });
    button.mesh.position.set(-NAV_ROW_WIDTH / 2 + NAV_BUTTON_WIDTH / 2 + i * (NAV_BUTTON_WIDTH + NAV_GAP), options.y, 0.004);
    return Object.assign(button, { action });
  });

  let activities: PillButton | undefined;
  if (options.onActivities) {
    activities = createPillButton({
      world: options.world,
      mount: options.mount,
      id: ACTIVITIES_ID,
      widthMeters: ACTIVITIES_BUTTON_WIDTH,
      heightMeters: NAV_BUTTON_HEIGHT,
      face: { text: 'Activities', glyph: 'star', glyphSide: 'left', fill: '#3f9a6a', ink: INK },
      createCanvas: options.createCanvas,
    });
    activities.mesh.position.set(-(NAV_ROW_WIDTH / 2 + NAV_GAP + ACTIVITIES_BUTTON_WIDTH / 2), options.y, 0.004);
  }
  let rowVisible = true;
  let activitiesWanted = true;

  // Back looks dimmed on the first sentence; it stays pokeable and simply stays put.
  let backDimmed: boolean | undefined;
  const refresh = (state: DirectorState): void => {
    const dim = state.status !== 'idle' && state.index === 0;
    if (dim === backDimmed) return;
    backDimmed = dim;
    buttons[0]!.setFace({ ...FACES.previous, fill: FILL, ink: INK, alpha: dim ? 0.45 : 1 });
  };
  const offState = director.on('state-changed', refresh);
  refresh(director.getState());

  const actions = new Map<string, () => Promise<unknown>>([
    [NAV_IDS.previous, () => director.previous()],
    [NAV_IDS.next, () => director.next()],
    [NAV_IDS.restart, () => director.restart()],
  ]);
  const unsubscribe = subscribe((event) => {
    if (event.type !== 'poke' || !rowVisible) return;
    if (event.entityId === ACTIVITIES_ID && activitiesWanted) {
      options.onActivities?.();
      return;
    }
    const run = actions.get(event.entityId);
    if (!run) return;
    run().catch((err: unknown) => warn(`control ${event.entityId} failed: ${err instanceof Error ? err.message : String(err)}`));
  });

  let disposed = false;
  const applyVisibility = (): void => {
    for (const b of buttons) b.setVisible(rowVisible);
    activities?.setVisible(rowVisible && activitiesWanted);
  };
  return {
    buttons,
    activities,
    setVisible(visible) {
      rowVisible = visible;
      applyVisibility();
    },
    setActivitiesVisible(visible) {
      activitiesWanted = visible;
      applyVisibility();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      unsubscribe();
      offState();
      for (const b of buttons) b.dispose();
      activities?.dispose();
    },
  };
}
