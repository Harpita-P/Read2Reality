import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { ApiError, api } from '../api/client';
import { isMockActive } from '../api/devMode';
import type { JobSnapshot } from '../api/types';
import { CrewVisualization } from '../generate/CrewConstellation';
import { useJobEvents } from '../generate/useJobEvents';
import type { RequirementView } from '../generate/viewModel';
import { useJob } from '../state/JobContext';
import { Banner, Button, Spinner } from '../ui/components';

const POLL_MS = 2000;
const STOP_POLLING = new Set(['ready', 'cancelled']);
const BEFORE_PLAN = new Set(['created', 'reading', 'review']);
const msg = (e: unknown) => { console.error('Generation request failed', e); return 'Something went wrong. Please try again.'; };

export function Generate() {
  const { state, dispatch } = useJob();
  const nav = useNavigate();
  const [params] = useSearchParams();
  const wantJob = params.get('job');
  const jobId = state.jobId;
  const job: JobSnapshot | undefined = state.snapshot;
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const mocked = isMockActive();
  const status = job?.status;

  const refresh = useCallback(async () => {
    if (!jobId) return;
    try { dispatch({ type: 'patch', patch: { snapshot: await api.getJob(jobId) } }); } catch (e) {
      // The stored job is gone from the server (for example the jobs folder was cleaned): drop it and go home.
      if (e instanceof ApiError && e.status === 404) { dispatch({ type: 'reset' }); nav('/', { replace: true }); return; }
      setError(msg(e));
    }
  }, [jobId, dispatch, nav]);

  // /generate?job=<id>: restore that job from the server (a link or a fresh tab has no stored job).
  const [restoreError, setRestoreError] = useState<string>();
  useEffect(() => {
    if (!wantJob || wantJob === jobId) return;
    let live = true;
    api.getJob(wantJob).then((snap) => { if (live) dispatch({ type: 'restore', snapshot: snap }); }).catch((e) => { if (live) setRestoreError(msg(e)); });
    return () => { live = false; };
  }, [wantJob, jobId, dispatch]);

  // Polling fallback: the snapshot is the source of truth for status, the nonce and errors.
  useEffect(() => {
    if (!jobId) return;
    void refresh();
    const t = setInterval(() => { if (!STOP_POLLING.has(status ?? '')) void refresh(); }, POLL_MS);
    return () => clearInterval(t);
  }, [jobId, status, refresh]);

  const streaming = !!jobId && !!status && !BEFORE_PLAN.has(status);
  const { vm, connection } = useJobEvents(jobId, streaming && !mocked);
  // A job-state event is a hint to re-read the snapshot right away instead of waiting for the next poll.
  useEffect(() => { if (vm.status && vm.status !== status) void refresh(); }, [vm.status]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (status === 'ready') nav('/ready', { replace: true }); }, [status, nav]);
  // A job an older version left waiting for approval is continued by the server (there is no approval step any more).
  const legacyResumed = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (status !== 'awaiting-approval' || !jobId || legacyResumed.current === jobId) return;
    legacyResumed.current = jobId;
    api.retryJob(jobId).then((snap) => dispatch({ type: 'patch', patch: { snapshot: snap } })).catch((e) => setError(msg(e)));
  }, [status, jobId, dispatch]);

  /** One action at a time; the ref blocks double submits even before React re-renders the disabled button. */
  const act = async (f: () => Promise<JobSnapshot | unknown>) => {
    if (lock.current) return;
    lock.current = true; setBusy(true); setError(undefined);
    try {
      const r = await f();
      if (r && typeof r === 'object' && 'status' in r && 'id' in r) dispatch({ type: 'patch', patch: { snapshot: r as JobSnapshot } });
      else await refresh();
    } catch (e) {
      setError(msg(e));
      await refresh();
    } finally { lock.current = false; setBusy(false); }
  };

  if (!jobId || (wantJob && wantJob !== jobId)) {
    if (restoreError) return <div className="wp-panel gen-card stack"><Banner tone="error" title="We couldn't open this story" /><div className="gen-actions"><Link to="/" className="btn btn-ghost">Home</Link></div></div>;
    if (wantJob) return <div className="wp-panel gen-card row"><Spinner label="Loading" /> <span>Loading…</span></div>;
    return <Navigate to="/" replace />;
  }
  if (!job) return <div className="wp-panel gen-card row"><Spinner label="Loading" /> <span>Loading…</span>{error && <Banner tone="error">{error}</Banner>}</div>;
  if (BEFORE_PLAN.has(job.status)) {
    return <div className="wp-panel gen-card stack"><h2>Not started yet</h2><div className="gen-actions"><Link to="/review" className="btn btn-primary">Go to review</Link></div></div>;
  }
  if (job.status === 'cancelled') {
    // A cancelled generation keeps its finished work; Resume continues the rest.
    const resumable = job.phase === 'generate';
    return (
      <div className="wp-panel gen-card stack fade-in">
        <h2>Cancelled</h2>
        <p className="muted" style={{ margin: 0 }}>Your finished work is kept{resumable ? '. Resume to continue the rest.' : '.'}</p>
        {error && <Banner tone="error">{error}</Banner>}
        <div className="gen-actions">
          {resumable && <Button disabled={busy} onClick={() => void act(() => api.retryJob(job.id))}>Resume</Button>}
          <Link to="/" className="btn btn-ghost">Home</Link>
        </div>
      </div>
    );
  }

  const problem = new Map<string, { label: string; status: string }>();
  for (const k of vm.requirementOrder) { const r = vm.requirements[k]!; if (r.status === 'failed' || r.status === 'ambiguous') problem.set(k, { label: r.label, status: r.status }); }
  for (const r of job.error?.requirements ?? []) problem.set(r.key, { label: r.id, status: r.status });
  const working = job.status === 'planning' || job.status === 'generating' || job.status === 'packaging';
  const failed = job.status === 'failed';

  const reqActions = (r: RequirementView) => r.status === 'ambiguous'
    ? <Button small variant="ghost" disabled={busy} onClick={() => void act(() => api.reconcile(job.id, r.key))}>Mark as not made</Button>
    : null;

  return (
    <div className="stack fade-in">
      <CrewVisualization
        vm={vm} connection={connection} status={job.status} snapshotStage={job.activity?.stage ?? null}
        {...(job.costReport ? { report: job.costReport } : {})} mocked={mocked} requirementActions={reqActions} personasOn={!!job.features.conversations}
        extra={<CoverItem job={job} />}
      />
      {error && <Banner tone="error">{error}</Banner>}
      {failed && (
        <div className="wp-panel gen-card stack">
          <h2>Something stopped</h2>
          <Banner tone="error" title="This didn't finish" />
          <div className="gen-actions">
            <Button disabled={busy} onClick={() => void act(() => api.retryJob(job.id))}>Retry</Button>
          </div>
        </div>
      )}
      {!failed && problem.size > 0 && (
        <div className="wp-panel gen-card stack">
          <Banner tone="warn" title="Some pieces didn't finish">
            <ul>{[...problem.values()].map((p) => <li key={p.label}>{p.label}: {p.status === 'ambiguous' ? 'unsure' : 'failed'}</li>)}</ul>
          </Banner>
          <div className="gen-actions">
            <Button small disabled={busy} onClick={() => void act(() => api.retryJob(job.id))}>Retry</Button>
          </div>
        </div>
      )}
      {(working || failed) && (
        <div className="gen-actions gen-actions-end">
          <Button variant="ghost" disabled={busy} onClick={() => void act(() => api.cancelJob(job.id))}>Cancel</Button>
        </div>
      )}
    </div>
  );
}
/** The cover is a small, optional item. Its state is the one recorded on disk by the cover step, never a guess. */
function CoverItem({ job }: { job: JobSnapshot }) {
  const asked = !!job.costReport?.cover && job.costReport.cover.status === 'new';
  const approved = job.approval?.request.cover === true || job.cover?.status === 'ok';
  if (!asked && !job.cover) return null;
  if (job.status === 'planning') return null;
  const text = job.cover?.status === 'ok' ? 'Ready'
    : !approved || job.cover?.status === 'failed' || job.status === 'ready' || job.status === 'failed' ? 'Placeholder'
    : 'Waiting';
  return <p className="cn-pill gen-cover">Cover image: {text}</p>;
}
