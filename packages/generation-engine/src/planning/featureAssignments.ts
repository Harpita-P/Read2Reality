// Feature assignment hints from the creative direction (Scene Architect intent `featureAssignments`).
// They only steer the automatic selection: a hint is honoured when the slug exists and is eligible,
// and silently dropped otherwise, so a wrong hint can never break a page or exceed a cap.
import { PAGE_EXTRA_LIMITS, type AnalysisEntity, type FeatureAssignments } from '@wonderpages/shared';
// Same rule as isEligibleCandidate in conversation/personas.ts (kept local: that module pulls in the agent runner, which must not reach the browser bundle).
const isEligibleCandidate = (e: AnalysisEntity): boolean => (e.characterEligibility ? e.characterEligibility.eligible : e.kind === 'character');
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
export const FEATURE_ASSIGNMENT_KEYS = ['talk', 'discovery', 'sound'] as const;
/**
 * Validates a raw `featureAssignments` value against the analysis. `talk` must be a talk-eligible entity,
 * `discovery` entities must exist (at most `PAGE_EXTRA_LIMITS.exploreCharacters`, no duplicates), `sound`
 * must exist. Whether a sound entity really declares a used sound is checked by `selectSoundEntity`.
 */
export function resolveFeatureAssignments(raw: unknown, analysis: { entities: readonly AnalysisEntity[] }): FeatureAssignments {
  if (!isObj(raw)) return {};
  const bySlug = new Map(analysis.entities.map((e) => [e.slug, e]));
  const out: FeatureAssignments = {};
  const talk = typeof raw.talk === 'string' ? bySlug.get(raw.talk) : undefined;
  if (talk && isEligibleCandidate(talk)) out.talk = talk.slug;
  if (Array.isArray(raw.discovery)) {
    const slugs = [...new Set(raw.discovery.filter((s): s is string => typeof s === 'string' && bySlug.has(s)))].slice(0, PAGE_EXTRA_LIMITS.exploreCharacters);
    if (slugs.length > 0) out.discovery = slugs;
  }
  if (typeof raw.sound === 'string' && bySlug.has(raw.sound)) out.sound = raw.sound;
  return out;
}
/** True when `raw` is shaped like feature assignments (the validator's structural check; semantics are resolved separately). */
export function featureAssignmentsShapeOk(raw: unknown): boolean {
  if (!isObj(raw)) return false;
  if (Object.keys(raw).some((k) => !(FEATURE_ASSIGNMENT_KEYS as readonly string[]).includes(k))) return false;
  if ('talk' in raw && typeof raw.talk !== 'string') return false;
  if ('sound' in raw && typeof raw.sound !== 'string') return false;
  if ('discovery' in raw && (!Array.isArray(raw.discovery) || raw.discovery.length > 6 || raw.discovery.some((s) => typeof s !== 'string'))) return false;
  return true;
}
