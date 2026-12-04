// Page workflow state: story text, validated analysis and compiled plan, built only with the
// existing storybook-intelligence and scene-planning code (no duplicated intelligence).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  analyzeDiscoveries,
  assembleAnalysis,
  buildPrompt,
  buildScenePlanPrompt,
  compileScenePlan,
  issuesToError,
  parseFinalText,
  planDiscoveries,
  segmentStory,
  stripDiscoveries,
  validateAgentOutput,
  type AgentRunOptions,
} from '@wonderpages/generation-engine';
import type { ScenePlan, StorybookAnalysis, VisualContext } from '@wonderpages/shared';
import { readCreativeDirection } from './features';
import { type Ledger, registerRequirement, totals } from './ledger';
import { GenerationError, type Paths } from './paths';
import { pageRequirements } from './narration';
import { requirementId, requirementsFromPlan } from './requirements';
import { cachedFileOk, resultPathFor } from './steps';

const write = (file: string, data: unknown) => {
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, typeof data === 'string' ? data : JSON.stringify(data, null, 2) + '\n');
};
const readJson = <T>(file: string, what: string): T => {
  if (!existsSync(file)) throw new GenerationError('MISSING_' + what.toUpperCase(), `No ${what} recorded for this page yet.`);
  return JSON.parse(readFileSync(file, 'utf8')) as T;
};

export const pageFiles = (paths: Paths, pageId: string) => {
  const dir = paths.page(pageId);
  return {
    dir,
    story: join(dir, 'story.txt'),
    analysis: join(dir, 'analysis.json'),
    intent: join(dir, 'intent.json'),
    plan: join(dir, 'plan.json'),
    visualContext: join(dir, 'visualContext.json'),
    pageDraft: join(dir, 'pagedraft.json'),
  };
};

/**
 * The start of the current Crew run for a page. Crew keeps an MCP server process alive across runs,
 * so the process start time is not the run start; the CLI writes this marker before launching Crew.
 */
export const runMarkerFile = (paths: Paths, pageId: string): string => join(paths.book, `run-${pageId}.json`);

export function writeRunMarker(paths: Paths, pageId: string, startedAt: string, phase?: 'plan' | 'generate'): void {
  write(runMarkerFile(paths, pageId), { pageId, startedAt, ...(phase ? { phase } : {}) });
}

/** The phase recorded in the run marker (`plan` blocks the paid-queue conductor tools), or undefined for a classic run. */
export function readRunPhase(paths: Paths, pageId: string): 'plan' | 'generate' | undefined {
  try {
    const p = (JSON.parse(readFileSync(runMarkerFile(paths, pageId), 'utf8')) as { phase?: string }).phase;
    return p === 'plan' || p === 'generate' ? p : undefined;
  } catch {
    return undefined;
  }
}

/** Run start in ms: the marker when present and valid, else `fallbackMs`. */
export function readRunStartMs(paths: Paths, pageId: string, fallbackMs: number): number {
  try {
    const t = Date.parse((JSON.parse(readFileSync(runMarkerFile(paths, pageId), 'utf8')) as { startedAt?: string }).startedAt ?? '');
    return Number.isFinite(t) ? t : fallbackMs;
  } catch {
    return fallbackMs;
  }
}

export function recordStory(paths: Paths, pageId: string, text: string): void {
  if (text.trim().length === 0) throw new GenerationError('EMPTY_STORY', 'The story text is empty.');
  write(pageFiles(paths, pageId).story, text);
}

export function readStory(paths: Paths, pageId: string): string {
  const f = pageFiles(paths, pageId).story;
  if (!existsSync(f)) throw new GenerationError('MISSING_STORY', 'No story text recorded for this page.');
  return readFileSync(f, 'utf8');
}

/** The page's parent-approved illustration notes; undefined when none were recorded (the previous behavior). */
export function readVisualContext(paths: Paths, pageId: string): VisualContext | undefined {
  const f = pageFiles(paths, pageId).visualContext;
  if (!existsSync(f)) return undefined;
  try {
    const c = JSON.parse(readFileSync(f, 'utf8')) as VisualContext;
    return Array.isArray(c.entries) && c.entries.length > 0 ? c : undefined;
  } catch {
    return undefined;
  }
}

/** The exact storybook-analyst input, built by the existing deterministic segmenter. */
export function analysisSeed(paths: Paths, pageId: string): string {
  const illustrationContext = readVisualContext(paths, pageId);
  const creativeDirection = readCreativeDirection(paths, pageId);
  return buildPrompt(segmentStory(readStory(paths, pageId)), { ...(illustrationContext ? { illustrationContext } : {}), ...(creativeDirection ? { creativeDirection } : {}) });
}

/** Validates the analyst's raw reply against the deterministic segmentation and stores it. */
export function acceptAnalysisReply(paths: Paths, pageId: string, reply: string): StorybookAnalysis {
  const sentences = segmentStory(readStory(paths, pageId));
  const text = parseFinalText(reply);
  if (!text.ok) throw new GenerationError(text.error.code, text.error.message, { ...text.error.details });
  const v = validateAgentOutput(text.value, sentences, { illustrationContext: readVisualContext(paths, pageId) });
  if (!v.ok) {
    const err = issuesToError(v.issues);
    throw new GenerationError(err.code, err.message, { ...err.details });
  }
  const analysis = assembleAnalysis(sentences, v.output);
  write(pageFiles(paths, pageId).analysis, analysis);
  return analysis;
}

export function recordAnalysis(paths: Paths, pageId: string, analysis: StorybookAnalysis): void {
  write(pageFiles(paths, pageId).analysis, analysis);
}

export function readAnalysis(paths: Paths, pageId: string): StorybookAnalysis {
  return readJson(pageFiles(paths, pageId).analysis, 'analysis');
}

export function planningSeed(paths: Paths, pageId: string): string {
  return buildScenePlanPrompt(readAnalysis(paths, pageId), readCreativeDirection(paths, pageId));
}

/** Validates and compiles the architect's raw reply with the existing compiler, then records the plan. */
export function acceptPlanReply(paths: Paths, pageId: string, reply: string, ledger: Ledger): ScenePlan {
  const analysis = readAnalysis(paths, pageId);
  const text = parseFinalText(reply);
  if (!text.ok) throw new GenerationError(text.error.code, text.error.message, { ...text.error.details });
  const compiled = compileScenePlan(text.value, analysis, undefined, { legacySeeAndSpeak: 'reject', enforcePageCaps: true });
  if (!compiled.ok) throw new GenerationError(compiled.error.code, compiled.error.message, { ...compiled.error.details });
  write(pageFiles(paths, pageId).intent, text.value);
  recordPlan(paths, pageId, compiled.plan, ledger);
  return compiled.plan;
}

export interface RecompileResult {
  plan: ScenePlan;
  keys: string[];
  newKeys: string[];
  written: boolean;
}

/**
 * Replaces a page's plan from a new intent (compiled against the stored analysis) or a ready plan,
 * then records it. Unless `allowNew`, every Requirement_Key must already be `succeeded` in the
 * ledger; otherwise nothing is written and the offending keys are reported.
 */
export function recompilePlan(
  paths: Paths,
  pageId: string,
  ledger: Ledger,
  source: { intentFile: string } | { planFile: string },
  allowNew: boolean,
): RecompileResult {
  let plan: ScenePlan;
  let intent: unknown;
  if ('intentFile' in source) {
    intent = JSON.parse(readFileSync(source.intentFile, 'utf8'));
    const compiled = compileScenePlan(intent, readAnalysis(paths, pageId), undefined, { legacySeeAndSpeak: 'reject', enforcePageCaps: true });
    if (!compiled.ok) throw new GenerationError(compiled.error.code, compiled.error.message, { ...compiled.error.details });
    plan = compiled.plan;
  } else {
    plan = JSON.parse(readFileSync(source.planFile, 'utf8')) as ScenePlan;
  }
  const keys = requirementsFromPlan(ledger.bookId, plan).generated.map((r) => r.key);
  const entries = ledger.read().entries;
  const newKeys = keys.filter((k) => entries[k]?.status !== 'succeeded');
  if (newKeys.length > 0 && !allowNew) {
    throw new GenerationError('NEW_REQUIREMENT_KEYS', 'The new plan needs requirements that are not succeeded in the ledger; nothing was written (pass --allow-new to record them).', { newKeys });
  }
  if (intent !== undefined) write(pageFiles(paths, pageId).intent, intent);
  recordPlan(paths, pageId, plan, ledger);
  return { plan, keys, newKeys, written: true };
}

export interface RequirementSummary {
  key: string;
  kind: 'asset' | 'sound' | 'narration';
  id: string;
  status: string;
  cached: boolean;
  resultPath: string;
  /** `discovery` for Word Discovery requirements, `greeting` or `fallback` for character lines; absent for story requirements. */
  role?: 'discovery' | 'greeting' | 'fallback';
}

/** Stores the plan and registers every generated requirement in the ledger (idempotent). */
export function recordPlan(paths: Paths, pageId: string, plan: ScenePlan, ledger: Ledger): RequirementSummary[] {
  write(pageFiles(paths, pageId).plan, plan);
  const reqs = requirementsFromPlan(ledger.bookId, plan);
  return ledger.update((l) =>
    reqs.generated.map((r) => {
      const e = registerRequirement(l, r.key, r.inputs, pageId);
      return {
        key: r.key,
        kind: r.inputs.kind,
        id: requirementId(r.inputs),
        status: e.status,
        cached: e.status === 'succeeded' && cachedFileOk(e),
        resultPath: resultPathFor(paths, r.key),
        ...(r.role ? { role: r.role } : {}),
      };
    }),
  );
}

export function readPlan(paths: Paths, pageId: string): ScenePlan {
  return readJson(pageFiles(paths, pageId).plan, 'plan');
}

export function requirementSummaries(paths: Paths, pageId: string, ledger: Ledger): RequirementSummary[] {
  const plan = readPlan(paths, pageId);
  const l = ledger.read();
  return pageRequirements(paths, ledger.bookId, pageId, plan).map((r) => {
    const e = l.entries[r.key];
    return {
      key: r.key,
      kind: r.inputs.kind,
      id: requirementId(r.inputs),
      status: e?.status ?? 'unregistered',
      cached: e ? e.status === 'succeeded' && cachedFileOk(e) : false,
      resultPath: resultPathFor(paths, r.key),
      ...(r.role ? { role: r.role } : {}),
    };
  });
}

// --- Word Discovery enrichment (`plan-discoveries`) ----------------------------------------------

/** Meshy cost of one generated asset: 20 (preview) + 10 (refine). */
export const MESHY_CREDITS_PER_ASSET = 30;

export type VisualResolution = 'reused-story-asset' | 'reused-cached' | 'procedural' | 'new';

export interface DiscoveryReport {
  bookId: string;
  pageId: string;
  dryRun: boolean;
  discoveries: Array<{
    id: string;
    word: string;
    entityRef: string;
    facts: Array<{
      factIndex: number;
      text: string;
      assetId: string;
      resolution: VisualResolution;
      heightMeters: number;
      key?: string;
      prompt?: string;
      shape?: string;
      color?: string;
    }>;
  }>;
  /** Unique new generate-assets (one per requirement key). */
  newAssets: Array<{ key: string; assetId: string; prompt: string; heightMeters: number }>;
  counts: { newAssets: number; reusedCached: number; reusedStoryAssets: number; procedural: number; newSounds: number };
  estimate: { meshyCredits: number; meshyCreditsPerAsset: number; elevenLabsSounds: number; suggestedMeshyBudget: number; suggestedSoundBudget: number };
  nextCommands: string[];
}

/** Injectable agent steps; the defaults run the real Kiro CLI agents. Tests pass fakes. */
export interface DiscoveryAgents {
  analyzeDiscoveries?: typeof analyzeDiscoveries;
  planDiscoveries?: typeof planDiscoveries;
  /** Options for the real agents (cwd, process runner, timeouts). */
  agentOptions?: AgentRunOptions;
}

export const discoveryReportFile = (paths: Paths, pageId: string): string => join(paths.book, `discovery-report-${pageId}.json`);

/**
 * Throws when the story part of `after` differs from `before` in any byte: sentences, asset and
 * sound requirements (prompts, heights), scene configurations, or any story requirement key.
 */
export function assertStoryUnchanged(bookId: string, before: ScenePlan, after: ScenePlan): void {
  const a = stripDiscoveries(before);
  const b = stripDiscoveries(after);
  if (JSON.stringify(a) !== JSON.stringify(b)) {
    throw new GenerationError('STORY_CHANGED', 'The story part of the plan changed; nothing was written.');
  }
  const keysA = requirementsFromPlan(bookId, a).generated.map((r) => r.key);
  const keysB = requirementsFromPlan(bookId, b).generated.map((r) => r.key);
  if (JSON.stringify(keysA) !== JSON.stringify(keysB)) {
    throw new GenerationError('STORY_KEYS_CHANGED', 'Story requirement keys changed; nothing was written.');
  }
  const merged = new Set(requirementsFromPlan(bookId, after).generated.map((r) => r.key));
  const missing = keysA.filter((k) => !merged.has(k));
  if (missing.length > 0) throw new GenerationError('STORY_KEYS_CHANGED', 'A story requirement key is missing from the merged plan.', { missing });
}

/** Cost and reuse report for a plan with discoveries. Pure: reads the ledger, calls nothing paid. */
export function buildDiscoveryReport(
  paths: Paths,
  bookId: string,
  pageId: string,
  merged: ScenePlan,
  ledger: Ledger,
  dryRun: boolean,
): DiscoveryReport {
  const storyKeys = new Set(requirementsFromPlan(bookId, stripDiscoveries(merged)).generated.map((r) => r.key));
  const reqs = requirementsFromPlan(bookId, merged);
  const l = ledger.read();
  const entities = new Map((merged.discoveryEntities ?? []).map((e) => [e.assetId, e]));
  const newByKey = new Map<string, DiscoveryReport['newAssets'][number]>();
  const reusedCached = new Set<string>();
  const reusedStory = new Set<string>();
  const procedural = new Set<string>();

  const discoveries: DiscoveryReport['discoveries'] = (merged.discoveries ?? []).map((d) => ({
    id: d.id,
    word: d.word,
    entityRef: d.entityRef,
    facts: d.facts.map((f) => {
      const base = { factIndex: f.factIndex, text: f.text, assetId: f.visual.assetId, heightMeters: f.visual.heightMeters };
      if (f.visual.storyAsset) {
        reusedStory.add(f.visual.assetId);
        return { ...base, resolution: 'reused-story-asset' as const };
      }
      const e = entities.get(f.visual.assetId);
      if (!e || e.source.kind === 'procedural') {
        procedural.add(f.visual.assetId);
        return { ...base, resolution: 'procedural' as const, ...(e && e.source.kind === 'procedural' ? { shape: e.source.shape, color: e.source.color } : {}) };
      }
      const key = reqs.keyById[e.assetId]!;
      if (storyKeys.has(key)) {
        reusedStory.add(e.assetId);
        return { ...base, resolution: 'reused-story-asset' as const, key };
      }
      const entry = l.entries[key];
      if (entry?.status === 'succeeded' && cachedFileOk(entry)) {
        reusedCached.add(key);
        return { ...base, resolution: 'reused-cached' as const, key };
      }
      newByKey.set(key, { key, assetId: e.assetId, prompt: e.source.prompt, heightMeters: e.heightMeters });
      return { ...base, resolution: 'new' as const, key, prompt: e.source.prompt };
    }),
  }));

  const newSounds = reqs.generated.filter((r) => r.role === 'discovery' && r.inputs.kind === 'sound' && l.entries[r.key]?.status !== 'succeeded').length;
  const newAssets = [...newByKey.values()];
  const meshyCredits = newAssets.length * MESHY_CREDITS_PER_ASSET;
  const t = totals(l);
  const suggestedMeshyBudget = t.meshySpent + t.meshyReserved + meshyCredits;
  const suggestedSoundBudget = newSounds;
  return {
    bookId,
    pageId,
    dryRun,
    discoveries,
    newAssets,
    counts: { newAssets: newAssets.length, reusedCached: reusedCached.size, reusedStoryAssets: reusedStory.size, procedural: procedural.size, newSounds },
    estimate: { meshyCredits, meshyCreditsPerAsset: MESHY_CREDITS_PER_ASSET, elevenLabsSounds: newSounds, suggestedMeshyBudget, suggestedSoundBudget },
    nextCommands: [
      `npm run generation -- budget --book ${bookId} --meshy-credits ${suggestedMeshyBudget}${newSounds > 0 ? ` --sounds ${suggestedSoundBudget}` : ''}`,
      `npm run generation -- approve --book ${bookId} --meshy${newSounds > 0 ? ' --elevenlabs' : ''}`,
      `npm run generation -- direct --book ${bookId} --page ${pageId}`,
    ],
  };
}

/** Plain-text rendering of the report for the terminal. */
export function formatDiscoveryReport(r: DiscoveryReport): string {
  const lines: string[] = [`Word Discovery plan for ${r.bookId}/${r.pageId}${r.dryRun ? ' (dry run, nothing recorded)' : ''}`, ''];
  for (const d of r.discoveries) {
    lines.push(`* ${d.word} (${d.entityRef})`);
    for (const f of d.facts) {
      const how =
        f.resolution === 'new' ? `NEW generate-asset ${f.assetId}, ${f.heightMeters} m: "${f.prompt}"`
        : f.resolution === 'procedural' ? `procedural ${f.shape ?? ''} ${f.color ?? ''}`.trim()
        : f.resolution === 'reused-cached' ? `reused cached requirement ${f.key}`
        : `reused story asset ${f.assetId}`;
      lines.push(`    ${f.factIndex + 1}. ${f.text}`, `       visual: ${how}`);
    }
  }
  lines.push(
    '',
    `New Meshy assets: ${r.counts.newAssets} (estimate ${r.estimate.meshyCredits} credits at ${r.estimate.meshyCreditsPerAsset} each)`,
    `Reused cached: ${r.counts.reusedCached}, reused story assets: ${r.counts.reusedStoryAssets}, procedural: ${r.counts.procedural}`,
    `New sounds (ElevenLabs): ${r.counts.newSounds}`,
    '',
    'Nothing paid has run. To generate after review, run:',
    ...r.nextCommands.map((c) => `  ${c}`),
  );
  return lines.join('\n');
}

export interface PlanDiscoveriesPageOptions extends DiscoveryAgents {
  /** Load the analysis from this file instead of the page's stored analysis. */
  analysisFile?: string;
  /** Write sidecar files only; do not record the plan, analysis or ledger entries. */
  dryRun?: boolean;
}

/** Creative direction and the architect's discovery preference, as the analyst's discovery prompt options. */
export function discoveryPromptOptions(paths: Paths, pageId: string): { creativeDirection?: string; preferredEntities?: string[] } {
  const creativeDirection = readCreativeDirection(paths, pageId);
  let preferred: string[] | undefined;
  try {
    preferred = readPlan(paths, pageId).featureAssignments?.discovery;
  } catch {
    preferred = undefined;
  }
  return { ...(creativeDirection ? { creativeDirection } : {}), ...(preferred && preferred.length > 0 ? { preferredEntities: preferred } : {}) };
}
/**
 * Enrichment of an existing page: analyst (discovery mode) then architect (discovery mode), merge,
 * assert the story part is byte-identical, then record the merged plan with the recompile mechanism
 * (or write a sidecar for a dry run). Uses Kiro inference through the agents; calls no paid provider.
 */
export async function planDiscoveriesForPage(paths: Paths, pageId: string, ledger: Ledger, o: PlanDiscoveriesPageOptions = {}): Promise<DiscoveryReport> {
  const story = readStory(paths, pageId);
  const analysis: StorybookAnalysis = o.analysisFile ? (JSON.parse(readFileSync(o.analysisFile, 'utf8')) as StorybookAnalysis) : readAnalysis(paths, pageId);
  const plan = readPlan(paths, pageId);
  const agentOptions: AgentRunOptions = { cwd: paths.root, ...(o.agentOptions ?? {}) };

  const a = await (o.analyzeDiscoveries ?? analyzeDiscoveries)(story, analysis, agentOptions);
  if (!a.ok) throw new GenerationError(a.error.code, a.error.message, { ...a.error.details, step: 'analyze-discoveries' });
  const enriched: StorybookAnalysis = { ...analysis, discoveries: a.discoveries };

  const base = stripDiscoveries(plan);
  const p = await (o.planDiscoveries ?? planDiscoveries)(base, enriched, agentOptions);
  if (!p.ok) throw new GenerationError(p.error.code, p.error.message, { ...p.error.details, step: 'plan-discoveries' });
  return recordDiscoveries(paths, pageId, ledger, plan, enriched, p.plan, o.dryRun === true);
}

/**
 * Asserts the story part is byte-identical, then records the merged plan and the enriched analysis with the
 * recompile mechanism (or writes sidecars for a dry run) and returns the cost report. Shared by Direct mode
 * (`plan-discoveries`) and the Crew `submit_discovery_plan` tool.
 */
export function recordDiscoveries(paths: Paths, pageId: string, ledger: Ledger, plan: ScenePlan, enriched: StorybookAnalysis, merged: ScenePlan, dry: boolean): DiscoveryReport {
  const f = pageFiles(paths, pageId);
  assertStoryUnchanged(ledger.bookId, plan, merged);
  if (dry) {
    write(join(f.dir, 'plan.discoveries.dry-run.json'), merged);
    write(join(f.dir, 'analysis.discoveries.dry-run.json'), enriched);
  } else {
    const sidecar = join(f.dir, 'plan.discoveries.json');
    write(sidecar, merged);
    recordAnalysis(paths, pageId, enriched);
    // Same mechanism as `recompile-plan`; new requirement keys are registered as pending (no paid call).
    recompilePlan(paths, pageId, ledger, { planFile: sidecar }, true);
  }
  const report = buildDiscoveryReport(paths, ledger.bookId, pageId, merged, ledger, dry);
  write(discoveryReportFile(paths, pageId), report);
  return report;
}
