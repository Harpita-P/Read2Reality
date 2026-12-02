// Resuming a generate phase: what is still to do for a page (read-only), and the guard that stops a run from
// starting workers that could only skip. Pure reads of the ledger, run.json and the page plan; nothing is written.
import type { CostReport } from '@wonderpages/shared';
import { buildCostReport } from './costReport';
import { decide, type Ledger } from './ledger';
import { pageRequirements } from './narration';
import { readPlan } from './page';
import { GenerationError, type Paths } from './paths';
import { readRunConfig } from './runConfig';
import { cachedFileOk } from './steps';

export interface PendingWork {
  /** Requirements a new submission would start (pending, skipped or failed with attempts left). Each needs its approval. */
  start: Array<{ key: string; kind: 'asset' | 'sound' | 'narration'; role?: string }>;
  /** Submitted or reserved requirements: a run polls or finishes them without a new approval. */
  resume: string[];
  /** Failed downloads of finished Meshy tasks: re-downloaded for free by a run, no approval or budget needed. */
  recover: string[];
  /** Uncertain submissions (never retried automatically) and exhausted ones: a person decides. */
  ambiguous: string[];
  exhausted: string[];
}

export function pendingWork(paths: Paths, pageId: string, ledger: Ledger): PendingWork {
  const bookId = ledger.bookId;
  const budget = readRunConfig(paths, bookId).budget;
  const l = ledger.read();
  const out: PendingWork = { start: [], resume: [], recover: [], ambiguous: [], exhausted: [] };
  for (const r of pageRequirements(paths, bookId, pageId, readPlan(paths, pageId))) {
    const e = l.entries[r.key];
    if (!e) {
      out.start.push({ key: r.key, kind: r.inputs.kind, ...(r.role ? { role: r.role } : {}) });
      continue;
    }
    const d = decide(e, budget, cachedFileOk);
    if (d.action === 'start') out.start.push({ key: r.key, kind: r.inputs.kind, ...(r.role ? { role: r.role } : {}) });
    else if (d.action === 'resume') out.resume.push(r.key);
    else if (d.action === 'recover') out.recover.push(r.key);
    else if (d.action === 'blocked' && d.code === 'AMBIGUOUS') out.ambiguous.push(r.key);
    else if (d.action === 'blocked' && d.code === 'ATTEMPTS_EXHAUSTED') out.exhausted.push(r.key);
  }
  return out;
}

/**
 * Refuses a generate run in which every requirement that needs a new submission lacks its approval: the workers
 * could only report APPROVAL_REQUIRED, and each of them costs Kiro credits. Resumes and a package-only run pass.
 */
export function assertGenerateApprovals(paths: Paths, bookId: string, pageId: string, ledger: Ledger): void {
  const c = readRunConfig(paths, bookId);
  const approved = (w: PendingWork['start'][number]): boolean =>
    w.kind === 'asset' ? c.approvals.meshy === true : w.kind === 'sound' ? c.approvals.elevenlabs === true : w.role ? c.approvals.conversation === true || c.conversation?.approved === true : c.approvals.narration === true;
  const { start } = pendingWork(paths, pageId, ledger);
  if (start.length > 0 && !start.some(approved)) {
    throw new GenerationError('APPROVAL_REQUIRED', `${start.length} requirement(s) still need paid generation but none of their approvals is on in run.json. Review and approve them first; no workers were started.`);
  }
}

export type ResumeAction = 'approval' | 'start' | 'reconcile';
export interface ResumePlan {
  action: ResumeAction;
  report: CostReport;
  ambiguous: string[];
}

/**
 * Re-prices a generate phase from the live ledger. `approval`: new paid work remains, so a person must approve it.
 * `start`: nothing paid is left (finished work, resumes and packaging only). `reconcile`: only uncertain or exhausted
 * submissions remain, which a person must settle before anything can run.
 */
export function planResume(paths: Paths, pageId: string, ledger: Ledger): ResumePlan {
  const report = buildCostReport(paths, pageId, ledger);
  const w = pendingWork(paths, pageId, ledger);
  // A resume that still has to submit its refine is paid work too (already reserved, but a person should see it).
  const paidResume = report.requirements.some((r) => r.status === 'resume' && r.estCredits > 0);
  const action: ResumeAction = w.start.length > 0 || paidResume ? 'approval' : w.resume.length === 0 && w.ambiguous.length + w.exhausted.length > 0 ? 'reconcile' : 'start';
  return { action, report, ambiguous: [...w.ambiguous, ...w.exhausted] };
}

/**
 * True when the generate phase has nothing left for a provider or an agent: no requirement to start or resume.
 * Only packaging (and free re-downloads of finished tasks) remain, so no Crew run or Kiro credits are needed.
 * An unreadable plan counts as not packaging-only; the normal run reports it.
 */
export function packagingOnly(paths: Paths, pageId: string, ledger: Ledger): boolean {
  try {
    const w = pendingWork(paths, pageId, ledger);
    return w.start.length === 0 && w.resume.length === 0;
  } catch {
    return false;
  }
}
