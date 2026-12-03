// Contracts between the ActivityRunner and the activity controllers (Spatial, Listen, and, in
// Task 4, Word Building and Color & Paint). Controllers know nothing about the director, the
// sequencer or the nav row: they get a context, build their scene, report attempts and completion.
import type { CompiledActivity, ExperiencePackage } from '@wonderpages/shared';
import type { ActivityItem, AttemptInfo } from '@wonderpages/xr-behaviors';
import type { Camera } from 'three';
import type { SoundPlayer } from '../audio/SoundPlayer';
import type { StageMotion } from '../stage/StageMotion';
import type { StageRoot, StageWorld } from '../stage/StageRoot';
import type { InteractionEvent } from '../systems/InteractionSystem';
import type { ActivityScene } from './ActivityScene';
import type { GlowEffects } from './effects';

export type FeedbackTone = 'positive' | 'gentle' | 'neutral';

/** What a controller may do to the Activity_Panel. */
export interface ActivityPanelHandle {
  /** Replaces the question line (the runner sets it from the plan; override only when needed). */
  setPrompt(text: string, subtitle?: string): void;
  /** One short feedback line under the question; undefined clears it. */
  setFeedback(text: string | undefined, tone?: FeedbackTone): void;
  /** Parent for extra buttons that tilt with the panel (e.g. the Listen button). */
  readonly mount: Pick<StageRoot, 'childOptions' | 'attachChild'>;
  /** Local y of a second button row under the navigation row; x is centred on the panel. */
  readonly accessoryY: number;
}

export interface ActivityContext {
  /** The sequencer item (category, sentence id, target word). */
  readonly item: ActivityItem;
  /** The compiled activity from the plan (narrow by `category`). */
  readonly compiled: CompiledActivity;
  readonly pkg: ExperiencePackage;
  readonly world: StageWorld;
  readonly stageRoot: Pick<StageRoot, 'group' | 'childOptions' | 'attachChild'>;
  /** Loads this sentence's entities through the SentenceStage (shared loader, cached GLBs). */
  readonly scene: ActivityScene;
  readonly panel: ActivityPanelHandle;
  readonly soundPlayer: Pick<SoundPlayer, 'play' | 'unlock' | 'isPlaying'>;
  /** Tween scheduler (`play(object, tween)`), already honouring reduced motion. */
  readonly motion: Pick<StageMotion, 'play' | 'cancel'>;
  readonly glow: GlowEffects;
  readonly camera: Pick<Camera, 'getWorldPosition' | 'updateWorldMatrix'>;
  /** Stage-local x range of the comfort zone, for keeping nudged objects reachable. */
  readonly zone: { minX: number; maxX: number };
  readonly reducedMotion: boolean;
  /** Pokes and grab starts (InteractionSystem). Returns the unsubscribe. */
  onInteraction(listener: (event: InteractionEvent) => void): () => void;
  /** Pokes and grabs ending. Grab ends are delivered after the hand has let go. */
  onInteractionEnd(listener: (event: InteractionEvent) => void): () => void;
  /** Per-frame callback (delta in seconds). Returns the unsubscribe. */
  onUpdate(listener: (deltaSeconds: number) => void): () => void;
  /** Counts a hint shown to the child (assistance). */
  recordHint(): void;
  /** Counts a replay (assistance), e.g. a repeated Listen press. */
  recordReplay(): void;
}

export interface ActivityController {
  /** Set by the runner before `start`. Call once when the item is solved. */
  onComplete?: () => void;
  /** Set by the runner before `start`. Call for every judged answer (correct or not). */
  onAttempt?: (correct: boolean, info?: AttemptInfo) => void;
  /** Set by the runner before `start`. Call when the item cannot run (missing model or sound). */
  onUnavailable?: () => void;
  /** Builds the scene. Resolves when the child can interact; never throws for a missing asset. */
  start(ctx: ActivityContext): Promise<void>;
  /** Idempotent. Removes entities, glows, buttons and listeners; loader references end balanced. */
  dispose(): void;
}

export type ControllerFactory = () => ActivityController;
