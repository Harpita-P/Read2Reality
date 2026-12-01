// Submission of specialist replies. The seed each worker received is read back from its Crew
// transcript and must equal the deterministic seed byte for byte, so the conductor model cannot
// alter a specialist's input; only then is the reply validated and recorded.
import type { ScenePlan, StorybookAnalysis } from '@wonderpages/shared';
import { countsAsRejection, type PlanAttempts } from './attempts';
import { assertExactSeed, readWorkerReply, WORKER_BUDGET_LINE } from './crewSessions';
import type { Ledger } from './ledger';
import { acceptAnalysisReply, acceptPlanReply, analysisSeed, planningSeed } from './page';
import { GenerationError, type Paths } from './paths';

/** What the conductor dispatches to storybook-analyst, verbatim (budget line included). */
export const analysisDispatchSeed = (paths: Paths, pageId: string): string => WORKER_BUDGET_LINE + analysisSeed(paths, pageId);

/** What the conductor dispatches to scene-architect, verbatim; includes feedback after a rejection. */
export const planningDispatchSeed = (paths: Paths, pageId: string, attempts: PlanAttempts): string => WORKER_BUDGET_LINE + attempts.expectedSeed(pageId, planningSeed(paths, pageId));

export function submitAnalysis(paths: Paths, pageId: string, workerSession: string, home?: string): { analysis: StorybookAnalysis; seedSha256: string } {
  const w = readWorkerReply(workerSession, 'storybook-analyst', paths.root, home);
  const seedSha256 = assertExactSeed(w.prompt, [analysisSeed(paths, pageId)]);
  return { analysis: acceptAnalysisReply(paths, pageId, w.reply), seedSha256 };
}

export function submitPlan(paths: Paths, pageId: string, ledger: Ledger, workerSession: string, attempts: PlanAttempts, home?: string): { plan: ScenePlan; seedSha256: string; attempt: number } {
  const expected = attempts.expectedSeed(pageId, planningSeed(paths, pageId)); // throws when exhausted
  try {
    const w = readWorkerReply(workerSession, 'scene-architect', paths.root, home);
    const seedSha256 = assertExactSeed(w.prompt, [expected]);
    const plan = acceptPlanReply(paths, pageId, w.reply, ledger);
    const attempt = attempts.rejections(pageId) + 1;
    attempts.recordSuccess(pageId);
    return { plan, seedSha256, attempt };
  } catch (e) {
    if (!(e instanceof GenerationError) || !countsAsRejection(e)) throw e;
    const r = attempts.recordRejection(pageId, e);
    throw new GenerationError(e.code, e.message, { ...e.details, attempt: r.attempt, retryAllowed: r.retryAllowed });
  }
}
