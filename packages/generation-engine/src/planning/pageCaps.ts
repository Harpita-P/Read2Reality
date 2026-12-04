// Per-page caps on optional extras, applied to a raw scene-plan intent BEFORE validation, so that an
// over-producing agent is trimmed deterministically instead of failing (Crew and Direct both compile
// through `compileScenePlan`, which calls this). Story characters and objects in the reading scenes
// are never touched: only sound effects, Word Discovery and word-building activities are capped.
import { COLOR_AND_PAINT_LIMITS, DISCOVERY_CONFIG, ENTITY_EFFECTS, PAGE_EXTRA_LIMITS, SCENE_PLAN_LIMITS, type StorybookAnalysis } from '@wonderpages/shared';
import { validateAppearanceText } from './generationPrompt';
import { featureAssignmentsShapeOk, resolveFeatureAssignments } from './featureAssignments';
type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
/**
 * The one entity whose sound effects are generated. Only sounds that an activity actually uses
 * qualify (an unused sound would never be requested). Preference: more sound-association activities,
 * then a character over an object, then declaration order.
 */
export function selectSoundEntity(intent: Obj, analysis: Pick<StorybookAnalysis, 'entities'>, preferred?: string): string | undefined {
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
    return preferred !== undefined && ranked.includes(preferred) ? preferred : ranked[0];
}
/** Returns a trimmed copy of a raw intent; anything that is not shaped like an intent is returned as is. */
export function capScenePlanIntent(raw: unknown, analysis: Pick<StorybookAnalysis, 'entities'>): unknown {
  if (!isObj(raw)) return raw;
    const out: Obj = { ...raw };
  // ---- Feature hints: keep only the valid ones (the rest fall back to automatic selection) ----
  const hints = 'featureAssignments' in raw && featureAssignmentsShapeOk(raw.featureAssignments) ? resolveFeatureAssignments(raw.featureAssignments, analysis) : {};
  if ('featureAssignments' in out) {
    if (Object.keys(hints).length > 0) out.featureAssignments = hints;
    else delete out.featureAssignments;
  }
  // ---- Instances: at most 3 per entity and 10 per page; variants and effects are sanitized (invalid ones are dropped) ----
  if (Array.isArray(raw.entityAffordances)) out.entityAffordances = capAffordances(raw.entityAffordances);
  // ---- Sound effects: one entity per page ----
  if (Array.isArray(raw.sounds)) {
    const keep = selectSoundEntity(raw, analysis, hints.sound);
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
    // ---- Word Discovery: at most `PAGE_EXTRA_LIMITS.exploreCharacters` per page, assigned entities first ----
  if (Array.isArray(raw.discoveries)) {
    const limit = Math.min(DISCOVERY_CONFIG.maxPerPage, PAGE_EXTRA_LIMITS.exploreCharacters);
    const rank = (d: unknown): number => {
      const i = isObj(d) && typeof d.entityRef === 'string' ? (hints.discovery ?? []).indexOf(d.entityRef) : -1;
      return i < 0 ? Number.MAX_SAFE_INTEGER : i;
    };
    const ordered = raw.discoveries.map((d, i) => ({ d, i })).sort((a, b) => rank(a.d) - rank(b.d) || a.i - b.i).map((x) => x.d);
    if (raw.discoveries.length > limit || (hints.discovery?.length ?? 0) > 0) out.discoveries = ordered.slice(0, limit);
  }
  return out;
}

/** Clamps instance counts and sanitizes `instanceVariants` / `effects` of the affordances. Never rejects. */
function capAffordances(list: readonly unknown[]): unknown[] {
  const L = SCENE_PLAN_LIMITS;
  const out = list.map((a) => {
    if (!isObj(a)) return a;
    const { instanceVariants, effects, ...rest } = a;
    const n = typeof rest.instanceCount === 'number' && Number.isInteger(rest.instanceCount) ? Math.max(L.instanceCount.min, Math.min(L.instanceCount.max, rest.instanceCount)) : undefined;
    const e: Obj = n !== undefined ? { ...rest, instanceCount: n } : { ...rest };
    if (Array.isArray(instanceVariants) && (n ?? 1) > 1) {
      const kept = new Set<string>();
      const v = instanceVariants.slice(0, n).map((t) => {
        const text = typeof t === 'string' ? t.trim() : '';
        const ok = text !== '' && text.length >= L.variantDescriptorChars.min && text.length <= L.variantDescriptorChars.max && validateAppearanceText(text, L.variantDescriptorChars.max).ok;
        if (!ok) return '';
        if (!kept.has(text) && kept.size >= L.maxVariantsPerEntity) return '';
        kept.add(text);
        return text;
      });
      if (v.some((t) => t !== '')) e.instanceVariants = v;
    }
    if (Array.isArray(effects)) {
      const ok = [...new Set(effects.filter((x): x is (typeof ENTITY_EFFECTS)[number] => (ENTITY_EFFECTS as readonly unknown[]).includes(x)))].slice(0, L.maxEffectsPerEntity);
      if (ok.length > 0) e.effects = ok;
    }
    return e;
  });
  // Page total: shrink the entities with the most instances first.
  const counts = (): number => out.reduce<number>((t, a) => t + (isObj(a) && typeof a.instanceCount === 'number' ? a.instanceCount : 1), 0);
  while (counts() > L.maxInstancesPerPage) {
    let best = -1;
    out.forEach((a, i) => {
      if (isObj(a) && typeof a.instanceCount === 'number' && a.instanceCount > 1 && (best < 0 || a.instanceCount > ((out[best] as Obj).instanceCount as number))) best = i;
    });
    if (best < 0) break;
    const a = out[best] as Obj;
    const c = (a.instanceCount as number) - 1;
    out[best] = { ...a, instanceCount: c, ...(Array.isArray(a.instanceVariants) ? { instanceVariants: (a.instanceVariants as string[]).slice(0, c) } : {}) };
  }
  return out;
}
