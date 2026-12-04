// Word Discovery as Crew conductor rounds, following the persona_seed / submit_personas pattern:
//   discovery_analysis_seed -> storybook-analyst (discovery mode) -> submit_discovery_analysis
//   discovery_plan_seed     -> scene-architect   (discovery mode) -> submit_discovery_plan
// Every seed is deterministic and rebuilt on submit; the seed the worker received (read from its Crew
// transcript) must match byte for byte. Validation, merge, story-unchanged check and ledger registration are
// the same code as the Direct-mode `plan-discoveries` (validateDiscoveryOutput, validateDiscoveryPlanOutput,
// mergeDiscoveries, recordDiscoveries). Nothing paid runs.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  buildDiscoveryPlanPrompt,
  buildDiscoveryPrompt,
  issuesToError,
  mergeDiscoveries,
  parseFinalText,
  planIssuesToError,
  segmentStory,
  stripDiscoveries,
  validateDiscoveryOutput,
  validateDiscoveryPlanOutput,
} from '@wonderpages/generation-engine';
import type { AnalysisDiscovery, StorybookAnalysis } from '@wonderpages/shared';
import { readCreativeDirection } from './features';
import { assertExactSeed, readWorkerReply, WORKER_BUDGET_LINE } from './crewSessions';
import type { Ledger } from './ledger';
import { type DiscoveryReport, discoveryPromptOptions, readAnalysis, readPlan, readStory, recordDiscoveries } from './page';
import { GenerationError, type Paths } from './paths';

export const WORKER_ANALYST = 'storybook-analyst';
export const WORKER_ARCHITECT = 'scene-architect';

/** The validated discovery list of the analyst round; the stored analysis itself is untouched until the plan round. */
export const discoveryAnalysisFile = (paths: Paths, pageId: string): string => join(paths.page(pageId), 'discoveries.analysis.json');

/** True once the analyst round has been submitted (even with an empty list), so the round is not offered twice. */
export const discoveryAnalysisDone = (paths: Paths, pageId: string): boolean => existsSync(discoveryAnalysisFile(paths, pageId));

function readDiscoveryAnalysis(paths: Paths, pageId: string): AnalysisDiscovery[] {
  const f = discoveryAnalysisFile(paths, pageId);
  if (!existsSync(f)) throw new GenerationError('NO_DISCOVERY_ANALYSIS', 'No discovery analysis recorded; run discovery_analysis_seed and submit_discovery_analysis first.');
  return (JSON.parse(readFileSync(f, 'utf8')) as { discoveries: AnalysisDiscovery[] }).discoveries;
}

/** The stored analysis must describe the stored story, as in `analyzeDiscoveries`. */
function assertAnalysisMatchesStory(paths: Paths, pageId: string, analysis: StorybookAnalysis): void {
  const seg = segmentStory(readStory(paths, pageId));
  const ok = seg.length === analysis.sentences.length && seg.every((s, i) => s.id === analysis.sentences[i]!.id && s.text === analysis.sentences[i]!.text);
  if (!ok) throw new GenerationError('SEGMENTATION_MISMATCH', 'The story text does not match the stored analysis.');
}

/** What the conductor dispatches to storybook-analyst for the discovery round, verbatim (budget line included). */
export function discoveryAnalysisDispatchSeed(paths: Paths, pageId: string): string {
  const analysis = readAnalysis(paths, pageId);
  assertAnalysisMatchesStory(paths, pageId, analysis);
  return WORKER_BUDGET_LINE + buildDiscoveryPrompt(analysis, discoveryPromptOptions(paths, pageId));
}

export function submitDiscoveryAnalysis(paths: Paths, pageId: string, workerSession: string, home?: string): { discoveries: AnalysisDiscovery[]; seedSha256: string } {
  const analysis = readAnalysis(paths, pageId);
  assertAnalysisMatchesStory(paths, pageId, analysis);
  const w = readWorkerReply(workerSession, WORKER_ANALYST, paths.root, home);
  const seedSha256 = assertExactSeed(w.prompt, [buildDiscoveryPrompt(analysis, discoveryPromptOptions(paths, pageId))]);
  const text = parseFinalText(w.reply);
  if (!text.ok) throw new GenerationError(text.error.code, text.error.message, { ...text.error.details });
  const v = validateDiscoveryOutput(text.value, analysis);
  if (!v.ok) {
    const err = issuesToError(v.issues);
    throw new GenerationError(err.code, err.message, { ...err.details });
  }
  const f = discoveryAnalysisFile(paths, pageId);
  mkdirSync(join(f, '..'), { recursive: true });
  writeFileSync(f, JSON.stringify({ schemaVersion: 'discovery-analysis.v1', discoveries: v.discoveries }, null, 2) + '\n');
  return { discoveries: v.discoveries, seedSha256 };
}

interface PlanInputs {
  analysis: StorybookAnalysis;
  enriched: StorybookAnalysis;
  plan: ReturnType<typeof readPlan>;
  base: ReturnType<typeof stripDiscoveries>;
}
function planInputs(paths: Paths, pageId: string): PlanInputs {
  const analysis = readAnalysis(paths, pageId);
  const discoveries = readDiscoveryAnalysis(paths, pageId);
  if (discoveries.length === 0) throw new GenerationError('NO_DISCOVERIES', 'The analyst found no discoveries for this page; skip the discovery plan round.');
  const plan = readPlan(paths, pageId);
  return { analysis, enriched: { ...analysis, discoveries }, plan, base: stripDiscoveries(plan) };
}

/** What the conductor dispatches to scene-architect for the discovery round, verbatim (budget line included). */
export function discoveryPlanDispatchSeed(paths: Paths, pageId: string): string {
  const i = planInputs(paths, pageId);
  return WORKER_BUDGET_LINE + buildDiscoveryPlanPrompt(i.base, i.enriched, readCreativeDirection(paths, pageId));
}

export function submitDiscoveryPlan(paths: Paths, pageId: string, ledger: Ledger, workerSession: string, home?: string): { report: DiscoveryReport; seedSha256: string } {
  const i = planInputs(paths, pageId);
  const w = readWorkerReply(workerSession, WORKER_ARCHITECT, paths.root, home);
  const seedSha256 = assertExactSeed(w.prompt, [buildDiscoveryPlanPrompt(i.base, i.enriched, readCreativeDirection(paths, pageId))]);
  const text = parseFinalText(w.reply);
  if (!text.ok) throw new GenerationError(text.error.code, text.error.message, { ...text.error.details });
  const compiled = validateDiscoveryPlanOutput(text.value, i.base, i.enriched);
  if (!compiled.ok) {
    const err = planIssuesToError(compiled.issues);
    throw new GenerationError(err.code, err.message, { ...err.details });
  }
  const merged = mergeDiscoveries(i.base, compiled);
  return { report: recordDiscoveries(paths, pageId, ledger, i.plan, i.enriched, merged, false), seedSha256 };
}
