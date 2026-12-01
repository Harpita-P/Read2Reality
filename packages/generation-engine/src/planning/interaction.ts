// Per-sentence interaction-type derivation (Requirement 8).
//   spatial-placement subjects          -> 'grab'
//   touch-to-hear / hear-and-find target and hear-and-find distractors -> 'poke'
//   color-and-paint entity                -> 'poke' (touch the model to paint it)
//   see-and-speak (legacy), word-building -> no requirement
// An entity needing both 'grab' and 'poke' in one sentence is a conflict; nothing is substituted.
import type { ActivityIntent } from '@wonderpages/shared';

export type InteractionType = 'poke' | 'grab' | 'none';

export interface InteractionConflict {
  sentenceId: string;
  entitySlug: string;
  /** Ids of every grab- or poke-requiring activity on the entity in this sentence, in activity order. */
  activityIds: string[];
}

export type InteractionResult =
  | { ok: true; types: Map<string, InteractionType> }
  | { ok: false; conflicts: InteractionConflict[] };

export interface InteractionSentence {
  sentenceId: string;
  visibleEntitySlugs: readonly string[];
  activities: readonly ActivityIntent[];
}

/** Stable id of the `index`-th (0-based) activity of a sentence. */
export function activityId(sentenceId: string, index: number): string {
  return `${sentenceId}-a${index + 1}`;
}

/**
 * `types` has an entry for every visible entity (plus any other entity an activity requires).
 * Conflicts are ordered by the entity's first appearance (visible order, then activity order).
 */
export function deriveInteractionTypes(sentence: InteractionSentence): InteractionResult {
  const grab = new Map<string, string[]>();
  const poke = new Map<string, string[]>();
  const push = (m: Map<string, string[]>, slug: string, id: string): void => {
    const list = m.get(slug);
    if (list) list.push(id);
    else m.set(slug, [id]);
  };

  sentence.activities.forEach((a, i) => {
    const id = activityId(sentence.sentenceId, i);
    if (a.category === 'spatial-placement') {
      for (const slug of new Set(a.subjectSlugs)) push(grab, slug, id);
    } else if (a.category === 'color-and-paint') {
      push(poke, a.entitySlug, id);
    } else if (a.category === 'sound-association') {
      push(poke, a.entitySlug, id);
      // hear-and-find options are all selectable by touch
      for (const slug of new Set(a.distractorSlugs ?? [])) push(poke, slug, id);
    }
  });

  const order: string[] = [...sentence.visibleEntitySlugs];
  for (const slug of [...grab.keys(), ...poke.keys()]) if (!order.includes(slug)) order.push(slug);

  const types = new Map<string, InteractionType>();
  const conflicts: InteractionConflict[] = [];
  for (const slug of order) {
    const g = grab.get(slug);
    const p = poke.get(slug);
    if (g && p) {
      const ids = new Set([...g, ...p]);
      conflicts.push({
        sentenceId: sentence.sentenceId,
        entitySlug: slug,
        activityIds: sentence.activities.map((_, i) => activityId(sentence.sentenceId, i)).filter((id) => ids.has(id)),
      });
    }
    types.set(slug, g ? 'grab' : p ? 'poke' : 'none');
  }
  return conflicts.length > 0 ? { ok: false, conflicts } : { ok: true, types };
}
