// Job routes. All are Bearer-protected by the central rule in server/security.ts (`/api/jobs/**`).
import { ApiError, sendJson, type Router } from '../server/router';
import type { JobEventHub } from '../events/hub';
import type { JobManager } from './manager';
import type { JobState } from './types';

const asObject = (v: unknown): Record<string, unknown> => {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) throw new ApiError(400, 'INVALID_REQUEST', 'A JSON object is required.');
  return v as Record<string, unknown>;
};

/**
 * POST /api/jobs                 body CreateJobRequest -> 201 JobSnapshot (starts the Plan_Phase when the story is stored)
 * GET  /api/jobs[/:id]           JobSnapshot with `activity` (stage, active agents, item and requirement counts)
 * POST /api/jobs/:id/{cancel,retry,fallback-direct,reconcile,approve}  (approve: ApprovalRequest, see packages/shared/src/jobs.ts)
 */
export function registerJobRoutes(router: Router, jobs: JobManager, hub?: JobEventHub): void {
  const view = (j: JobState) => {
    if (!hub) return jobs.snapshot(j);
    try {
      hub.sync(j.id);
      return { ...jobs.snapshot(j), activity: hub.activity(j.id) };
    } catch {
      return jobs.snapshot(j); // event sources are best effort; the snapshot never fails because of them
    }
  };
  router.post('/api/jobs', async (c) => {
    const job = jobs.create(asObject(await c.json()) as never);
    sendJson(c.res, 201, jobs.snapshot(job));
  });
  router.get('/api/jobs', (c) => sendJson(c.res, 200, jobs.list().map((j) => jobs.snapshot(j))));
  router.get('/api/jobs/:id', (c) => sendJson(c.res, 200, view(jobs.load(c.params.id!))));
  router.post('/api/jobs/:id/cancel', (c) => sendJson(c.res, 200, jobs.snapshot(jobs.cancel(c.params.id!))));
  router.post('/api/jobs/:id/retry', (c) => sendJson(c.res, 200, jobs.snapshot(jobs.retry(c.params.id!))));
  const fallback = (c: Parameters<Parameters<Router['post']>[1]>[0]) => sendJson(c.res, 200, jobs.snapshot(jobs.fallbackDirect(c.params.id!)));
  router.post('/api/jobs/:id/fallback-direct', fallback);
  router.post('/api/jobs/:id/direct-fallback', fallback); // alias used in design.md
  router.post('/api/jobs/:id/reconcile', async (c) => {
    sendJson(c.res, 200, await jobs.reconcile(c.params.id!, asObject(await c.json())));
  });
  router.post('/api/jobs/:id/approve', async (c) => {
    // Validates and consumes the Approval_Nonce, then the pipeline's `onApprove` hook clamps the caps, writes
    // run.json and starts the generate phase.
    const job = await jobs.approve(c.params.id!, asObject(await c.json()));
    sendJson(c.res, 200, jobs.snapshot(job));
  });
}
