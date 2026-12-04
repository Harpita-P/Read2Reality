import {
  DISCOVERY_CONFIG as C,
  DISCOVERY_PLAN_SCHEMA_VERSION,
  PROCEDURAL_SHAPES,
  type PlanError,
  type PlanMetrics,
  type ScenePlan,
  type StorybookAnalysis,
} from '@wonderpages/shared';
import { runAgentForJson, type AgentRunOptions } from '../analysis/agentRun';
import { makeError } from '../analysis/errors';
import { creativeDirectionBlock } from '../analysis/prompt';
import {
  compileDiscoveries,
  mergeDiscoveries,
  storyAssetsFromPlan,
  type CompileDiscoveriesResult,
  type CompiledDiscoveries,
} from './discovery';
import { planIssuesToError } from './errors';
import type { PlanValidationIssue } from './validator';

const escapeJson = (json: string): string => json.replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026');

/**
 * Discovery-mode prompt for `scene-architect`: the compiled story plan (entities and assets, as
 * data to reuse and never to change), the analysis discoveries and the planning limits.
 */
export function buildDiscoveryPlanPrompt(plan: ScenePlan, analysis: StorybookAnalysis, creativeDirection?: string): string {
  const heights = new Map<string, number>();
  for (const s of plan.sentences) for (const e of s.entities) if (!heights.has(e.slug)) heights.set(e.slug, e.heightMeters);
  const story = {
    entities: analysis.entities.map((e) => ({ slug: e.slug, label: e.label, heightMeters: heights.get(e.slug) ?? null })),
    assets: plan.assetRequirements.map((a) => ({
      assetId: a.assetId,
      entitySlugs: a.entitySlugs,
      heightMeters: a.heightMeters,
      source: a.source,
    })),
  };
  const discoveries = (analysis.discoveries ?? []).map((d) => ({
    entityRef: d.entityRef,
    word: d.word,
    facts: d.facts.map((f, factIndex) => ({ factIndex, text: f.text, visualConcept: f.visualConcept })),
  }));
  const config = {
    schemaVersion: DISCOVERY_PLAN_SCHEMA_VERSION,
    maxDiscoveries: C.maxPerPage,
    visualHeightMeters: C.visualHeightMeters,
    centerHeightMeters: C.centerHeightMeters,
    proceduralShapes: PROCEDURAL_SHAPES,
    maxProceduralParts: C.maxProceduralParts,
  };
  const block = (tag: string, data: unknown): string => `<${tag}>\n${escapeJson(JSON.stringify(data))}\n</${tag}>`;
  const direction = creativeDirectionBlock(creativeDirection);
  return ['<mode>discoveries</mode>', block('story_plan', story), block('discoveries', discoveries), block('discovery_plan_config', config), ...(direction ? [direction] : [])].join('\n');
}

/**
 * Validates a discovery-mode architect response (`{ schemaVersion, discoveries }`) against the
 * compiled plan and the analysis discoveries, and compiles it. Story fields are never read for
 * writing.
 */
export function validateDiscoveryPlanOutput(
  raw: unknown,
  plan: ScenePlan,
  analysis: StorybookAnalysis,
): CompileDiscoveriesResult {
  const issues: PlanValidationIssue[] = [];
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { ok: false, issues: [{ path: '$', code: 'INVALID_TYPE', message: 'Output must be a JSON object.' }] };
  }
  const o = raw as Record<string, unknown>;
  if (o.schemaVersion !== DISCOVERY_PLAN_SCHEMA_VERSION) {
    issues.push({ path: 'schemaVersion', code: 'SCHEMA_VERSION_MISMATCH', message: `Expected "${DISCOVERY_PLAN_SCHEMA_VERSION}".` });
  }
  for (const k of Object.keys(o)) {
    if (k !== 'schemaVersion' && k !== 'discoveries') issues.push({ path: k.slice(0, 40), code: 'UNKNOWN_FIELD', message: 'Unknown field.' });
  }
  if (!('discoveries' in o)) issues.push({ path: 'discoveries', code: 'MISSING_FIELD', message: 'Missing required field "discoveries".' });
  if (issues.length > 0) return { ok: false, issues };
  return compileDiscoveries(o.discoveries, { analysis, storyAssets: storyAssetsFromPlan(plan) });
}

export type PlanDiscoveriesOptions = AgentRunOptions;

export type PlanDiscoveriesResult =
  | ({ ok: true; metrics: PlanMetrics; plan: ScenePlan } & CompiledDiscoveries)
  | { ok: false; error: PlanError; metrics: PlanMetrics };

/**
 * Discovery mode: given the compiled plan and the analysis (with its discoveries), asks
 * `scene-architect` for discovery intents only, validates and compiles them, and returns the
 * compiled discoveries plus the plan merged with them. Story entities, requirements and scene
 * configurations are carried over unchanged. Resolves for every specified failure.
 */
export async function planDiscoveries(
  plan: ScenePlan,
  analysis: StorybookAnalysis,
  options: PlanDiscoveriesOptions = {},
): Promise<PlanDiscoveriesResult> {
  const t0 = performance.now();
  const prompt = buildDiscoveryPlanPrompt(plan, analysis, options.creativeDirection);
  const metrics: PlanMetrics = {
    durationMs: 0,
    inputChars: prompt.length,
    sentenceCount: analysis.sentences.length,
    entityCount: analysis.entities.length,
    vocabularyCount: analysis.vocabulary.length,
    attempts: 0,
  };
  const fail = (error: PlanError): PlanDiscoveriesResult => ({
    ok: false,
    error,
    metrics: { ...metrics, durationMs: Math.max(0, performance.now() - t0) },
  });
  if ((analysis.discoveries ?? []).length === 0) {
    return fail(makeError('SCHEMA_INVALID', 'The analysis has no discoveries to plan.', {}));
  }
  const ran = await runAgentForJson(prompt, 'scene-architect', options, metrics);
  if (!ran.ok) return fail(ran.error);
  const compiled = validateDiscoveryPlanOutput(ran.value, plan, analysis);
  if (!compiled.ok) return fail(planIssuesToError(compiled.issues));
  return {
    ok: true,
    discoveries: compiled.discoveries,
    discoveryEntities: compiled.discoveryEntities,
    plan: mergeDiscoveries(plan, compiled),
    metrics: { ...metrics, durationMs: Math.max(0, performance.now() - t0) },
  };
}
