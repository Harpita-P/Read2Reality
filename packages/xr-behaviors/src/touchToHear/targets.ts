// Touch-to-hear: which entities get a spoken name and what that name is. Pure functions over the compiled
// plan, shared by the generation step (what to synthesize) and the runtime (what the name panel shows).
import { PRONUNCIATION_CONFIG, type ScenePlan } from '@wonderpages/shared';
import { relevantEntitySlugs } from '../reading/relevance';
export interface PronunciationTarget {
  slug: string;
  /** The name the panel shows and the clip speaks. */
  word: string;
}
const clean = (s: string): string => s.replace(/\s+/g, ' ').trim();
/**
 * The name shown for an entity: its Word Discovery word when it has one (that is what the Explore panel
 * already shows), otherwise its label. Undefined when the plan has no such entity.
 */
export function entityDisplayName(plan: Pick<ScenePlan, 'sentences' | 'discoveries'>, slug: string): string | undefined {
  const d = plan.discoveries?.find((x) => x.entityRef === slug)?.word;
  if (typeof d === 'string' && clean(d) !== '') return clean(d);
  for (const s of plan.sentences) {
    const e = s.entities.find((x) => x.slug === slug);
    if (e && clean(e.label) !== '') return clean(e.label);
  }
  return undefined;
}
/**
 * One target per unique entity slug that Read & Explore can show (the relevance filter applies), in plan order.
 * Names that are empty or longer than the configured limit are skipped (short text only).
 */
export function pronunciationTargets(plan: Pick<ScenePlan, 'sentences' | 'discoveries'>): PronunciationTarget[] {
  const out = new Map<string, PronunciationTarget>();
  for (const s of plan.sentences) {
    for (const slug of relevantEntitySlugs(s)) {
      if (out.has(slug)) continue;
      const word = entityDisplayName(plan, slug);
      if (word && word.length <= PRONUNCIATION_CONFIG.maxCharacters) out.set(slug, { slug, word });
    }
  }
  return [...out.values()];
}
