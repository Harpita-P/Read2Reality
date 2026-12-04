import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../api/client';
import type { JobSnapshot, StoredPage } from '../api/types';
import { useJob } from '../state/JobContext';
import { dismissJob, loadDismissed, pageRef, performResume, pickLatestStory, selectReady, selectResumable, type LatestStory, type ResumeItem } from '../state/resumable';
import { fetchExperiences } from '../ready/readyApi';
import { CoverArt } from '../ready/CoverArt';
import { Button } from './components';
import { CloseIcon } from './icons';
const MAX_CHECKED = 6;
const exists = (p: StoredPage) => p.story !== null || p.sentences.length > 0 || p.hasImage || p.draft !== null;
/** Compact home-screen rows: unfinished stories to continue, and the latest finished story. Dismissing only hides a job on this device. */
export function ResumeCard() {
  const { dispatch } = useJob();
  const nav = useNavigate();
  const [jobs, setJobs] = useState<JobSnapshot[]>();
  const [missing, setMissing] = useState<Set<string>>(new Set());
  const [latest, setLatest] = useState<LatestStory>();
  const [dismissed, setDismissed] = useState(() => loadDismissed(localStorage));
  const [loadFailed, setLoadFailed] = useState(false);
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState<string>();
  const [confirming, setConfirming] = useState<string>();
  const load = useCallback(async () => {
    setLoadFailed(false);
    try {
      const all = await api.listJobs();
      setJobs(all);
      // Check which pages still exist (only for the few jobs we might show).
      const candidates = [...selectResumable(all, { dismissed: loadDismissed(localStorage) }).map((i) => i.job), ...selectReady(all)].slice(0, MAX_CHECKED + 3);
      const seen = new Set<string>();
      const gone = new Set<string>();
      await Promise.all(candidates.map(async (j) => {
        const k = pageRef(j);
        if (seen.has(k) || gone.has(k)) return;
        try {
          const p = await api.getPage(j.bookId, j.pageId);
          if (exists(p)) seen.add(k); else gone.add(k);
        } catch { /* cannot tell: keep the job visible */ }
      }));
      setMissing(gone);
      setLatest(pickLatestStory(selectReady(all, { missingPages: gone }), await fetchExperiences()));
    } catch (e) { console.error('Could not list earlier stories', e); setLoadFailed(true); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  if (loadFailed) {
    return (
      <div className="home-row home-row--quiet" role="status">
        <span className="grow">We couldn't check for saved stories.</span>
        <Button small variant="ghost" onClick={() => void load()}>Try again</Button>
      </div>
    );
  }
  if (!jobs) return null;
  const items = selectResumable(jobs, { dismissed, missingPages: missing }).slice(0, MAX_CHECKED);
  const [main, ...others] = items;
  async function resume(item: ResumeItem) {
    if (item.confirm && confirming !== item.job.id) { setConfirming(item.job.id); return; }
    setBusy(item.job.id); setError(false);
    try {
      const snap = await performResume(item, api);
      dispatch({ type: 'restore', snapshot: snap });
      nav('/generate');
    } catch (e) { console.error('Could not continue story', e); setError(true); setBusy(undefined); }
  }
  const dismiss = (id: string) => { setDismissed(dismissJob(localStorage, id)); setConfirming(undefined); };
  const label = (i: ResumeItem) => (busy === i.job.id ? 'Opening…' : confirming === i.job.id ? 'Tap again to confirm' : i.kind === 'retry-plan' ? 'Try again' : 'Continue');
  const row = (i: ResumeItem, text: string) => (
    <div className="home-row" key={i.job.id}>
      <span className="grow">{text}</span>
      <Button small disabled={busy !== undefined} onClick={() => void resume(i)}>{label(i)}</Button>
      <Button small icon variant="ghost" aria-label="Hide this unfinished story" disabled={busy !== undefined} onClick={() => dismiss(i.job.id)}><CloseIcon /></Button>
    </div>
  );
  return (
    <>
      {(main || error) && (
        <div className="stack" style={{ gap: 8 }}>
          {main && row(main, 'Continue your unfinished story')}
          {others.length > 0 && (
            <details className="home-more">
              <summary>{others.length} more unfinished {others.length === 1 ? 'story' : 'stories'}</summary>
              <div className="stack" style={{ gap: 8, marginTop: 8 }}>{others.map((i, n) => row(i, `Unfinished story ${n + 2}`))}</div>
            </details>
          )}
          {error && <p className="home-note" role="alert">We couldn't continue that story. Please try again.</p>}
        </div>
      )}
      {latest && (
        <section className="latest" aria-label="Your latest story">
          <CoverArt url={latest.coverUrl} label={latest.title} size={72} />
          <div className="grow">
            <span className="latest-kicker">Latest story</span>
            <strong className="latest-title">{latest.title}</strong>
          </div>
          <Link className="btn btn-secondary btn-small" to={`/ready?book=${encodeURIComponent(latest.bookId)}&page=${encodeURIComponent(latest.pageId)}`} aria-label={`Step inside ${latest.title}`}>Step inside</Link>
        </section>
      )}
    </>
  );
}
