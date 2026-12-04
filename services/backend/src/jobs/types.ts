// Job model. The wire types live in packages/shared/src/jobs.ts; JobState adds the server-only fields.
import type { CostReport, JobError, JobInputKind, JobMode, JobPhase, JobSnapshot as WireSnapshot, JobStatus } from '@wonderpages/shared';

export type { JobError, JobInputKind, JobMode, JobPhase, JobStatus };

/** Statuses during which a detached child should be running. */
export const RUNNING: readonly JobStatus[] = ['planning', 'generating', 'packaging'];
export const TERMINAL: readonly JobStatus[] = ['ready', 'failed', 'cancelled'];

export interface JobState {
  id: string;
  bookId: string;
  pageId: string;
  mode: JobMode;
  status: JobStatus;
  phase: JobPhase;
  input: { kind: JobInputKind };
  /** Parent-given book title (also stored in .generation/<book>/meta.json). */
  title?: string;
  /** Parent feature toggles (narration, discoveries, activities, conversations); persisted to features.json before a run. */
  features: Record<string, boolean>;
  /** Kiro credit budget for Crew runs (optional; falls back to run.json, then the pipeline default). */
  kiroBudget?: number;
  /** Sanitized creative direction (<= 4000 chars); written to features.json before planning. */
  creativeDirection?: string;
  createdAt: string;
  updatedAt: string;
  /** Start of the current child run. */
  startedAt?: string;
  pid?: number;
  /** Filled after the Plan_Phase (also saved to `.generation/<book>/cost-report-<page>.json`). */
  costReport?: CostReport;
  /** Minted on entering awaiting-approval; single use. */
  approvalNonce?: string;
  /** Set by /approve once the nonce is consumed. */
  approval?: { stagedAt: string; request: Record<string, unknown> };
  /** True when a run was lost to an API restart or crash; the parent can retry. */
  interrupted?: boolean;
  /** Set when retry sent a generate-phase job back to approval; cleared by the next transition. */
  retryReason?: 'approvals-revoked';
  retryNote?: string;
  error?: JobError;
}

/** What the API returns: no pid, and the nonce only while approval is pending. */
export type JobSnapshot = Omit<JobState, 'pid' | 'approvalNonce'> & Pick<WireSnapshot, 'activity' | 'cover'> & { approvalNonce?: string };
