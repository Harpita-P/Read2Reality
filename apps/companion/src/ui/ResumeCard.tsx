import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../api/client';
import type { JobSnapshot, StoredPage } from '../api/types';
import { useJob } from '../state/JobContext';
import { dismissJob, loadDismissed, pageRef, performResume, selectReady, selectResumable, type ResumeItem } from '../state/resumable';
import { Banner, Button, Card, Spinner } from './components';

const msg = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong.');
const MAX_CHECKED = 6;

export function timeAgo(iso: string, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (!Number.isFinite(s)) return '';
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ago`;
}

const exists = (p: StoredPage) => p.story !== null || p.sentences.length > 0 || p.hasImage || p.draft !== null;

/** "Resume your experience": jobs that can be picked up again, newest first. Dismissing only hides a job on this device. */
export function ResumeCard() {
  const { dispatch } = useJob();
  const nav = useNavigate();
  const [jobs, setJobs] = useState<JobSnapshot[]>();
  const [pages, setPages] = useState<Map<string, StoredPage>>(new Map());
  const [missing, setMissing] = useState<Set<string>>(new Set());
  const [dismissed, setDismissed] = useState(() => loadDismissed(localStorage));
  const [loadError, setLoadError] = useState<string>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState<string>();
  const [confirming, setConfirming] = useState<string>();

  const load = useCallback(async () => {
    setLoadError(undefined);
    try {
      const all = await api.listJobs();
      setJobs(all);
      // Check which pages still exist (only for the few jobs we might show) and fetch the first sentence.
      const candidates = [...selectResumable(all, { dismissed: loadDismissed(localStorage) }).map((i) => i.job), ...selectReady(all)].slice(0, MAX_CHECKED + 3);
      const seen = new Map<string, StoredPage>();
      const gone = new Set<string>();
      await Promise.all(candidates.map(async (j) => {
        const k = pageRef(j);
        if (seen.has(k) || gone.has(k)) return;
        try {
          const p = await api.getPage(j.bookId, j.pageId);
          if (exists(p)) seen.set(k, p); else gone.add(k);
        } catch { /* cannot tell: keep the job visible */ }
      }));
      setPages(seen); setMissing(gone);
    } catch (e) { setLoadError(msg(e)); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  if (loadError) {
    return <Banner tone="warn" title="We couldn't look for earlier experiences" action={<Button small variant="secondary" onClick={() => void load()}>Try again</Button>}>{loadError}</Banner>;
  }
  if (!jobs) return <Card tone="soft" className="row"><Spinner label="Looking for earlier experiences" /> <span className="muted">Looking for earlier experiences…</span></Card>;

  const items = selectResumable(jobs, { dismissed, missingPages: missing }).slice(0, MAX_CHECKED);
  const ready = selectReady(jobs, { missingPages: missing })[0];
  const [main, ...others] = items;

  async function resume(item: ResumeItem) {
    if (item.confirm && confirming !== item.job.id) { setConfirming(item.job.id); return; }
    setBusy(item.job.id); setError(undefined);
    try {
      const snap = await performResume(item, api);
      dispatch({ type: 'restore', snapshot: snap });
      nav('/generate');
    } catch (e) { setError(msg(e)); setBusy(undefined); }
  }
  const dismiss = (id: string) => { setDismissed(dismissJob(localStorage, id)); setConfirming(undefined); };
  const summary = (j: JobSnapshot) => pages.get(pageRef(j))?.sentences[0];

  return (
    <div className="stack">
      {main && (
        <Card tone="gold" className="resume-card stack fade-in" aria-label="Resume your experience">
          <div>
            <h2 style={{ margin: 0 }}>Resume your experience</h2>
            <p className="muted" style={{ margin: '4px 0 0' }}>{main.job.bookId} · {main.job.pageId}</p>
          </div>
          {summary(main.job) && <p className="resume-quote">“{summary(main.job)}”</p>}
          <p className="hint" style={{ margin: 0 }}><strong>{main.statusText}</strong> · {main.modeText} mode · updated {timeAgo(main.job.updatedAt)}</p>
          {main.job.error?.message && main.job.status === 'failed' && <p className="hint" style={{ margin: 0 }}>{main.job.error.message}</p>}
          {main.confirm && confirming === main.job.id && <Banner tone="warn">Planning runs the Kiro agents again and uses credits. Press the button once more to continue.</Banner>}
          {error && <Banner tone="error">{error}</Banner>}
          <div className="gen-actions">
            <Button disabled={busy !== undefined} onClick={() => void resume(main)}>{busy === main.job.id ? 'Opening…' : confirming === main.job.id ? 'Yes, ' + main.label.charAt(0).toLowerCase() + main.label.slice(1) : main.label}</Button>
            <Button variant="ghost" disabled={busy !== undefined} onClick={() => dismiss(main.job.id)}>Start something new</Button>
          </div>
          <p className="hint" style={{ margin: 0 }}>Hiding this only affects this device. Nothing is deleted.</p>
        </Card>
      )}
      {others.length > 0 && (
        <Card tone="soft" className="stack">
          <strong>Other experiences</strong>
          <ul className="resume-list">
            {others.map((i) => (
              <li key={i.job.id} className="row" style={{ justifyContent: 'space-between' }}>
                <span><strong>{i.job.bookId} · {i.job.pageId}</strong><br /><span className="hint">{i.statusText} · {i.modeText} · {timeAgo(i.job.updatedAt)}</span></span>
                <span className="row">
                  <Button small variant="secondary" disabled={busy !== undefined} onClick={() => void resume(i)}>{confirming === i.job.id ? 'Confirm' : i.confirm ? 'Retry planning' : 'Resume'}</Button>
                  <Button small variant="ghost" disabled={busy !== undefined} onClick={() => dismiss(i.job.id)}>Dismiss</Button>
                </span>
              </li>
            ))}
          </ul>
          {confirming && others.some((i) => i.job.id === confirming) && <p className="hint">Retrying planning uses Kiro credits. Press Confirm to continue.</p>}
        </Card>
      )}
      {ready && <p className="hint" style={{ margin: 0 }}>A story is ready: <Link to={`/ready?book=${encodeURIComponent(ready.bookId)}&page=${encodeURIComponent(ready.pageId)}`}>Open ready story ({ready.bookId} · {ready.pageId})</Link></p>}
    </div>
  );
}
