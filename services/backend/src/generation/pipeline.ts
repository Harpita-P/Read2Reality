// One entry for the whole pipeline. Direct_Mode drives analysis, planning and the generation steps
// from TypeScript; Crew_Mode lets the conductor do the same through Kiro Crew. Both end in the same
// buildPackage over the shared ledger, so the Experience_Package is identical in shape.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ProcessRunner } from '@wonderpages/generation-engine';
import { createContext } from './context';
import { runCoverStep } from './cover';
import type { CostReport } from '@wonderpages/shared';
import { conductorSeed, type CrewPhase, crewOutcome, type CrewOutcome, runConductor } from './crew';
import { assertNoSpendApprovals, finalizePlan } from './planPhase';
import { generateDirect, type DirectOptions, type DirectResult } from './direct';
import { buildPackage, type PackageResult } from './packaging';
import { pronunciationsQuietly } from './pronunciation';
import { pageFiles, recordStory, writeRunMarker } from './page';
import { bookPaths, GenerationError } from './paths';
import { readRunConfig, revokeAllApprovals } from './runConfig';
export interface CrewModeOptions {
  /** Kiro credit limit; defaults to run.json's maxKiroCredits. One of them is required. */
  kiroBudget?: number;
  timeoutSeconds?: number;
  idleGraceSeconds?: number;
  runner?: ProcessRunner;
  executable?: string;
  /**
   * `plan`: no-spend Plan_Phase (needs every approval off), ends with the CostReport and builds no package.
   * `generate`: the page is already planned; runs the requirement and packaging rounds. Absent: the classic single run.
   */
  phase?: CrewPhase;
  /** Generate phase: turn every approval off when the run ends (the approval belongs to this run only). */
  revokeApprovalsAfter?: boolean;
}
export type GenerateExperienceOptions = Omit<DirectOptions, 'context'> & {
  mode: 'direct' | 'crew';
  crew?: CrewModeOptions;
  context?: DirectOptions['context'];
};
export interface ExperienceResult extends Partial<Pick<DirectResult, 'steps'>> {
  mode: 'direct' | 'crew';
  /** Absent only when Crew_Mode ended before any plan existed. */
  package?: PackageResult;
  kiroCredits: number;
  /** Crew_Mode only. */
  crew?: CrewOutcome & { exitCode: number };
  /** Plan phase only. */
  costReport?: CostReport;
  costReportFile?: string;
}
/** The optional Gemini cover, after the parent's approval and before approvals are revoked. Never throws, never blocks. */
export async function coverQuietly(paths: ReturnType<typeof bookPaths>, pageId: string): Promise<void> {
  if (!existsSync(pageFiles(paths, pageId).plan)) return;
  const r = await runCoverStep(paths, { pageId });
  if (r.status === 'failed') process.stderr.write(`cover: ${r.code}: ${r.message}\n`);
}
export async function generateExperience(o: GenerateExperienceOptions): Promise<ExperienceResult> {
  if (o.mode === 'direct') {
    const r = await generateDirect(o);
    await coverQuietly(bookPaths(o.root, o.bookId), o.pageId);
    return { mode: 'direct', package: r.package, steps: r.steps, kiroCredits: r.kiroCredits };
  }
  const startedAt = new Date().toISOString();
  const paths = bookPaths(o.root, o.bookId);
  if (o.story) recordStory(paths, o.pageId, o.story);
  const c = o.crew ?? {};
  const kiroBudget = c.kiroBudget ?? readRunConfig(paths, o.bookId).budget.maxKiroCredits;
  if (kiroBudget === undefined) throw new GenerationError('USAGE', 'Set a Kiro credit budget first: `budget --kiro-credits N` or pass --kiro-budget N.');
  mkdirSync(paths.book, { recursive: true });
  const seedFile = join(paths.book, `seed-${o.pageId}.txt`);
  if (c.phase === 'plan') assertNoSpendApprovals(paths, o.bookId);
  if (c.phase === 'generate' && !existsSync(pageFiles(paths, o.pageId).plan)) throw new GenerationError('MISSING_PLAN', 'The generate phase needs a planned page; run the plan phase first.');
  writeFileSync(seedFile, conductorSeed(paths, o.bookId, o.pageId, c.phase));
  writeRunMarker(paths, o.pageId, startedAt, c.phase); // the conductor's tools count only results newer than this
  const run = await runConductor(
    { root: paths.root, seedFile, timeoutSeconds: c.timeoutSeconds ?? 1800, idleGraceSeconds: c.idleGraceSeconds ?? 60, kiroBudget, ...(c.executable ? { executable: c.executable } : {}) },
    c.runner,
  );
  const outcome = { ...crewOutcome(run), exitCode: run.exitCode };
  const kiroCredits = outcome.credits ?? 0;
  if (c.phase === 'plan') {
    // Only a clean run with a plan is priced; otherwise the job reports the failure and can retry.
    if (!outcome.ok || !existsSync(pageFiles(paths, o.pageId).plan)) return { mode: 'crew', kiroCredits, crew: outcome };
    const ledger = createContext(paths.root, o.bookId).ledger;
    const done = await finalizePlan(paths, o.pageId, ledger);
    return { mode: 'crew', kiroCredits, crew: outcome, costReport: done.report, costReportFile: done.file };
  }
  const finish = async () => {
    await coverQuietly(paths, o.pageId);
    if (c.phase === 'generate' && c.revokeApprovalsAfter) revokeAllApprovals(paths, o.bookId);
  };
  if (!existsSync(pageFiles(paths, o.pageId).plan)) {
    await finish();
    return { mode: 'crew', kiroCredits, crew: outcome };
  }
  const ctx = createContext(paths.root, o.bookId);
  const warnings = outcome.ok ? [] : [`Crew run ended with ${outcome.code}: ${outcome.message}`];
  await pronunciationsQuietly(ctx, o.pageId); // touch-to-hear names: deterministic TypeScript, no agent, optional and non-fatal
  const pkg = buildPackage(paths, o.pageId, ctx.ledger, {
    mode: 'crew',
    startedAt,
    kiroCredits,
    warnings,
    crew: { status: outcome.code, exitCode: run.exitCode, ...(outcome.slot ? { runId: outcome.slot } : {}), ...(outcome.items ? { items: outcome.items } : {}) },
  });
  await ctx.close();
  await finish();
  return { mode: 'crew', package: pkg, kiroCredits, crew: outcome };
}
