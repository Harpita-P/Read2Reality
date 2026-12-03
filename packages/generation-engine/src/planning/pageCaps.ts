// Per-page caps on optional extras, applied to a raw scene-plan intent BEFORE validation, so that an
// over-producing agent is trimmed deterministically instead of failing (Crew and Direct both compile
// through `compileScenePlan`, which calls this). Story characters and objects in the reading scenes
// are never touched: only sound effects, Word Discovery and word-building activities are capped.
import { COLOR_AND_PAINT_LIMITS, DISCOVERY_CONFIG, type StorybookAnalysis } from '@wonderpages/shared';
type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
/**
 * The one entity whose sound effects are generated. Only sounds that an activity actually uses
 * qualify (an unused sound would never be requested). Preference: more sound-association activities,
 * then a character over an object, then declaration order.
 */
export function selectSoundEntity(intent: Obj, analysis: Pick<StorybookAnalysis, 'entities'>): string | undefined {
  if (!Array.isArray(intent.sounds) || !Array.isArray(intent.sentences)) return undefined;
  const owner = new Map<string, string>();
  for (const s of intent.sounds) if (isObj(s) && typeof s.soundId === 'string' && typeof s.entitySlug === 'string') owner.set(s.soundId, s.entitySlug);
  const uses = new Map<string, number>();
  for (const sen of intent.sentences) {
    if (!isObj(sen) || !Array.isArray(sen.activities)) continue;
    for (const a of sen.activities) {
      if (!isObj(a)) continue;
      const ids: string[] = [];
      if (a.category === 'sound-association' && typeof a.soundId === 'string') ids.push(a.soundId, a.soundId);
      if (isObj(a.hint) && typeof a.hint.soundId === 'string') ids.push(a.hint.soundId);
      for (const id of ids) {
        const slug = owner.get(id);
        if (slug) uses.set(slug, (uses.get(slug) ?? 0) + 1);
      }
    }
  }
  const kind = new Map(analysis.entities.map((e) => [e.slug, e.kind]));
  const order = [...new Set([...owner.values()])];
  const ranked = order.filter((slug) => uses.has(slug)).sort(
    (a, b) => (uses.get(b) ?? 0) - (uses.get(a) ?? 0) || Number(kind.get(b) === 'character') - Number(kind.get(a) === 'character') || order.indexOf(a) - order.indexOf(b),
  );
  return ranked[0];
}
/** Returns a trimmed copy of a raw intent; anything that is not shaped like an intent is returned as is. */
export function capScenePlanIntent(raw: unknown, analysis: Pick<StorybookAnalysis, 'entities'>): unknown {
  if (!isObj(raw)) return raw;
  const out: Obj = { ...raw };
  // ---- Sound effects: one entity per page ----
  if (Array.isArray(raw.sounds)) {
    const keep = selectSoundEntity(raw, analysis);
    const kept = new Set<string>();
    out.sounds = raw.sounds.filter((s) => {
      if (!isObj(s) || typeof s.entitySlug !== 'string' || typeof s.soundId !== 'string') return true; // validator reports it
      const ok = s.entitySlug === keep && kept.size === 0; // one sound for that entity
      if (ok) kept.add(s.soundId);
      return ok;
    });
    const dropped = (id: unknown): boolean => typeof id === 'string' && !kept.has(id);
    if (Array.isArray(raw.sentences)) {
      out.sentences = raw.sentences.map((sen) => {
        if (!isObj(sen) || !Array.isArray(sen.activities)) return sen;
        const activities = sen.activities
          .filter((a) => !(isObj(a) && a.category === 'sound-association' && dropped(a.soundId)))
          .map((a) => {
            if (isObj(a) && isObj(a.hint) && dropped(a.hint.soundId)) {
              const { soundId: _drop, ...hint } = a.hint;
              return { ...a, hint };
            }
            return a;
          });
        return { ...sen, activities };
      });
    }
  }
  // ---- Noun spellings: the existing per-page limit, trimmed from the last sentence ----
  if (Array.isArray(out.sentences)) {
    let n = 0;
    out.sentences = (out.sentences as unknown[]).map((sen) => {
      if (!isObj(sen) || !Array.isArray(sen.activities)) return sen;
      return {
        ...sen,
        activities: sen.activities.filter((a) => !(isObj(a) && a.category === 'word-building') || ++n <= COLOR_AND_PAINT_LIMITS.maxWordBuildingPerPage),
      };
    });
  }
  // ---- Word Discovery: one per page ----
  if (Array.isArray(raw.discoveries) && raw.discoveries.length > DISCOVERY_CONFIG.maxPerPage) {
    out.discoveries = raw.discoveries.slice(0, DISCOVERY_CONFIG.maxPerPage);
  }
  return out;
}
