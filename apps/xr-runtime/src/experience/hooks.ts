// Shape of `window.__wonderpages`: the debug hooks of the test scene (requestHint, nextChallenge)
// and of the dynamic experience (director, next, previous, restart, goTo, playSound, recenter).
// Only one of the two sets is installed in a given session.
import type { PlayResult } from '../audio/SoundPlayer';
import type { NavResult, SceneDirector } from '../director/SceneDirector';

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
  /** Console control of live reading: `__wonderpages.speech.start()` / `.stop()` / `.state`. */
  speech?: { start(): Promise<void>; stop(): void; readonly state: string };
}

declare global {
  interface Window {
    __wonderpages?: WonderPagesHooks;
  }
}
