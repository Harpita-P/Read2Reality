// Vocabulary progress contracts (Spec 9). Outcomes are recorded by the Quest runtime, stored by the
// backend, and turned into per-word, per-skill statuses at read time by `deriveProgress`
// (xr-behaviors). Status is never stored.
import type { ActivityResultType } from './activity-result';

export const TRACKED_SKILLS = ['spelling', 'auditory-semantic', 'color-recognition', 'spatial-understanding'] as const;
export type TrackedSkill = (typeof TRACKED_SKILLS)[number];

/** Marks the final outcome of a completed Word Building item. */
export const COMPLETE_DETAIL = 'complete';
/** Longest accepted `AttemptOutcome.detail`. */
export const MAX_OUTCOME_DETAIL = 64;

/** One judged answer (a submitted attempt). Append-only; `id` is the idempotency key. */
export interface AttemptOutcome {
  /** `<sessionId>:<activityId>:<n>`, stable and unique. */
  id: string;
  /** Random id minted each time an activity item starts (a restart mints a new one). */
  sessionId: string;
  activityId: string;
  activityType: ActivityResultType;
  skill: TrackedSkill;
  /** Lowercase word identity (entity slug, or the lowercased spelled letters for Spelling). */
  wordKey: string;
  sentenceId: string;
  correct: boolean;
  /** ISO 8601, the Quest's clock. */
  at: string;
  /** Colour word, spatial relation text, or `'complete'`. Bounded plain text. */
  detail?: string;
}

export type ProgressStatus = 'mastered' | 'needs-practice' | 'not-practiced';

export interface WordSkillStatus {
  /** The word key. */
  word: string;
  /** Display label (the entity's label when known, else the word). */
  label: string;
  skill: TrackedSkill;
  status: ProgressStatus;
  /** Colour word or relation text from the deciding session. */
  detail?: string;
  /** ISO 8601 time of the latest counted outcome. */
  lastPracticedAt?: string;
}
