import type { ActivityResult, ActivityResultType } from '@wonderpages/shared';
import { COMPLETE_DETAIL } from '@wonderpages/shared';
import { createResultsStore, type AttemptInfo, type ResultItemInfo, type ResultsStore } from './results';

/**
 * Structural view of a compiled plan activity. Any `CompiledActivity` (including
 * `color-and-paint` once the planning contract carries it) satisfies this.
 */
export interface PlanActivityLike {
  id: string;
  category: string;
  /** sound-association only */
  mode?: string;
  entitySlug?: string;
  /** word-building: the letters live in `letterSequence.letters`. */
  letterSequence?: { letters: string };
  subjectSlugs?: string[];
  referenceSlug?: string;
}

export interface PlanSentenceLike {
  sentenceId: string;
  activities: PlanActivityLike[];
}

export interface ActivityItem {
  id: string;
  sentenceId: string;
  type: ActivityResultType;
  targetWord: string;
  /** The original compiled activity, for the runtime controllers. */
  activity: PlanActivityLike;
}

/** Spatial, word building, listen & identify, color & paint. */
export const ACTIVITY_CATEGORY_ORDER = [
  'spatial-placement',
  'word-building',
  'sound-association',
  'color-and-paint',
] as const;

/** Resolves the vocabulary word an item practises; defaults to the plan's own slugs/letters. */
export type TargetWordResolver = (activity: PlanActivityLike) => string;

const defaultTargetWord: TargetWordResolver = (a) =>
  a.letterSequence?.letters ?? a.entitySlug ?? a.subjectSlugs?.[0] ?? a.referenceSlug ?? a.id;

const isRunnable = (a: PlanActivityLike): boolean => {
  switch (a.category) {
    case 'spatial-placement':
    case 'word-building':
    case 'color-and-paint':
      return true;
    case 'sound-association':
      return a.mode === 'hear-and-find'; // touch-to-hear belongs to Read & Explore
    default:
      return false; // legacy see-and-speak and anything unknown
  }
};

/** Ordered activity items: category order, plan order within a category, legacy see-and-speak skipped. */
export function buildActivityItems(
  sentences: readonly PlanSentenceLike[],
  resolveTargetWord: TargetWordResolver = defaultTargetWord,
): ActivityItem[] {
  const items: ActivityItem[] = [];
  for (const category of ACTIVITY_CATEGORY_ORDER) {
    for (const s of sentences) {
      for (const a of s.activities) {
        if (a.category !== category || !isRunnable(a)) continue;
        items.push({
          id: a.id,
          sentenceId: s.sentenceId,
          type: category,
          targetWord: resolveTargetWord(a),
          activity: a,
        });
      }
    }
  }
  return items;
}

export interface SequencerProgress {
  /** 1-based number of the current item (equals total when finished). */
  index: number;
  total: number;
  label: string; // "Activity N of M"
}

export interface ActivitySequencer {
  items(): readonly ActivityItem[];
  current(): ActivityItem | undefined;
  progress(): SequencerProgress;
  isFinished(): boolean;
  /** `correct` (when the controller judged the answer) feeds the outcome log; `info` adds context. */
  recordAttempt(correct?: boolean, info?: AttemptInfo): void;
  recordHint(): void;
  recordReplay(): void;
  /** Records a completed result for the current item and moves on. */
  complete(): ActivityResult | undefined;
  /** Records a skipped result for the current item and moves on. */
  skip(): ActivityResult | undefined;
  /** Move to the previous item without recording; it restarts fresh. */
  back(): void;
  /** Restart the current item: attempts and assistance reset, no result recorded. */
  restart(): void;
  results(): ActivityResult[];
}

export function createActivitySequencer(
  items: readonly ActivityItem[],
  store: ResultsStore = createResultsStore(),
): ActivitySequencer {
  let index = 0;
  const infoOf = (it: ActivityItem): ResultItemInfo => ({
    activityId: it.id,
    activityType: it.type,
    sentenceId: it.sentenceId,
    targetWord: it.targetWord,
  });
  const begin = () => {
    const it = items[index];
    if (it) store.start(infoOf(it));
  };
  begin();

  const current = () => items[index];
  const finished = () => index >= items.length;
  const advance = () => {
    index = Math.min(index + 1, items.length);
    begin();
  };

  return {
    items: () => items,
    current,
    isFinished: finished,
    progress: () => {
      const total = items.length;
      const n = finished() ? total : index + 1;
      return { index: n, total, label: `Activity ${n} of ${total}` };
    },
    recordAttempt: (correct, info) => { const c = current(); if (c) store.attempt(c.id, correct, info); },
    recordHint: () => { const c = current(); if (c) store.hint(c.id); },
    recordReplay: () => { const c = current(); if (c) store.replay(c.id); },
    complete() {
      const c = current();
      if (!c) return undefined;
      // Spelling is Mastered only on completion, so a finished word logs a marker outcome.
      if (c.type === 'word-building') store.note(c.id, true, COMPLETE_DETAIL);
      const r = store.complete(c.id);
      advance();
      return r;
    },
    skip() {
      const c = current();
      if (!c) return undefined;
      const r = store.skip(c.id);
      advance();
      return r;
    },
    back() {
      if (index === 0) return;
      const c = current();
      if (c) store.start(infoOf(c)); // drop the open record of the item being left
      index -= 1;
      begin();
    },
    restart() {
      begin();
    },
    results: () => store.all(),
  };
}
