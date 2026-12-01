// Activity_Result: one vocabulary word's performance in one interactive activity item.
// Kept separate from the planning contracts (scene-plan.ts).

import type { ActivityCategory } from './scene-plan';

export type ActivityResultType = ActivityCategory;

export interface ActivityAssistance {
  skips: number;
  hints: number;
  replays: number;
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
}
