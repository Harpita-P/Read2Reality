// Which jobs the home screen offers to resume, and what "Resume" does for each. Pure so it can be tested.
import type { JobSnapshot } from '../api/types';

export type ResumeKind = 'open' | 'retry' | 'retry-plan';

export interface ResumeItem {
  job: JobSnapshot;
  kind: ResumeKind;
  /** Primary button text. */
  label: string;
  /** `retry-plan` re-runs planning (Kiro credits), so it needs a second, explicit click. */
  confirm: boolean;
  statusText: string;
  modeText: string;
}

export const RESUMABLE_STATUSES = ['awaiting-approval', 'planning', 'generating', 'packaging', 'cancelled', 'failed'] as const;
const RESUMABLE = new Set<string>(RESUMABLE_STATUSES);
const DISMISS_KEY = 'r2r.dismissedJobs';
const pageKey = (j: Pick<JobSnapshot, 'bookId' | 'pageId'>) => `${j.bookId}/${j.pageId}`;

export function statusText(j: Pick<JobSnapshot, 'status' | 'phase' | 'interrupted'>): string {
  if (j.interrupted) return 'Stopped unexpectedly';
  switch (j.status) {
    case 'awaiting-approval': return 'Paused (ready to continue)';
    case 'planning': return 'Planning in progress';
    case 'generating': return 'Generating in progress';
    case 'packaging': return 'Packaging in progress';
    case 'cancelled': return j.phase === 'generate' ? 'Cancelled during generation' : 'Cancelled during planning';
    case 'failed': return j.phase === 'generate' ? "Generation didn't finish" : "Planning didn't finish";
    default: return j.status;
  }
}

/** What Resume does for this job, or undefined when there is nothing to resume. */
export function resumeAction(j: Pick<JobSnapshot, 'status' | 'phase'>): { kind: ResumeKind; label: string; confirm: boolean } | undefined {
  if (!RESUMABLE.has(j.status)) return undefined;
  if (j.status === 'cancelled') return j.phase === 'generate' ? { kind: 'retry', label: 'Resume', confirm: false } : undefined; // the API only retries a cancelled generation
  if (j.status === 'failed') {
    return j.phase === 'plan'
      ? { kind: 'retry-plan', label: 'Retry planning (uses Kiro credits)', confirm: true }
      : { kind: 'retry', label: 'Resume', confirm: false };
  }
  if (j.status === 'awaiting-approval') return { kind: 'retry', label: 'Resume', confirm: false }; // started by an older version: the server continues it
  return { kind: 'open', label: 'Resume', confirm: false };
}

export interface SelectOptions {
  /** Job ids the parent dismissed on this device. */
  dismissed?: ReadonlySet<string>;
  /** `bookId/pageId` of pages known not to exist any more. */
  missingPages?: ReadonlySet<string>;
}

/** Resumable jobs, most recently updated first. */
export function selectResumable(jobs: readonly JobSnapshot[], opts: SelectOptions = {}): ResumeItem[] {
  const out: ResumeItem[] = [];
  for (const job of jobs) {
    if (opts.dismissed?.has(job.id) || opts.missingPages?.has(pageKey(job))) continue;
    const a = resumeAction(job);
    if (!a) continue;
    out.push({ job, ...a, statusText: statusText(job), modeText: 'Kiro Crew' });
  }
  return out.sort((a, b) => b.job.updatedAt.localeCompare(a.job.updatedAt));
}

/** Finished stories, offered as a small "Open ready story" link. */
export function selectReady(jobs: readonly JobSnapshot[], opts: SelectOptions = {}): JobSnapshot[] {
  return jobs.filter((j) => j.status === 'ready' && !opts.missingPages?.has(pageKey(j))).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export const pageRef = pageKey;
export interface StoryListing { bookId: string; pageId: string; title?: string; coverUrl?: string }
export interface LatestStory { bookId: string; pageId: string; title: string; coverUrl?: string }
/** The most recently finished story that still has a generated experience. Title falls back to "My story". */
export function pickLatestStory(ready: readonly JobSnapshot[], listing: readonly StoryListing[]): LatestStory | undefined {
  for (const j of ready) {
    const e = listing.find((x) => x.bookId === j.bookId && x.pageId === j.pageId);
    if (e) return { bookId: e.bookId, pageId: e.pageId, title: e.title?.trim() || 'My story', ...(e.coverUrl ? { coverUrl: e.coverUrl } : {}) };
  }
  return undefined;
}

/** Runs the primary action: retry (re-prices and continues from the ledger) or just re-read the job. Returns the job to load. */
export async function performResume(item: ResumeItem, api: { retryJob(id: string): Promise<JobSnapshot>; getJob(id: string): Promise<JobSnapshot> }): Promise<JobSnapshot> {
  return item.kind === 'open' ? api.getJob(item.job.id) : api.retryJob(item.job.id);
}

// ---- Dismissals: local only, nothing is deleted on the server ---------------------------------------------
type Store = Pick<Storage, 'getItem' | 'setItem'>;
export function loadDismissed(store: Store): Set<string> {
  try {
    const v: unknown = JSON.parse(store.getItem(DISMISS_KEY) ?? '[]');
    return new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  } catch { return new Set(); }
}
export function dismissJob(store: Store, id: string): Set<string> {
  const s = loadDismissed(store);
  s.add(id);
  try { store.setItem(DISMISS_KEY, JSON.stringify([...s].slice(-200))); } catch { /* storage full or blocked */ }
  return s;
}
