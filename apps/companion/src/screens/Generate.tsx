import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { ApiError, api } from '../api/client';
import { isMockActive } from '../api/devMode';
import type { JobSnapshot } from '../api/types';
import { CrewVisualization } from '../generate/CrewConstellation';
import { useJobEvents } from '../generate/useJobEvents';
import type { RequirementView } from '../generate/viewModel';
import { useJob } from '../state/JobContext';
import { Banner, Button, Card, Spinner } from '../ui/components';

const POLL_MS = 2000;
const STOP_POLLING = new Set(['ready', 'cancelled']);
const BEFORE_PLAN = new Set(['created', 'reading', 'review']);
const msg = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong.');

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
    if (restoreError) return <Card className="stack"><Banner tone="error" title="We couldn't open that job">{restoreError}</Banner><Link to="/">Back to start</Link></Card>;
    if (wantJob) return <Card className="row"><Spinner label="Loading" /> <span>Loading your job…</span></Card>;
    return <Navigate to="/" replace />;
  }
  if (!job) return <Card className="row"><Spinner label="Loading" /> <span>Loading your job…</span>{error && <Banner tone="error">{error}</Banner>}</Card>;
  if (BEFORE_PLAN.has(job.status)) {
    return <Card className="stack"><h1>Not started yet</h1><p>Review your page, then start planning.</p><Link to="/review">Go to review</Link></Card>;
  }
  if (job.status === 'cancelled') {
    // A cancelled generation keeps its finished work: Resume re-prices what is left and asks for approval again.
    const resumable = job.phase === 'generate';
    return (
      <Card className="stack">
        <h1>Cancelled</h1>
        <p>This job was cancelled. Nothing more will be spent.{resumable && ' Finished work is kept, and you can resume the rest.'}</p>
        {error && <Banner tone="error">{error}</Banner>}
        <div className="gen-actions">
          {resumable && <Button disabled={busy} onClick={() => void act(() => api.retryJob(job.id))}>Resume</Button>}
          <Link to="/">Start again</Link>
        </div>
      </Card>
    );
  }

  const problem = new Map<string, { label: string; status: string }>();
  for (const k of vm.requirementOrder) { const r = vm.requirements[k]!; if (r.status === 'failed' || r.status === 'ambiguous') problem.set(k, { label: r.label, status: r.status }); }
  for (const r of job.error?.requirements ?? []) problem.set(r.key, { label: r.id, status: r.status });
  const ambiguous = [...problem.values()].some((p) => p.status === 'ambiguous');
  const working = job.status === 'planning' || job.status === 'generating' || job.status === 'packaging';
  const failed = job.status === 'failed';

  const reqActions = (r: RequirementView) => r.status === 'ambiguous'
    ? <Button small variant="ghost" disabled={busy} onClick={() => void act(() => api.reconcile(job.id, r.key))}>Mark as not made</Button>
    : null;

  return (
    <div className="stack fade-in">
      <h1 style={{ marginBottom: 0 }}>{failed ? 'Something stopped' : 'Making your experience'}</h1>
      {job.status === 'planning' && <p className="muted" style={{ margin: 0 }}>Reading your page and planning the scenes. Planning itself is free.</p>}
      {job.costReport && <EstimatedCost report={job.costReport} />}

      {error && <Banner tone="error">{error}</Banner>}
      {failed && (
        <Card className="stack">
          <Banner tone="error" title="This run didn't finish">{job.error?.message ?? 'The run stopped before it finished.'}</Banner>
          <div className="gen-actions">
            <Button disabled={busy} onClick={() => void act(() => api.retryJob(job.id))}>Retry (continues where it stopped)</Button>
          </div>
        </Card>
      )}

      {!failed && problem.size > 0 && (
        <Banner tone="warn" title="Some pieces didn't finish">
          <ul>{[...problem.values()].map((p) => <li key={p.label}>{p.label}: {p.status === 'ambiguous' ? 'unsure' : 'failed'}</li>)}</ul>
          {ambiguous && <p>This one may have been charged. Decide whether to retry.</p>}
          <div className="gen-actions">
            <Button small disabled={busy} onClick={() => void act(() => api.retryJob(job.id))}>Retry</Button>
          </div>
        </Banner>
      )}

      <CrewVisualization
        vm={vm} connection={connection} status={job.status} snapshotStage={job.activity?.stage ?? null}
        {...(job.costReport ? { report: job.costReport } : {})} mocked={mocked} requirementActions={reqActions} personasOn={!!job.features.conversations}
      />

      <CoverItem job={job} />
      {(working || failed) && (
        <div className="gen-actions">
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
  const text = job.cover?.status === 'ok' ? 'Ready.'
    : job.cover?.status === 'failed' ? "Couldn't be made, so a placeholder is used. Your story is not affected."
    : !approved ? 'Not approved, so a placeholder is used.'
    : job.status === 'ready' || job.status === 'failed' ? 'Not made, so a placeholder is used.'
    : 'Waiting. It is made after the 3D models and never blocks your story.';
  return <p className="muted small" style={{ margin: 0 }}><strong>Cover image:</strong> {text}</p>;
}

/** Informational only: what planning estimated. The server grants the spend itself, within its safety limits. */
function EstimatedCost({ report }: { report: NonNullable<JobSnapshot['costReport']> }) {
  const t = report.totals;
  const parts = [`${t.newMeshyAssets} new 3D model${t.newMeshyAssets === 1 ? '' : 's'}`, `${t.newSounds} sound${t.newSounds === 1 ? '' : 's'}`, `${(t.narrationCharacters + t.greetingCharacters).toLocaleString()} narration characters`];
  return <p className="muted small" style={{ margin: 0 }}><strong>Estimated:</strong> {parts.join(', ')} (about {report.estimatedMinutes} min). Reused items cost nothing.</p>;
}
