// Planner validation retry: at most one corrected re-dispatch per page and conductor run. The retry
// seed is built here, not by the conductor model, so it stays deterministic and verifiable.
import { GenerationError } from './paths';

export const MAX_PLAN_ATTEMPTS = 2;

/** Failures that mean "the reply is not available yet or came from the wrong place", not "rejected". */
const NOT_A_REJECTION = new Set(['INVALID_SESSION', 'SESSION_NOT_FOUND', 'SESSION_UNREADABLE', 'NO_WORKER_REPLY', 'WRONG_WORKER_AGENT', 'WRONG_WORKER_PROJECT', 'MISSING_ANALYSIS', 'PLAN_ATTEMPTS_EXHAUSTED']);
export const countsAsRejection = (e: GenerationError): boolean => !NOT_A_REJECTION.has(e.code);

/** The validator's issues (path and message), or the error message when there are none. */
export function feedbackFrom(e: GenerationError): string {
  const issues = e.details.issues;
  const lines = Array.isArray(issues)
    ? issues.slice(0, 15).flatMap((i) => {
        const o = i as { path?: unknown; message?: unknown };
        return typeof o?.message === 'string' ? [`${typeof o.path === 'string' ? o.path : '$'}: ${o.message}`] : [];
      })
    : [];
  return (lines.length > 0 ? lines.join('; ') : `${e.code}: ${e.message}`).slice(0, 1500);
}

export function retrySeed(base: string, feedback: string): string {
  return `${base}\n\nYour previous reply was rejected: ${feedback}\nReply again with one corrected JSON object.`;
}

export class PlanAttempts {
  private readonly pages = new Map<string, { rejections: number; feedback: string }>();
  private run: number | undefined;

  /** Attempts belong to one run: a new run start (the server process outlives runs) clears them. */
  useRun(runStartMs: number): void {
    if (this.run !== runStartMs) this.pages.clear();
    this.run = runStartMs;
  }

  rejections(pageId: string): number {
    return this.pages.get(pageId)?.rejections ?? 0;
  }

  exhausted(pageId: string): boolean {
    return this.rejections(pageId) >= MAX_PLAN_ATTEMPTS;
  }

  /** The one seed the next planner dispatch must carry. Refuses once the retry is used up. */
  expectedSeed(pageId: string, base: string): string {
    if (this.exhausted(pageId)) throw new GenerationError('PLAN_ATTEMPTS_EXHAUSTED', `The plan was rejected ${MAX_PLAN_ATTEMPTS} times; do not dispatch the planner again.`, { retryAllowed: false });
    const s = this.pages.get(pageId);
    return s ? retrySeed(base, s.feedback) : base;
  }

  recordRejection(pageId: string, e: GenerationError): { attempt: number; retryAllowed: boolean } {
    const rejections = this.rejections(pageId) + 1;
    this.pages.set(pageId, { rejections, feedback: feedbackFrom(e) });
    return { attempt: rejections, retryAllowed: rejections < MAX_PLAN_ATTEMPTS };
  }

  recordSuccess(pageId: string): void {
    this.pages.delete(pageId);
  }
}
