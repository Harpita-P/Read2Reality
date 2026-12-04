// The Plan_Phase, shared by Crew and Direct mode. No provider spend: Kiro inference for analysis, planning,
// discoveries and personas, one free voice-list GET, and deterministic narration planning. It ends by writing
// the CostReport (`.generation/<book>/cost-report-<page>.json`) that the parent approves.
//   Crew:   the conductor runs the agent rounds (crew.ts planPhaseSeed); `finalizePlan` runs afterwards.
//   Direct: `planPageDirect` runs the same rounds in TypeScript, then the same `finalizePlan`.
import { existsSync } from 'node:fs';
import { analyzeStory, planScene, type ProcessRunner } from '@wonderpages/generation-engine';
import type { AvailableVoice, CostReport } from '@wonderpages/shared';
import { buildCostReport, writeCostReport } from './costReport';
import { planFeatures, readCreativeDirection } from './features';
import { Ledger } from './ledger';
import { planNarrationForPage } from './narrationPage';
import { type DiscoveryAgents, pageFiles, planDiscoveriesForPage, readAnalysis, readPlan, readStory, readVisualContext, recordAnalysis, recordPlan } from './page';
import { GenerationError, bookPaths, type Paths } from './paths';
import { eligibleSlugs, planPersonasForPage, type PlanPersonasPageOptions } from './personas';
import { readPersonas } from './conversationRequirements';
import { readRunConfig } from './runConfig';

/** The Plan_Phase must not run with spend approved: the run.json approvals are the parent's switch for the next phase. */
export function assertNoSpendApprovals(paths: Paths, bookId: string): void {
  const c = readRunConfig(paths, bookId);
  const on = Object.entries(c.approvals).filter(([, v]) => v === true).map(([k]) => k);
  if (c.conversation?.approved === true) on.push('conversation');
  if (on.length > 0) {
    throw new GenerationError('PLAN_PHASE_APPROVALS', `The plan phase runs with every approval off; run.json still approves: ${[...new Set(on)].join(', ')}. Revoke them first (approve --revoke).`);
  }
}

export interface FinalizeOptions {
  /** The account's voices (tests inject a list; the default is the free GET /v1/voices when character voices are overridden). */
  voices?: readonly AvailableVoice[];
  now?: Date;
}

/**
 * After the agent rounds: apply the parent's voice choices, plan Read Aloud narration when it is on, and write the
 * CostReport. Idempotent. Rounds that were wanted but did not complete become `warnings` on the report.
 */
export async function finalizePlan(paths: Paths, pageId: string, ledger: Ledger, o: FinalizeOptions = {}): Promise<{ report: CostReport; file: string }> {
  if (!existsSync(pageFiles(paths, pageId).plan)) throw new GenerationError('MISSING_PLAN', 'The page has no plan, so there is nothing to price.');
  const features = planFeatures(paths, pageId);
  const plan = readPlan(paths, pageId);
  const warnings: string[] = [];
  if (features.discoveries && (plan.discoveries?.length ?? 0) === 0) warnings.push('Word discoveries were not added to this page.');
  const personas = readPersonas(paths, pageId);
  if (features.conversations) {
    const eligible = existsSync(pageFiles(paths, pageId).analysis) ? eligibleSlugs(readAnalysis(paths, pageId)) : [];
    if (eligible.length > 0 && !personas) warnings.push('Character conversations were not planned (no personas were recorded).');
    const overrides = features.voices?.characterVoiceIds;
    if (personas && overrides && Object.keys(overrides).length > 0) {
      const own = Object.fromEntries(Object.entries(overrides).filter(([slug]) => personas.personas.some((p) => p.entityRef === slug)));
      if (Object.keys(own).length > 0) await planPersonasForPage(paths, pageId, ledger, { voiceFor: own, ...(o.voices ? { voices: o.voices } : {}) });
    }
  }
  if (features.narration) planNarrationForPage(paths, pageId, ledger, features.voices?.narratorVoiceId ? { voiceId: features.voices.narratorVoiceId } : {});
  const report = buildCostReport(paths, pageId, ledger, warnings, o.now);
  return { report, file: writeCostReport(paths, pageId, report) };
}

export interface DirectPlanDeps {
  analyzeStory?: typeof analyzeStory;
  planScene?: typeof planScene;
  discovery?: DiscoveryAgents;
  personas?: Pick<PlanPersonasPageOptions, 'plan' | 'voices'>;
  /** Process runner for the analysis and planning agents (tests inject a fake). */
  agentRunner?: ProcessRunner;
  now?: Date;
}

/**
 * Direct-mode Plan_Phase (`plan` command): analysis, planning, discoveries, personas, narration plan and the
 * CostReport, driven from TypeScript with the same validators, recorders and ledger as the Crew rounds.
 */
export async function planPageDirect(root: string, bookId: string, pageId: string, deps: DirectPlanDeps = {}): Promise<{ report: CostReport; file: string; kiroCredits: number }> {
  const paths = bookPaths(root, bookId);
  const ledger = new Ledger(paths.ledger, paths.lock, bookId);
  assertNoSpendApprovals(paths, bookId);
  const features = planFeatures(paths, pageId);
  const f = pageFiles(paths, pageId);
  const runner = deps.agentRunner ? { runner: deps.agentRunner } : {};
  const ctx = readVisualContext(paths, pageId);
  const direction = readCreativeDirection(paths, pageId);
  const dir = direction ? { creativeDirection: direction } : {};
  let kiroCredits = 0;
  if (!existsSync(f.analysis)) {
    const r = await (deps.analyzeStory ?? analyzeStory)(readStory(paths, pageId), { cwd: paths.root, ...runner, ...dir, ...(ctx ? { illustrationContext: ctx } : {}) });
    if (!r.ok) throw new GenerationError(r.error.code, r.error.message, { ...r.error.details });
    kiroCredits += r.metrics.credits ?? 0;
    recordAnalysis(paths, pageId, r.analysis);
  }
  if (!existsSync(f.plan)) {
    const r = await (deps.planScene ?? planScene)(readAnalysis(paths, pageId), { cwd: paths.root, ...runner, ...dir, ...(ctx ? { illustrationContext: ctx } : {}) });
    if (!r.ok) throw new GenerationError(r.error.code, r.error.message, { ...r.error.details });
    kiroCredits += r.metrics.credits ?? 0;
    recordPlan(paths, pageId, r.plan, ledger);
  }
  if (features.discoveries && (readPlan(paths, pageId).discoveries?.length ?? 0) === 0) {
    try {
      await planDiscoveriesForPage(paths, pageId, ledger, { ...(deps.discovery ?? {}), agentOptions: { cwd: paths.root, ...runner, ...(deps.discovery?.agentOptions ?? {}) } });
    } catch (e) {
      if (!(e instanceof GenerationError)) throw e; // a rejected discovery round leaves the page plannable without it
    }
  }
  if (features.conversations && !readPersonas(paths, pageId) && eligibleSlugs(readAnalysis(paths, pageId)).length > 0) {
    try {
      await planPersonasForPage(paths, pageId, ledger, { ...(deps.personas ?? {}), agentOptions: { cwd: paths.root, ...runner } });
    } catch (e) {
      if (!(e instanceof GenerationError)) throw e;
    }
  }
  const done = await finalizePlan(paths, pageId, ledger, { ...(deps.personas?.voices ? { voices: deps.personas.voices } : {}), ...(deps.now ? { now: deps.now } : {}) });
  return { ...done, kiroCredits };
}
