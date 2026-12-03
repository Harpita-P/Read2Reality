// Word Discovery planning: validates and compiles architect discovery intents.
//
// Discovery entities are supplemental and live apart from story entities. This module never touches
// scene configurations, `assetRequirements`, `soundRequirements`, relevance or activities; the
// compiler only attaches its result as `plan.discoveries` / `plan.discoveryEntities`.
import {
  DISCOVERY_CONFIG as C,
  DISCOVERY_ID_PREFIX,
  PROCEDURAL_SHAPES,
  type AnalysisDiscovery,
  type AssetRequestIntent,
  type CompiledDiscovery,
  type CompiledDiscoveryFact,
  type DiscoveryEntity,
  type DiscoveryIntent,
  type DiscoveryIssueCode,
  type DiscoveryLayoutHint,
  type PlanValidationIssueCode,
  type ScenePlan,
  type StorybookAnalysis,
} from '@wonderpages/shared';
import { validateGenerationPrompt } from './generationPrompt';
import type { PlanValidationIssue } from './validator';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const show = (v: unknown): string => {
  const s = typeof v === 'string' ? v : (JSON.stringify(v) ?? String(v));
  return s.length > 40 ? `${s.slice(0, 40)}...` : s;
};

/** A story asset a discovery visual may reuse. */
export interface StoryAssetRef {
  assetId: string;
  source: AssetRequestIntent['source'];
  heightMeters: number;
  entitySlugs: readonly string[];
}

export interface DiscoveryPlanContext {
  /** Carries the validated `discoveries` (text, concepts) the intents refer to. */
  analysis: StorybookAnalysis;
  storyAssets: readonly StoryAssetRef[];
}

const PROCEDURAL_COLOR = /^[A-Za-z0-9#][A-Za-z0-9# -]{0,31}$/;
const LAYOUTS: readonly DiscoveryLayoutHint[] = ['radial', 'row'];
const INTENT_KEYS = ['entityRef', 'facts'] as const;
const INTENT_OPTIONAL = ['centerHeightMeters', 'layoutHint'] as const;

/** Splits a `crescent+star` shape string; undefined unless every part is a known shape. */
export function parseProceduralShape(shape: unknown): string[] | undefined {
  if (typeof shape !== 'string') return undefined;
  const parts = shape.split('+');
  if (parts.length === 0 || parts.length > C.maxProceduralParts) return undefined;
  return parts.every((p) => (PROCEDURAL_SHAPES as readonly string[]).includes(p)) ? parts : undefined;
}

/** Story assets a discovery may reuse, read from the raw `assets` of a scene plan intent. */
export function storyAssetsFromIntentAssets(assets: unknown): StoryAssetRef[] {
  if (!Array.isArray(assets)) return [];
  const byId = new Map<string, { ref: StoryAssetRef; slugs: Set<string> }>();
  for (const a of assets) {
    if (!isObj(a) || typeof a.assetId !== 'string' || typeof a.entitySlug !== 'string') continue;
    if (!isObj(a.source) || typeof a.heightMeters !== 'number') continue;
    const src = a.source;
    const source: AssetRequestIntent['source'] | undefined =
      src.kind === 'generate' && typeof src.prompt === 'string'
        ? { kind: 'generate', prompt: src.prompt }
        : src.kind === 'procedural' && typeof src.shape === 'string' && typeof src.color === 'string'
          ? { kind: 'procedural', shape: src.shape, color: src.color }
          : undefined;
    if (!source) continue;
    const have = byId.get(a.assetId);
    if (have) have.slugs.add(a.entitySlug);
    else byId.set(a.assetId, { ref: { assetId: a.assetId, source, heightMeters: a.heightMeters, entitySlugs: [] }, slugs: new Set([a.entitySlug]) });
  }
  return [...byId.values()].map(({ ref, slugs }) => ({ ...ref, entitySlugs: [...slugs] }));
}

/** Story assets of a compiled plan. */
export const storyAssetsFromPlan = (plan: Pick<ScenePlan, 'assetRequirements'>): StoryAssetRef[] =>
  plan.assetRequirements.map((r) => ({ assetId: r.assetId, source: r.source, heightMeters: r.heightMeters, entitySlugs: r.entitySlugs }));

/**
 * Validates raw discovery intents. Appends issues to `issues`; returns the typed value only when
 * this call added none. Shape tokens are checked against `PROCEDURAL_SHAPES`.
 */
export function validateDiscoveryIntents(
  raw: unknown,
  path: string,
  ctx: DiscoveryPlanContext,
  issues: PlanValidationIssue[],
): DiscoveryIntent[] | undefined {
  const before = issues.length;
  const add = (p: string, code: PlanValidationIssueCode | DiscoveryIssueCode, message: string): void => {
    issues.push({ path: p, code: code as PlanValidationIssueCode, message });
  };
  const checkKeys = (p: string, obj: Obj, required: readonly string[], optional: readonly string[] = []): void => {
    for (const k of required) if (!(k in obj)) add(`${p}.${k}`, 'MISSING_FIELD', `Missing required field "${k}".`);
    for (const k of Object.keys(obj)) {
      if (!required.includes(k) && !optional.includes(k)) add(`${p}.${show(k)}`, 'UNKNOWN_FIELD', `Unknown field "${show(k)}".`);
    }
  };
  const heightIn = (p: string, v: unknown, range: { min: number; max: number }): void => {
    if (typeof v !== 'number' || !Number.isFinite(v)) add(p, 'INVALID_TYPE', 'Expected a finite number.');
    else if (v < range.min || v > range.max) add(p, 'LIMIT_EXCEEDED', `Height must be within [${range.min}, ${range.max}] metres.`);
  };

  if (!Array.isArray(raw)) {
    add(path, 'INVALID_TYPE', 'Expected an array.');
    return undefined;
  }
  // Over-production is trimmed deterministically (the first `maxPerPage` intents are kept), not rejected.
  const list: unknown[] = raw.length > C.maxPerPage ? raw.slice(0, C.maxPerPage) : raw;

  const analysisByRef = new Map<string, AnalysisDiscovery>((ctx.analysis.discoveries ?? []).map((d) => [d.entityRef, d]));
  const entitySlugs = new Set(ctx.analysis.entities.map((e) => e.slug));
  const seenRefs = new Set<string>();

  list.forEach((d, i) => {
    const p = `${path}[${i}]`;
    if (!isObj(d)) {
      add(p, 'INVALID_TYPE', 'Expected an object.');
      return;
    }
    checkKeys(p, d, INTENT_KEYS, INTENT_OPTIONAL);
    if ('entityRef' in d) {
      if (typeof d.entityRef !== 'string') add(`${p}.entityRef`, 'INVALID_TYPE', 'Expected a string.');
      else if (!analysisByRef.has(d.entityRef)) {
        add(`${p}.entityRef`, 'DISCOVERY_ENTITY_INVALID', `No analysis discovery for entity "${show(d.entityRef)}".`);
      } else {
        if (seenRefs.has(d.entityRef)) add(`${p}.entityRef`, 'DUPLICATE_ENTITY_SLUG', `Entity "${show(d.entityRef)}" is planned twice.`);
        seenRefs.add(d.entityRef);
      }
    }
    if ('centerHeightMeters' in d) heightIn(`${p}.centerHeightMeters`, d.centerHeightMeters, C.centerHeightMeters);
    if ('layoutHint' in d && !LAYOUTS.includes(d.layoutHint as DiscoveryLayoutHint)) {
      add(`${p}.layoutHint`, 'INVALID_ENUM', `Invalid layoutHint ${show(d.layoutHint)}.`);
    }
    if (!('facts' in d)) return;
    if (!Array.isArray(d.facts)) {
      add(`${p}.facts`, 'INVALID_TYPE', 'Expected an array.');
      return;
    }
    if (d.facts.length !== C.factsPerDiscovery) {
      add(`${p}.facts`, 'DISCOVERY_FACT_COUNT', `Expected exactly ${C.factsPerDiscovery} facts, got ${d.facts.length}.`);
    }
    const seenIdx = new Set<number>();
    d.facts.forEach((f, j) => {
      const fp = `${p}.facts[${j}]`;
      if (!isObj(f)) {
        add(fp, 'INVALID_TYPE', 'Expected an object.');
        return;
      }
      checkKeys(fp, f, ['factIndex', 'visual']);
      if ('factIndex' in f) {
        const x = f.factIndex;
        if (typeof x !== 'number' || !Number.isInteger(x) || x < 0 || x >= C.factsPerDiscovery) {
          add(`${fp}.factIndex`, 'LIMIT_EXCEEDED', `factIndex must be an integer 0-${C.factsPerDiscovery - 1}.`);
        } else if (seenIdx.has(x)) {
          add(`${fp}.factIndex`, 'DISCOVERY_FACT_DUPLICATE', `Duplicate factIndex ${x}.`);
        } else seenIdx.add(x);
      }
      if (!('visual' in f)) return;
      const vp = `${fp}.visual`;
      const v = f.visual;
      if (!isObj(v)) {
        add(vp, 'INVALID_TYPE', 'Expected an object.');
        return;
      }
      switch (v.kind) {
        case 'story-entity': {
          checkKeys(vp, v, ['kind', 'entitySlug', 'heightMeters']);
          if ('entitySlug' in v) {
            if (typeof v.entitySlug !== 'string' || !entitySlugs.has(v.entitySlug)) {
              add(`${vp}.entitySlug`, 'DANGLING_REFERENCE', `No story entity "${show(v.entitySlug)}".`);
            } else if (!ctx.storyAssets.some((a) => a.entitySlugs.includes(v.entitySlug as string))) {
              add(`${vp}.entitySlug`, 'DISCOVERY_VISUAL_INVALID', `Story entity "${show(v.entitySlug)}" has no asset to reuse.`);
            }
          }
          break;
        }
        case 'procedural': {
          checkKeys(vp, v, ['kind', 'shape', 'color', 'heightMeters']);
          if ('shape' in v && !parseProceduralShape(v.shape)) {
            add(`${vp}.shape`, 'DISCOVERY_VISUAL_INVALID', `Shape must be 1-${C.maxProceduralParts} of ${PROCEDURAL_SHAPES.join(', ')} joined with "+".`);
          }
          if ('color' in v && (typeof v.color !== 'string' || !PROCEDURAL_COLOR.test(v.color))) {
            add(`${vp}.color`, 'DISCOVERY_VISUAL_INVALID', 'color must be 1-32 characters of letters, digits, spaces, "#" or "-".');
          }
          break;
        }
        case 'generate': {
          checkKeys(vp, v, ['kind', 'prompt', 'heightMeters']);
          if ('prompt' in v) {
            const r = validateGenerationPrompt(v.prompt, 'asset');
            if (!r.ok) add(`${vp}.prompt`, 'DISCOVERY_VISUAL_INVALID', `Invalid generation prompt (${r.reasons.join(', ')}).`);
          }
          break;
        }
        default:
          add(`${vp}.kind`, 'INVALID_ENUM', `Invalid visual kind ${show(v.kind)}.`);
          return;
      }
      if ('heightMeters' in v) heightIn(`${vp}.heightMeters`, v.heightMeters, C.visualHeightMeters);
    });
    if (d.facts.length === C.factsPerDiscovery && seenIdx.size !== C.factsPerDiscovery && d.facts.every(isObj)) {
      add(`${p}.facts`, 'DISCOVERY_FACT_COUNT', 'factIndex values must be exactly 0, 1 and 2.');
    }
  });

  return issues.length === before ? (list as unknown as DiscoveryIntent[]) : undefined;
}

// ---------------------------------------------------------------------------
// Compile
// ---------------------------------------------------------------------------

const normPrompt = (s: string): string => s.toLowerCase().replace(/\s+/g, ' ').replace(/[\s.!,;:]+$/g, '').trim();

/** Identity of a visual for deduplication: shape string (+ colour), or normalised prompt + height. */
export function visualKey(source: AssetRequestIntent['source'], heightMeters: number): string {
  return source.kind === 'procedural'
    ? `p|${source.shape}|${source.color.trim().toLowerCase()}`
    : `g|${normPrompt(source.prompt)}|${heightMeters}`;
}

const slugify = (s: string): string =>
  s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/g, '');

export interface CompiledDiscoveries {
  discoveries: CompiledDiscovery[];
  discoveryEntities: DiscoveryEntity[];
}

export type CompileDiscoveriesResult =
  | ({ ok: true } & CompiledDiscoveries)
  | { ok: false; issues: PlanValidationIssue[] };

/**
 * Validates and compiles discovery intents. Facts, words and concepts come from the analysis, never
 * from the intent. Identical visuals (same shape and colour, or same normalised prompt and height)
 * become one entity and a visual identical to a story asset reuses that asset. Entity ids start with
 * `d-` and never equal a story slug, story asset id or another discovery id.
 */
export function compileDiscoveries(raw: unknown, ctx: DiscoveryPlanContext): CompileDiscoveriesResult {
  const issues: PlanValidationIssue[] = [];
  const intents = validateDiscoveryIntents(raw, 'discoveries', ctx, issues);
  if (!intents) return { ok: false, issues };

  const analysisByRef = new Map((ctx.analysis.discoveries ?? []).map((d) => [d.entityRef, d]));
  const used = new Set<string>([...ctx.analysis.entities.map((e) => e.slug), ...ctx.storyAssets.map((a) => a.assetId)]);
  const storyByKey = new Map<string, StoryAssetRef>();
  for (const a of ctx.storyAssets) if (!storyByKey.has(visualKey(a.source, a.heightMeters))) storyByKey.set(visualKey(a.source, a.heightMeters), a);

  const entitiesByKey = new Map<string, DiscoveryEntity>();
  const discoveryEntities: DiscoveryEntity[] = [];
  const discoveries: CompiledDiscovery[] = [];

  for (const intent of intents) {
    const source = analysisByRef.get(intent.entityRef)!;
    const facts: CompiledDiscoveryFact[] = [...intent.facts]
      .sort((a, b) => a.factIndex - b.factIndex)
      .map(({ factIndex, visual }) => {
        const fact = source.facts[factIndex]!;
        const base = { factIndex, text: fact.text, qualifier: fact.qualifier, visualConcept: { ...fact.visualConcept }, source: 'supplemental' as const };
        if (visual.kind === 'story-entity') {
          const asset = ctx.storyAssets.find((a) => a.entitySlugs.includes(visual.entitySlug))!;
          return { ...base, visual: { assetId: asset.assetId, storyAsset: true, heightMeters: visual.heightMeters } };
        }
        const src: AssetRequestIntent['source'] =
          visual.kind === 'procedural'
            ? { kind: 'procedural', shape: visual.shape, color: visual.color }
            : { kind: 'generate', prompt: visual.prompt };
        const key = visualKey(src, visual.heightMeters);
        const story = storyByKey.get(key);
        if (story) return { ...base, visual: { assetId: story.assetId, storyAsset: true, heightMeters: visual.heightMeters } };
        let entity = entitiesByKey.get(key);
        if (!entity) {
          const stem = `${DISCOVERY_ID_PREFIX}${slugify(fact.visualConcept.name) || 'visual'}`;
          let id = stem;
          for (let n = 2; used.has(id); n++) id = `${stem}-${n}`;
          used.add(id);
          entity = { id, label: fact.visualConcept.name, assetId: id, source: src, heightMeters: visual.heightMeters, role: 'discovery' };
          entitiesByKey.set(key, entity);
          discoveryEntities.push(entity);
        }
        return { ...base, visual: { assetId: entity.assetId, storyAsset: false, heightMeters: visual.heightMeters } };
      });
    discoveries.push({
      id: `discovery-${intent.entityRef}`,
      word: source.word,
      entityRef: intent.entityRef,
      facts,
      ...(intent.centerHeightMeters !== undefined ? { centerHeightMeters: intent.centerHeightMeters } : {}),
      layoutHint: intent.layoutHint ?? 'radial',
    });
  }
  return { ok: true, discoveries, discoveryEntities };
}

/** Adds compiled discoveries to a plan. Story fields are carried over by reference, unchanged. */
export function mergeDiscoveries(plan: ScenePlan, compiled: CompiledDiscoveries): ScenePlan {
  const { discoveries: _d, discoveryEntities: _e, ...story } = plan;
  return compiled.discoveries.length === 0
    ? story
    : { ...story, discoveries: compiled.discoveries, discoveryEntities: compiled.discoveryEntities };
}

/** The plan without any discovery data (what an older version would have produced). */
export const stripDiscoveries = (plan: ScenePlan): ScenePlan => mergeDiscoveries(plan, { discoveries: [], discoveryEntities: [] });
