// Vocabulary progress derivation (Spec 9). Pure: the plan says which (word, skill) pairs exist,
// the stored outcomes say how the child did, and the status is computed here, never stored.
//
// Rules (approved defaults):
//  - A pair exists only when the plan offers an activity for it. Others are ignored.
//  - The latest session that counts decides. A session counts when it holds a judged attempt
//    (Spelling also needs an incorrect placement or the completion marker; an all-correct but
//    unfinished word is ignored).
//  - Any incorrect attempt in the deciding session gives Needs Practice, even if the child later
//    fixed it. Otherwise Mastered. Skips, replays, hints and Back never produce outcomes.
//  - No counted session gives Not Practiced.
import {
  COMPLETE_DETAIL,
  type AttemptOutcome,
  type ProgressStatus,
  type TrackedSkill,
  type WordSkillStatus,
} from '@wonderpages/shared';
import type { ActivityItem, PlanActivityLike } from '../activities/sequencer';
import type { ItemAttempt } from '../activities/results';

export interface ProgressPlanActivity extends PlanActivityLike {
  /** color-and-paint */
  correctColor?: string;
  /** spatial-placement */
  relation?: string;
}
export interface ProgressPlanSentence {
  sentenceId: string;
  entities?: ReadonlyArray<{ slug: string; label?: string }>;
  activities: ProgressPlanActivity[];
}
export interface ProgressPlanLike {
  sentences: ReadonlyArray<ProgressPlanSentence>;
}

export function skillOfActivity(a: Pick<PlanActivityLike, 'category' | 'mode'>): TrackedSkill | undefined {
  switch (a.category) {
    case 'word-building': return 'spelling';
    case 'sound-association': return a.mode === 'hear-and-find' ? 'auditory-semantic' : undefined;
    case 'color-and-paint': return 'color-recognition';
    case 'spatial-placement': return 'spatial-understanding';
    default: return undefined;
  }
}

/** The word keys an activity credits: spelled letters, the entity slug, or the spatial subjects. */
export function wordKeysOfActivity(a: ProgressPlanActivity): string[] {
  const lower = (s: string) => s.trim().toLowerCase();
  switch (a.category) {
    case 'word-building': return a.letterSequence?.letters ? [lower(a.letterSequence.letters)] : [];
    case 'sound-association':
    case 'color-and-paint': return a.entitySlug ? [lower(a.entitySlug)] : [];
    case 'spatial-placement':
      return Array.from(new Set((a.subjectSlugs ?? []).filter((s) => s !== a.referenceSlug).map(lower)));
    default: return [];
  }
}

const humanize = (s: string): string => s.replace(/-/g, ' ');

interface Pair {
  word: string;
  skill: TrackedSkill;
  label: string;
  activityIds: Set<string>;
  /** Plan-based context per activity id (colour; relation and reference). */
  detailByActivity: Map<string, string>;
}

export function planPairs(plan: ProgressPlanLike): Pair[] {
  const labels = new Map<string, string>();
  for (const s of plan.sentences) for (const e of s.entities ?? []) if (e.label && !labels.has(e.slug)) labels.set(e.slug, e.label);
  const pairs = new Map<string, Pair>();
  for (const s of plan.sentences) {
    for (const a of s.activities) {
      const skill = skillOfActivity(a);
      if (!skill) continue;
      const detail =
        a.category === 'color-and-paint' ? a.correctColor
        : a.category === 'spatial-placement' && a.relation && a.referenceSlug ? `${humanize(a.relation)} ${humanize(a.referenceSlug)}`
        : undefined;
      for (const word of wordKeysOfActivity(a)) {
        const k = `${word}|${skill}`;
        let p = pairs.get(k);
        if (!p) {
          p = { word, skill, label: labels.get(word) ?? word, activityIds: new Set(), detailByActivity: new Map() };
          pairs.set(k, p);
        }
        p.activityIds.add(a.id);
        if (detail) p.detailByActivity.set(a.id, detail);
      }
    }
  }
  return [...pairs.values()];
}

/** Builds the stored outcome for a logged attempt; undefined when the item is not a tracked skill. */
export function buildOutcome(
  item: Pick<ActivityItem, 'id' | 'sentenceId' | 'type' | 'activity'>,
  entry: ItemAttempt,
): AttemptOutcome | undefined {
  const skill = skillOfActivity(item.activity);
  if (!skill) return undefined;
  const wordKey = (entry.wordKey ?? wordKeysOfActivity(item.activity)[0])?.toLowerCase();
  if (!wordKey) return undefined;
  return {
    id: `${entry.sessionId}:${entry.activityId}:${entry.n}`,
    sessionId: entry.sessionId,
    activityId: entry.activityId,
    activityType: item.type,
    skill,
    wordKey,
    sentenceId: item.sentenceId,
    correct: entry.correct,
    at: entry.at,
    ...(entry.detail !== undefined ? { detail: entry.detail } : {}),
  };
}

const time = (iso: string): number => {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? 0 : t;
};

export function deriveProgress(plan: ProgressPlanLike, outcomes: readonly AttemptOutcome[]): WordSkillStatus[] {
  const byPair = new Map<string, Array<{ o: AttemptOutcome; i: number }>>();
  outcomes.forEach((o, i) => {
    const k = `${o.wordKey}|${o.skill}`;
    (byPair.get(k) ?? byPair.set(k, []).get(k)!).push({ o, i });
  });

  return planPairs(plan).map((pair): WordSkillStatus => {
    const base = { word: pair.word, label: pair.label, skill: pair.skill };
    const mine = (byPair.get(`${pair.word}|${pair.skill}`) ?? []).filter(({ o }) => pair.activityIds.has(o.activityId));
    const sessions = new Map<string, typeof mine>();
    for (const m of mine) (sessions.get(m.o.sessionId) ?? sessions.set(m.o.sessionId, []).get(m.o.sessionId)!).push(m);

    let best: { status: ProgressStatus; at: number; idx: number; at$: string; activityId: string; detail?: string } | undefined;
    for (const entries of sessions.values()) {
      const incorrect = entries.some(({ o }) => !o.correct);
      const complete = entries.some(({ o }) => o.correct && o.detail === COMPLETE_DETAIL);
      let status: ProgressStatus;
      if (incorrect) status = 'needs-practice';
      else if (pair.skill === 'spelling' && !complete) continue; // started, never finished: not counted
      else status = 'mastered';
      const last = entries.reduce((a, b) => (time(b.o.at) > time(a.o.at) || (time(b.o.at) === time(a.o.at) && b.i > a.i) ? b : a));
      const at = time(last.o.at);
      if (!best || at > best.at || (at === best.at && last.i > best.idx)) {
        const detailed = [...entries].reverse().find(({ o }) => o.detail !== undefined && o.detail !== COMPLETE_DETAIL);
        best = { status, at, idx: last.i, at$: last.o.at, activityId: last.o.activityId, detail: detailed?.o.detail };
      }
    }

    if (!best) {
      const detail = pair.detailByActivity.values().next().value as string | undefined;
      return { ...base, status: 'not-practiced', ...(detail ? { detail } : {}) };
    }
    // Colour: the context is the target colour (the plan's), not the colour the child tried.
    const planDetail = pair.detailByActivity.get(best.activityId);
    const detail = pair.skill === 'color-recognition' ? planDetail : (best.detail ?? planDetail);
    return { ...base, status: best.status, lastPracticedAt: best.at$, ...(detail ? { detail } : {}) };
  });
}
