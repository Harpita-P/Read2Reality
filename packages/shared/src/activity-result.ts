// Activity_Result: one vocabulary word's performance in one interactive activity item.
// Kept separate from the planning contracts (scene-plan.ts).

import type { ActivityCategory } from './scene-plan';

export type ActivityResultType = ActivityCategory;

export interface ActivityAssistance {
  skips: number;
  hints: number;
  replays: number;
}

/** One Word Discovery interaction, recorded by the runtime next to the activity results. */
export interface DiscoveryEvent {
  /** `CompiledDiscovery.id` */
  discoveryId: string;
  word: string;
  sentenceId: string;
  type: 'opened' | 'interacted' | 'exited';
  /** For `interacted`: what the child touched. */
  target?: { kind: 'fact' | 'object'; factIndex?: number };
  /** ISO 8601 */
  at: string;
}

export interface ActivityResult {
  activityId: string;
  activityType: ActivityResultType;
  sentenceId: string;
  /** The vocabulary word the item practised. */
  targetWord: string;
  attempts: number;
  completed: boolean;
  assistance: ActivityAssistance;
  /** ISO 8601 */
  startedAt: string;
  /** ISO 8601 */
  endedAt: string;
  /** Optional (Spec 9); older stored results lack these. */
  sessionId?: string;
  /** Whether the first judged answer was correct; absent when nothing was judged. */
  firstAttemptCorrect?: boolean;
  /** Judged answers that were incorrect. */
  incorrectAttempts?: number;
}
