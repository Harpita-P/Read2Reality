// Shape of `window.__wonderpages`: the debug hooks of the test scene (requestHint, nextChallenge)
// and of the dynamic experience (director, next, previous, restart, goTo, playSound, recenter).
// Only one of the two sets is installed in a given session.
import type { ActivityResult, ConversationEvent, DiscoveryEvent } from '@wonderpages/shared';
import type { PlayResult } from '../audio/SoundPlayer';
import type { NavResult, SceneDirector } from '../director/SceneDirector';

/** Where the activity runner is, for console checks. */
export interface ActivityStatus {
  view: 'idle' | 'reading-complete' | 'running' | 'page-complete';
  /** Absent outside a running activity. */
  id?: string;
  type?: string;
  targetWord?: string;
  /** 1-based, as shown in "Activity N of M". */
  index?: number;
  total: number;
}

export interface ActivityHooks {
  /** The session's recorded results (completed and skipped items). */
  results(): ActivityResult[];
  current(): ActivityStatus;
  /** Enters the activities from the first item. */
  start(): Promise<void>;
  /** Skips the current item, or moves on after a finished one. */
  skip(): void;
}

export interface DiscoveryHooks {
  /** Every recorded Word Discovery event (stored ones first). */
  events(): DiscoveryEvent[];
  /** Opens the Discovery of the story entity `slug`; false when it has none or cannot open now. */
  open(slug: string): Promise<boolean>;
  /** Back to the story. */
  close(): Promise<void>;
  readonly state: string;
}

export interface ConversationHooks {
  readonly state: string;
  talk(characterId: string): Promise<boolean>;
  ask(): Promise<boolean>;
  cancel(): void;
  /** Recorded ConversationEvents (no transcript text). */
  events(): ConversationEvent[];
}

export interface WonderPagesHooks {
  // Test scene
  requestHint?(): void;
  nextChallenge?(): void;
  // Shared name: the test scene's returns void, the experience's returns the navigation result.
  restart?(): void | Promise<NavResult>;
  // Dynamic experience
  director?: SceneDirector;
  next?(): Promise<NavResult>;
  previous?(): Promise<NavResult>;
  goTo?(index: number): Promise<NavResult>;
  /** Plays `soundId`, or the current sentence's first sound when omitted. */
  playSound?(soundId?: string): Promise<PlayResult>;
  /** Re-anchors the stage to the current head pose. False when no valid pose is available. */
  recenter?(): boolean;
  /** Vocabulary activities (Spec 7): `results()`, `current()`, `start()`, `skip()`. */
  activities?: ActivityHooks;
  /** Word Discovery (Spec 7B): `events()`, `open(slug)`, `close()`, `state`. */
  discovery?: DiscoveryHooks;
  /** Talk to Me: `state`, `talk(id)`, `ask()`, `cancel()`, `events()`. */
  conversation?: ConversationHooks;
  /** Read Aloud narration of the current sentence: `play()`, `stop()`, `state`. */
  narration?: { play(): Promise<boolean>; stop(): void; readonly state: string };
  /** Console control of live reading: `__wonderpages.speech.start()` / `.stop()` / `.state`. */
  speech?: { start(): Promise<void>; stop(): void; readonly state: string };
}

declare global {
  interface Window {
    __wonderpages?: WonderPagesHooks;
  }
}
