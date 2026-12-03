// Strict validation of a Quest outcome batch against the stored plan. Free text never gets through:
// ids, words and details are matched against fixed patterns and rebuilt into clean objects.
import {
  COMPLETE_DETAIL, MAX_OUTCOME_DETAIL, TRACKED_SKILLS,
  type ActivityResultType, type AttemptOutcome, type TrackedSkill,
} from '@wonderpages/shared';
import { skillOfActivity, wordKeysOfActivity, type ProgressPlanLike } from '@wonderpages/xr-behaviors';
import { ApiError } from '../server/router';

export const MAX_BATCH = 50;
export const PROGRESS_BODY_LIMIT = 16 * 1024;

const ID = /^[A-Za-z0-9:_-]{1,128}$/;
const SAFE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const DETAIL = /^[A-Za-z0-9 '._-]*$/;
const bad = (m: string) => new ApiError(400, 'INVALID_PROGRESS', m);
const mismatch = (m: string) => new ApiError(422, 'PROGRESS_MISMATCH', m);

export function validateBatch(body: unknown, plan: ProgressPlanLike): AttemptOutcome[] {
  const list = (body as { outcomes?: unknown } | null)?.outcomes;
  if (!Array.isArray(list) || list.length === 0) throw bad('outcomes must be a non-empty array.');
  if (list.length > MAX_BATCH) throw new ApiError(413, 'BATCH_TOO_LARGE', `At most ${MAX_BATCH} outcomes per batch.`);
  const out: AttemptOutcome[] = [];
  for (const raw of list) {
    const o = raw as Record<string, unknown> | null;
    if (!o || typeof o !== 'object') throw bad('Each outcome must be an object.');
    const { id, sessionId, activityId, sentenceId, skill, wordKey, correct, at, detail } = o;
    if (typeof id !== 'string' || !ID.test(id) || typeof sessionId !== 'string' || !ID.test(sessionId)) throw bad('Invalid id.');
    if (typeof activityId !== 'string' || !ID.test(activityId) || typeof sentenceId !== 'string' || !ID.test(sentenceId)) throw bad('Invalid activity or sentence id.');
    if (typeof skill !== 'string' || !(TRACKED_SKILLS as readonly string[]).includes(skill)) throw mismatch('Unknown skill.');
    if (typeof wordKey !== 'string' || !SAFE.test(wordKey)) throw bad('Invalid word.');
    if (typeof correct !== 'boolean') throw bad('correct must be a boolean.');
    if (typeof at !== 'string' || at.length > 40 || Number.isNaN(Date.parse(at))) throw bad('Invalid time.');
    if (detail !== undefined && (typeof detail !== 'string' || detail.length > MAX_OUTCOME_DETAIL || !DETAIL.test(detail))) throw bad('Invalid detail.');

    const sentence = plan.sentences.find((s) => s.sentenceId === sentenceId);
    const activity = sentence?.activities.find((a) => a.id === activityId);
    if (!activity) throw mismatch('Unknown activity.');
    if (skillOfActivity(activity) !== skill) throw mismatch('Skill does not match the activity.');
    if (!wordKeysOfActivity(activity).includes(wordKey)) throw mismatch('Word does not match the activity.');
    if (detail === COMPLETE_DETAIL && (skill !== 'spelling' || correct !== true)) throw mismatch('Invalid completion marker.');
    out.push({
      id, sessionId, activityId, sentenceId,
      activityType: activity.category as ActivityResultType,
      skill: skill as TrackedSkill,
      wordKey, correct,
      at: new Date(at).toISOString(),
      ...(detail !== undefined ? { detail } : {}),
    });
  }
  return out;
}
