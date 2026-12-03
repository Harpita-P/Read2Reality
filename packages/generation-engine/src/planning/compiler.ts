// Deterministic Scene & Interaction Planner compiler.
//
// `compileScenePlan(intent, analysis, stage)` is a pure function of its arguments. It validates the
// raw intent first and returns a ScenePlan or a PlanError; it never throws for an invalid intent.
//
// Error precedence (documented judgment): validation issues; then INTERACTION_CONFLICT for any
// sentence (it needs no geometry); then PLACEMENT_UNRESOLVABLE (reach box, footprint overlap,
// unreachable activity targets) in sentence order.
//
// Placement notes:
//  - An entity's `elevationMeters` is its height above the stage surface. Anchor placements put the
//    entity's base at `surface + elevation`; relative placements are resolved by `resolveRelative`
//    and then never sit lower than `surface + elevation`.
//  - Footprint overlap is checked horizontally only (`footprintsOverlap`), so pairs directly related
//    by a vertical relation (on, inside, above, under, below) are exempt.
import type {
  ActivityIntent,
  AssetManifest,
  AssetRequirement,
  CompiledActivity,
  CompiledEntity,
  EulerLike,
  PlanError,
  Placement,
  SceneConfiguration,
  SceneEntity,
  SceneGraph,
  ScenePlan,
  ScenePlanIntent,
  SoundRequirement,
  SpatialRelation,
  StageConfig,
  StorybookAnalysis,
  TargetRegion,
  Vector3Like,
} from '@wonderpages/shared';
import { SCENE_PLAN_SCHEMA_VERSION, WORD_BUILDING_PROMPT } from '@wonderpages/shared';
import { compileDiscoveries, mergeDiscoveries, storyAssetsFromPlan } from './discovery';
import { makePlanError, planIssuesToError } from './errors';
import { planExtraWords } from './extraWords';
import { capScenePlanIntent } from './pageCaps';
import { activityId, deriveInteractionTypes, type InteractionType } from './interaction';
import {
  deriveFootprint,
  findPlacementViolations,
  resolveAnchor,
  resolveRelative,
  type Footprint,
} from './placement';
import {
  cardWordOrder,
  colorEntityNoun,
  colorQuestion,
  guidedRepetitionPrompt,
  hearAndFindPrompt,
  placementQuestion,
  hintPrompt,
  independentRecallPrompt,
  nonverbalPrompt,
  placementPrompt,
  touchToHearPrompt,
  wordBuildingPrompt,
  type PromptEntity,
} from './prompts';
import { DEFAULT_STAGE_CONFIG } from './stageConfig';
import { validateScenePlanIntent } from './validator';
import { normalizeWord, toLetterSequence } from './wordBuilding';

export interface CompileOptions {
  /**
   * 'allow' (default) compiles a legacy `see-and-speak` activity unchanged so stored plans and old
   * fixtures keep working; 'reject' is used for new Scene Architect output (retired category).
   */
  legacySeeAndSpeak?: 'allow' | 'reject';
  /**
   * Default false (the intent is compiled exactly as given). Every generation path (Direct `planScene`,
   * Crew `acceptPlanReply`, `recompilePlan`) passes `true`: sounds, discoveries and spellings are capped
   * per page and the extra verb/adjective spelling words are added.
   */
  enforcePageCaps?: boolean;
}

export type CompileResult = { ok: true; plan: ScenePlan } | { ok: false; error: PlanError };

/** Relations whose subject and reference are separated vertically, so a horizontal overlap is expected. */
/** Gap between repeated instances of one entity laid out in a row. */
export const INSTANCE_GAP_METERS = 0.03;

export const VERTICAL_RELATIONS: ReadonlySet<SpatialRelation> = new Set<SpatialRelation>([
  'on',
  'inside',
  'above',
  'under',
  'below',
]);

interface Placed {
  position: Vector3Like;
  footprint: Footprint;
}

const pairKey = (a: string, b: string): string => (a < b ? `${a}\u0000${b}` : `${b}\u0000${a}`);

function unionRegion(regions: readonly TargetRegion[]): TargetRegion {
  const first = regions[0]!;
  return regions.reduce<TargetRegion>(
    (acc, r) => ({
      minX: Math.min(acc.minX, r.minX),
      maxX: Math.max(acc.maxX, r.maxX),
      minY: Math.min(acc.minY, r.minY),
      maxY: Math.max(acc.maxY, r.maxY),
      minZ: Math.min(acc.minZ, r.minZ),
      maxZ: Math.max(acc.maxZ, r.maxZ),
      toleranceMeters: Math.max(acc.toleranceMeters, r.toleranceMeters),
    }),
    { ...first },
  );
}

export function compileScenePlan(
  rawIntent: unknown,
  analysis: StorybookAnalysis,
  stage: StageConfig = DEFAULT_STAGE_CONFIG,
  options: CompileOptions = {},
): CompileResult {
  // Optional extras (sounds, discoveries, spellings) are capped here, once, for Direct and Crew alike.
  const validation = validateScenePlanIntent(options.enforcePageCaps === true ? capScenePlanIntent(rawIntent, analysis) : rawIntent, analysis, stage, options);
  if (!validation.ok) return { ok: false, error: planIssuesToError(validation.issues) };
  const intent: ScenePlanIntent = validation.intent;

  const entityBySlug = new Map(analysis.entities.map((e) => [e.slug, e]));
  const affordanceBySlug = new Map(intent.entityAffordances.map((a) => [a.slug, a]));
  const sentenceIntentById = new Map(intent.sentences.map((s) => [s.sentenceId, s]));

  // ---- Pass 1: interaction types (no geometry needed) ----
  const interactionBySentence = new Map<string, Map<string, InteractionType>>();
  for (const sentence of analysis.sentences) {
    const si = sentenceIntentById.get(sentence.id)!;
    const result = deriveInteractionTypes(si);
    if (!result.ok) {
      const first = result.conflicts[0]!;
      return {
        ok: false,
        error: makePlanError(
          'INTERACTION_CONFLICT',
          `Entity "${first.entitySlug}" needs both grab and poke in sentence ${first.sentenceId}.`,
          {
            sentenceId: first.sentenceId,
            entitySlug: first.entitySlug,
            activityIds: first.activityIds,
            conflicts: result.conflicts,
          },
        ),
      };
    }
    interactionBySentence.set(sentence.id, result.types);
  }

  // ---- Pass 2: placement and activities per sentence ----
  const sentences: SceneConfiguration[] = [];
  for (const sentence of analysis.sentences) {
    const si = sentenceIntentById.get(sentence.id)!;
    const sentenceId = sentence.id;
    const unresolvable = (message: string, details: Record<string, unknown>): { ok: false; error: PlanError } => ({
      ok: false,
      error: makePlanError('PLACEMENT_UNRESOLVABLE', message, { sentenceId, ...details }),
    });

    const effective = (slug: string): Placement | undefined =>
      si.placementOverrides?.[slug] ?? intent.defaultPlacements[slug];

    const placed = new Map<string, Placed>();
    const verticalPairs = new Set<string>();
    const resolving = new Set<string>();
    const resolve = (slug: string): { ok: true; value: Placed } | { ok: false; error: PlanError } => {
      const done = placed.get(slug);
      if (done) return { ok: true, value: done };
      const aff = affordanceBySlug.get(slug);
      const placement = effective(slug);
      if (!aff || !placement || resolving.has(slug)) {
        return unresolvable(`Entity "${slug}" has no resolvable placement.`, { entitySlug: slug, reason: 'no-placement' });
      }
      resolving.add(slug);
      const single = deriveFootprint(aff.heightMeters, stage);
      // Repeated instances stand in a row, so the entity occupies a wider footprint.
      const count = aff.instanceCount ?? 1;
      const footprint = count > 1 ? { ...single, widthMeters: single.widthMeters * count + INSTANCE_GAP_METERS * (count - 1) } : single;
      const baseY = stage.surfaceHeightMeters + (aff.elevationMeters ?? 0);
      let position: Vector3Like;
      if (placement.kind === 'anchor') {
        const a = resolveAnchor(placement.anchor, stage);
        position = { x: a.x, y: baseY, z: a.z };
      } else {
        const ref = resolve(placement.referenceSlug);
        if (!ref.ok) {
          resolving.delete(slug);
          return ref;
        }
        const r = resolveRelative(placement.relation, ref.value.position, ref.value.footprint, footprint, stage);
        if (r.rejected) {
          resolving.delete(slug);
          return unresolvable(`Entity "${slug}" cannot be placed ${placement.relation} "${placement.referenceSlug}".`, {
            entitySlug: slug,
            relation: placement.relation,
            reason: 'relation-unresolvable',
          });
        }
        position = { x: r.position.x, y: Math.max(r.position.y, baseY), z: r.position.z };
        if (VERTICAL_RELATIONS.has(placement.relation)) verticalPairs.add(pairKey(slug, placement.referenceSlug));
      }
      resolving.delete(slug);
      const value: Placed = { position, footprint };
      placed.set(slug, value);
      return { ok: true, value };
    };

    for (const slug of si.visibleEntitySlugs) {
      const r = resolve(slug);
      if (!r.ok) return r;
    }

    const violations = findPlacementViolations(
      si.visibleEntitySlugs.map((slug) => ({ slug, ...placed.get(slug)! })),
      stage,
    );
    if (violations.outOfReach.length > 0) {
      return unresolvable(`Entity "${violations.outOfReach[0]}" falls outside the reach box.`, {
        entitySlug: violations.outOfReach[0],
        entitySlugs: violations.outOfReach,
        reason: 'outside-reach-box',
      });
    }
    const overlaps = violations.overlaps.filter(([a, b]) => !verticalPairs.has(pairKey(a, b)));
    if (overlaps.length > 0) {
      return unresolvable(`Entities "${overlaps[0]![0]}" and "${overlaps[0]![1]}" overlap.`, {
        entitySlugs: [...overlaps[0]!],
        overlaps,
        reason: 'footprint-overlap',
      });
    }

    const types = interactionBySentence.get(sentenceId)!;
    const entities: CompiledEntity[] = si.visibleEntitySlugs.map((slug) => {
      const p = placed.get(slug)!;
      return {
        slug,
        label: entityBySlug.get(slug)!.label,
        heightMeters: affordanceBySlug.get(slug)!.heightMeters,
        position: { ...p.position },
        footprint: { widthMeters: p.footprint.widthMeters, depthMeters: p.footprint.depthMeters },
        interactionType: types.get(slug) ?? 'none',
        properName: affordanceBySlug.get(slug)!.properName === true,
        instanceCount: affordanceBySlug.get(slug)!.instanceCount ?? 1,
      };
    });

    const activities: CompiledActivity[] = [];
    for (let index = 0; index < si.activities.length; index++) {
      const a: ActivityIntent = si.activities[index]!;
      const id = activityId(sentenceId, index);
      const named = (slug: string): PromptEntity => ({
        label: entityBySlug.get(slug)!.label,
        properName: affordanceBySlug.get(slug)?.properName === true,
      });
      switch (a.category) {
        case 'see-and-speak': {
          const entity = entityBySlug.get(a.entitySlug)!;
          const word = a.word.toLowerCase();
          activities.push({
            id,
            category: 'see-and-speak',
            entitySlug: a.entitySlug,
            word,
            acceptedAnswers: [...a.acceptedAnswers],
            grounding: a.grounding,
            prompts: {
              independentRecall: independentRecallPrompt(named(a.entitySlug).properName),
              ...(a.hint ? { hint: hintPrompt(a.hint, word) } : {}),
              guidedRepetition: guidedRepetitionPrompt(word, entity.label, named(a.entitySlug).properName),
              nonverbal: nonverbalPrompt(),
            },
            nonverbal: {
              mode: 'word-cards',
              cardWords: cardWordOrder(id, [word, ...a.nonverbalAlternative.distractorWords.map((w) => w.toLowerCase())]),
            },
          });
          break;
        }
        case 'spatial-placement': {
          const ref = placed.get(a.referenceSlug)!;
          const regions: TargetRegion[] = [];
          for (const subject of a.subjectSlugs) {
            const r = resolveRelative(
              a.relation,
              ref.position,
              ref.footprint,
              placed.get(subject)!.footprint,
              stage,
            );
            if (r.rejected) {
              return unresolvable(`Activity ${id}: "${subject}" cannot be placed ${a.relation} "${a.referenceSlug}".`, {
                activityId: id,
                entitySlug: subject,
                entitySlugs: [...a.subjectSlugs],
                relation: a.relation,
                reason: 'target-unresolvable',
              });
            }
            const pos = placed.get(subject)!.position;
            const g = r.targetRegion;
            const tol = g.toleranceMeters;
            if (
              pos.x >= g.minX - tol && pos.x <= g.maxX + tol &&
              pos.y >= g.minY - tol && pos.y <= g.maxY + tol &&
              pos.z >= g.minZ - tol && pos.z <= g.maxZ + tol
            ) {
              // An activity must never start already solved.
              return unresolvable(`Activity ${id}: "${subject}" already starts ${a.relation} "${a.referenceSlug}".`, {
                activityId: id,
                entitySlug: subject,
                relation: a.relation,
                reason: 'goal-already-satisfied',
              });
            }
            regions.push(r.targetRegion);
          }
          const action = a.questionActionId === undefined
            ? undefined
            : analysis.sentences.flatMap((s) => s.actions).find((x) => x.id === a.questionActionId);
          activities.push({
            id,
            category: 'spatial-placement',
            subjectSlugs: [...a.subjectSlugs],
            relation: a.relation,
            referenceSlug: a.referenceSlug,
            grounding: a.grounding,
            targetRegion: unionRegion(regions),
            prompt: placementPrompt(a.subjectSlugs.map(named), a.relation, named(a.referenceSlug)),
            ...(action ? { questionActionId: action.id, question: placementQuestion(a.subjectSlugs.map(named), action.verb) } : {}),
          });
          break;
        }
        case 'sound-association':
          activities.push({
            id,
            category: 'sound-association',
            mode: a.mode,
            entitySlug: a.entitySlug,
            soundId: a.soundId,
            grounding: a.grounding,
            prompt: a.mode === 'touch-to-hear' ? touchToHearPrompt(named(a.entitySlug)) : hearAndFindPrompt(),
            ...(a.distractorSlugs ? { distractorSlugs: [...a.distractorSlugs], optionSlugs: cardWordOrder(id, [a.entitySlug, ...a.distractorSlugs]) } : {}),
          });
          break;
        case 'color-and-paint': {
          const count = affordanceBySlug.get(a.entitySlug)?.instanceCount ?? 1;
          const noun = colorEntityNoun(entityBySlug.get(a.entitySlug)!.label, a.entitySlug, count);
          activities.push({
            id,
            category: 'color-and-paint',
            entitySlug: a.entitySlug,
            correctColor: a.correctColor,
            options: cardWordOrder(id, [a.correctColor, ...a.distractorColors]) as typeof a.distractorColors,
            grounding: a.grounding,
            prompt: colorQuestion(a.questionTemplate, noun.singular, noun.plural),
          });
          break;
        }
        case 'word-building': {
          const normalized = normalizeWord(a.word);
          if (!normalized.ok) {
            // Unreachable after validation; kept so the compiler never throws on a contract drift.
            return {
              ok: false,
              error: makePlanError('SCHEMA_INVALID', `Activity ${id}: word cannot be normalized (${normalized.reason}).`, {
                sentenceId,
                activityId: id,
                reason: normalized.reason,
              }),
            };
          }
          activities.push({
            id,
            category: 'word-building',
            entitySlug: a.entitySlug,
            grounding: a.grounding,
            letterSequence: toLetterSequence(normalized.letters),
            prompt: wordBuildingPrompt(a.word, named(a.entitySlug)),
          });
          break;
        }
      }
    }

    sentences.push({
      sentenceId,
      text: sentence.text, // always from the analysis, never from the intent
      visibleEntitySlugs: [...si.visibleEntitySlugs],
      entities,
      activities,
    });
  }

  // ---- Requirements (deduped by id, full reference unions) ----
  const visibleBySentence = new Map(sentences.map((s) => [s.sentenceId, new Set(s.visibleEntitySlugs)]));
  const sentenceOrder = sentences.map((s) => s.sentenceId);

  const assetGroups = new Map<string, AssetRequirement & { _entities: Set<string> }>();
  for (const req of intent.assets) {
    const group = assetGroups.get(req.assetId);
    if (group) {
      group._entities.add(req.entitySlug);
    } else {
      assetGroups.set(req.assetId, {
        assetId: req.assetId,
        source: { ...req.source },
        heightMeters: req.heightMeters,
        entitySlugs: [],
        sentenceIds: [],
        _entities: new Set([req.entitySlug]),
      });
    }
  }
  const assetRequirements: AssetRequirement[] = [];
  for (const g of assetGroups.values()) {
    const { _entities, ...req } = g;
    const sentenceIds = sentenceOrder.filter((id) => [..._entities].some((slug) => visibleBySentence.get(id)!.has(slug)));
    if (sentenceIds.length === 0) continue; // nothing in the story shows this entity; do not request the asset
    assetRequirements.push({ ...req, entitySlugs: [..._entities], sentenceIds });
  }

  // ---- Extra action/descriptive words (Word Building): existing models and a sentence cue only ----
  if (options.enforcePageCaps === true) {
    const extras = planExtraWords({
      analysis,
      sentences: sentences.map((x) => ({ sentenceId: x.sentenceId, visibleEntitySlugs: x.visibleEntitySlugs })),
      existingWords: sentences.flatMap((x) => x.activities.flatMap((a) => (a.category === 'word-building' ? [a.letterSequence.letters.toLowerCase()] : []))),
      slugsWithModel: new Set(assetRequirements.flatMap((r) => r.entitySlugs)),
    });
    for (const x of sentences) {
      for (const e of extras.get(x.sentenceId) ?? []) {
        const normalized = normalizeWord(e.word);
        if (!normalized.ok) continue;
        x.activities.push({
          id: activityId(x.sentenceId, x.activities.length),
          category: 'word-building',
          ...(e.entitySlug ? { entitySlug: e.entitySlug } : {}),
          grounding: 'sentence',
          letterSequence: toLetterSequence(normalized.letters),
          prompt: WORD_BUILDING_PROMPT,
          wordType: e.wordType,
          cue: e.cue,
        });
      }
    }
  }
  const soundSentences = new Map<string, Set<string>>();
  const referenceSound = (soundId: string, sentenceId: string): void => {
    const set = soundSentences.get(soundId);
    if (set) set.add(sentenceId);
    else soundSentences.set(soundId, new Set([sentenceId]));
  };
  for (const s of intent.sentences) {
    for (const a of s.activities) {
      if (a.category === 'sound-association') referenceSound(a.soundId, s.sentenceId);
      if (a.category === 'see-and-speak' && a.hint?.type === 'semantic' && a.hint.soundId !== undefined) {
        referenceSound(a.hint.soundId, s.sentenceId);
      }
    }
  }
  const soundRequirements: SoundRequirement[] = [];
  for (const snd of intent.sounds) {
    const refs = soundSentences.get(snd.soundId);
    if (!refs) continue; // declared but never used: do not request the sound
    soundRequirements.push({
      soundId: snd.soundId,
      entitySlug: snd.entitySlug,
      ...(snd.word !== undefined ? { word: snd.word } : {}),
      prompt: snd.prompt,
      durationSeconds: snd.durationSeconds,
      sentenceIds: sentenceOrder.filter((id) => refs.has(id)),
    });
  }

  const plan: ScenePlan = { schemaVersion: SCENE_PLAN_SCHEMA_VERSION, sentences, assetRequirements, soundRequirements };
  if (intent.discoveries === undefined || intent.discoveries.length === 0) return { ok: true, plan };

  // Discoveries are attached last and never feed back into anything above.
  const discoveries = compileDiscoveries(intent.discoveries, { analysis, storyAssets: storyAssetsFromPlan(plan) });
  if (!discoveries.ok) return { ok: false, error: planIssuesToError(discoveries.issues) };
  return { ok: true, plan: mergeDiscoveries(plan, discoveries) };
}

// ---------------------------------------------------------------------------
// toSceneGraph
// ---------------------------------------------------------------------------

export type SceneGraphWarningCode = 'UNKNOWN_SENTENCE' | 'MISSING_ASSET_REQUIREMENT' | 'MISSING_MANIFEST_ENTRY';

export interface SceneGraphWarning {
  code: SceneGraphWarningCode;
  sentenceId: string;
  entitySlug?: string;
  assetId?: string;
  message: string;
}

export interface SceneGraphResult {
  graph: SceneGraph;
  /** One warning per entity that was left out, or one for an unknown sentence. */
  warnings: SceneGraphWarning[];
}

const hasOwn = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);

/**
 * Projects one compiled sentence to a SceneGraph. Never throws.
 *
 * Missing-asset behaviour (documented judgment): an entity with no asset requirement, or whose
 * asset id has no manifest entry, is OMITTED from the graph and reported in `warnings`; the other
 * entities are still returned. An unknown sentence id yields an empty graph plus one warning.
 * Procedural assets have no URL, so they follow the same rule unless the manifest supplies one.
 * When several asset requirements reference an entity, the first one (plan order) that has a
 * manifest entry wins. `rotation.y` is the manifest's `forwardYawOffsetDegrees` in radians (default 0).
 */
export function toSceneGraph(plan: ScenePlan, sentenceId: string, manifest: AssetManifest): SceneGraphResult {
  const sentence = plan.sentences.find((s) => s.sentenceId === sentenceId);
  if (!sentence) {
    return {
      graph: { entities: [] },
      warnings: [{ code: 'UNKNOWN_SENTENCE', sentenceId, message: `No compiled sentence "${sentenceId}".` }],
    };
  }
  const entities: SceneEntity[] = [];
  const warnings: SceneGraphWarning[] = [];
  for (const e of sentence.entities) {
    const candidates = plan.assetRequirements.filter((r) => r.entitySlugs.includes(e.slug));
    if (candidates.length === 0) {
      warnings.push({
        code: 'MISSING_ASSET_REQUIREMENT',
        sentenceId,
        entitySlug: e.slug,
        message: `Entity "${e.slug}" has no asset requirement; omitted.`,
      });
      continue;
    }
    const chosen = candidates.find((r) => hasOwn(manifest, r.assetId));
    if (!chosen) {
      warnings.push({
        code: 'MISSING_MANIFEST_ENTRY',
        sentenceId,
        entitySlug: e.slug,
        assetId: candidates[0]!.assetId,
        message: `Asset "${candidates[0]!.assetId}" for entity "${e.slug}" is not in the manifest; omitted.`,
      });
      continue;
    }
    const entry = manifest[chosen.assetId]!;
    const rotation: EulerLike = { x: 0, y: ((entry.forwardYawOffsetDegrees ?? 0) * Math.PI) / 180, z: 0 };
    entities.push({
      slug: e.slug,
      label: e.label,
      assetUrl: entry.url,
      interactionType: e.interactionType,
      position: { ...e.position },
      rotation,
      scale: 1,
      fitHeight: e.heightMeters,
      instanceCount: e.instanceCount,
      footprint: { widthMeters: e.footprint.widthMeters, depthMeters: e.footprint.depthMeters },
    });
  }
  return { graph: { entities }, warnings };
}
