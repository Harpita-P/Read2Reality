import { useEffect, useState, type ReactNode } from 'react';
import { BOOK_TITLE_FALLBACK, BOOK_TITLE_MAX } from '@wonderpages/shared';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ApiError, api } from '../api/client';
import { LaunchCard } from '../ready/LaunchCard';
import { AudioPreview, ModelPreview } from '../ready/Previews';
import { fetchCoverUrl, fetchPackage } from '../ready/readyApi';
import { CoverArt } from '../ready/CoverArt';
import { summarize, type EntityCard, type ReadySummary } from '../ready/summary';
import { useJob } from '../state/JobContext';
import { Banner, Button, Card, Chip, Spinner } from '../ui/components';
import { CheckIcon, TrashIcon } from '../ui/icons';
import '../ready/ready.css';

const SPARKS = Array.from({ length: 16 }, (_, i) => ({
  left: `${(i * 37 + 8) % 96}%`,
  delay: `${((i * 0.37) % 3).toFixed(2)}s`,
  color: ['#eab510', '#2f8f6b', '#d4381c', '#3b6fd4'][i % 4],
  y: `${(i * 23) % 140}px`,
}));

function EntityCardView({ e }: { e: EntityCard }) {
  return (
    <div className="rd-card">
      <ModelPreview model={e.model} label={e.label} />
      <div>
        <h3>{e.persona?.name ?? e.label}{e.count > 1 ? ` ×${e.count}` : ''}</h3>
        {e.persona && <p className="small muted">Voice: {e.persona.voice}{e.persona.enabled ? '' : ' (off for this page)'}</p>}
        {e.persona && <p className="rd-greeting">“{e.persona.greeting}”</p>}
      </div>
      <div className="row">
        {e.persona?.greetingAudio && <AudioPreview audio={e.persona.greetingAudio} label="Hear greeting" />}
        {e.sound && <AudioPreview audio={e.sound} label="Hear sound" />}
      </div>
    </div>
  );
}

type Feature = keyof ReadySummary['features'];
const ICON = {
  narration: 'M4 9v6h4l5 4V5L8 9zM16.5 8.5a5 5 0 0 1 0 7M19 6a8.5 8.5 0 0 1 0 12',
  activities: 'M12 3l2.6 5.6 6.1.7-4.5 4.2 1.2 6L12 16.5 6.6 19.5l1.2-6L3.3 9.3l6.1-.7z',
  discoveries: 'M10 4a6 6 0 1 0 0 12 6 6 0 0 0 0-12zM15 15l5 5',
  conversations: 'M4 5h16v11H9l-5 4z',
} as const;
function FeatureTile({ icon, tone, title, on, wanted, children }: { icon: string; tone: string; title: string; on: boolean; wanted: boolean; children: ReactNode }) {
  return (
    <div className={`rd-feature${on ? '' : ' off'}`}>
      <div className="row between">
        <span className={`icon ${tone}`}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={icon} /></svg></span>
        {on ? <Chip tone="teal"><CheckIcon />Included</Chip> : <Chip tone={wanted ? 'danger' : undefined}>{wanted ? 'Not generated' : 'Off'}</Chip>}
      </div>
      <h3>{title}</h3>
      {children}
    </div>
  );
}
export function Ready() {
  const { state, dispatch } = useJob();
  const nav = useNavigate();
  const [params] = useSearchParams();
  const bookId = params.get('book') ?? state.bookId;
  const pageId = params.get('page') ?? state.pageId;
  // Parent choices only apply to the job that was just generated, not to an experience opened by URL.
  const chosen = bookId === state.bookId && pageId === state.pageId && state.jobId ? state.features : undefined;
  const [summary, setSummary] = useState<ReadySummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [hasImage, setHasImage] = useState(false);
  const [imageGone, setImageGone] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [title, setTitle] = useState<string | undefined>();
  const [coverUrl, setCoverUrl] = useState<string | undefined>();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [titleError, setTitleError] = useState<string | null>(null);
  const [savingTitle, setSavingTitle] = useState(false);
  useEffect(() => {
    if (!bookId || !pageId) return;
    let alive = true;
    setSummary(null);
    setError(null);
    fetchPackage(bookId, pageId)
      .then((pkg) => { if (alive) { setSummary(summarize(pkg)); setTitle(pkg.title); } })
      .catch((e: unknown) => alive && setError(e instanceof ApiError ? e.message : 'Could not load this story.'));
    api.getPage(bookId, pageId).then((p) => alive && setHasImage(p.hasImage)).catch(() => undefined);
    void fetchCoverUrl(bookId, pageId).then((u) => { if (alive) setCoverUrl(u); });
    return () => { alive = false; };
  }, [bookId, pageId]);
  if (!bookId || !pageId) {
    return (
      <Card className="stack fade-in">
        <h1>No story selected</h1>
        <p className="muted">Open a finished story from the list, or make a new one.</p>
        <Link to="/">Make a story</Link>
      </Card>
    );
  }
  const makeAnother = () => { dispatch({ type: 'reset' }); nav('/'); };
  const deletePhoto = async () => {
    setDeleting(true);
    try { await api.deleteImage(bookId, pageId); setImageGone(true); setHasImage(false); } finally { setDeleting(false); }
  };
  const saveTitle = async () => {
    setSavingTitle(true);
    setTitleError(null);
    try {
      const r = await api.setExperienceTitle(bookId, pageId, draft);
      setTitle(r.hasTitle ? r.title : undefined);
      setEditing(false);
    } catch (e) {
      setTitleError(e instanceof Error ? e.message : 'We could not save the title.');
    } finally { setSavingTitle(false); }
  };
  const want = (k: Feature): boolean => (chosen ? chosen[k] : !!summary?.features[k]);
  return (
    <div className="stack fade-in">
      <section className="rd-hero">
        {SPARKS.map((s, i) => (
          <span key={i} className="rd-spark" aria-hidden="true" style={{ left: s.left, top: 0, animationDelay: s.delay, background: s.color, ['--y' as string]: s.y }} />
        ))}
        <h1>Your story is ready!</h1>
        <div className="rd-title-row">
          <CoverArt url={coverUrl} label={title ?? BOOK_TITLE_FALLBACK} size={120} />
          <div className="rd-title-box">
            {editing ? (
              <form className="row" onSubmit={(e) => { e.preventDefault(); void saveTitle(); }}>
                <input className="input" aria-label="Book title" value={draft} maxLength={BOOK_TITLE_MAX} autoFocus onChange={(e) => setDraft(e.target.value)} />
                <Button small disabled={savingTitle}>{savingTitle ? 'Saving…' : 'Save'}</Button>
                <Button small variant="ghost" type="button" disabled={savingTitle} onClick={() => setEditing(false)}>Cancel</Button>
              </form>
            ) : (
              <>
                <h2 className="rd-book-title">{title ?? BOOK_TITLE_FALLBACK}</h2>
                <Button small variant="secondary" onClick={() => { setDraft(title ?? ''); setTitleError(null); setEditing(true); }}>{title ? 'Edit title' : 'Add a title'}</Button>
              </>
            )}
            {titleError && <p className="hint warn" role="alert">{titleError}</p>}
          </div>
        </div>
        <p className="rd-sub">Review it, then open it on your Meta Quest 3S.</p>
      </section>
      {error && <Banner tone="error" title="We couldn't open this story">{error}</Banner>}
      {!summary && !error && <div className="row"><Spinner label="Loading your story" /><span className="muted">Loading your story…</span></div>}
      {summary && (
        <>
          <div className="rd-top">
            <Card className="stack">
              <h2>The story</h2>
              <ol className="rd-story">{summary.sentences.map((s, i) => <li key={i}>{s}</li>)}</ol>
              <div className="rd-stats">
                <div className="rd-stat"><b>{summary.sentences.length}</b>sentences</div>
                <div className="rd-stat"><b>{summary.characters.length}</b>characters</div>
                <div className="rd-stat"><b>{summary.objects.length}</b>objects</div>
                <div className="rd-stat"><b>{summary.vocabulary.length}</b>vocabulary words</div>
              </div>
              {summary.vocabulary.length > 0 && <div className="chip-group">{summary.vocabulary.map((w) => <Chip key={w}>{w}</Chip>)}</div>}
            </Card>
            <LaunchCard bookId={bookId} pageId={pageId} />
          </div>
          <section className="stack">
            <h2>What your child can do</h2>
            <div className="rd-features">
              <FeatureTile icon={ICON.narration} tone="c-red" title="Read Aloud" on={summary.features.narration} wanted={want('narration')}>
                {summary.narration.available ? (
                  <>
                    <p className="small muted">{summary.narration.sentences} sentences, about {summary.narration.seconds} seconds.</p>
                    {summary.narration.sample && <AudioPreview audio={summary.narration.sample} label="Hear first sentence" />}
                  </>
                ) : <p className="small muted">Not included.</p>}
              </FeatureTile>
              <FeatureTile icon={ICON.activities} tone="c-gold" title="Vocabulary activities" on={summary.features.activities} wanted={want('activities')}>
                {summary.activities.length === 0 ? <p className="small muted">No activities in this story.</p> : (
                  <div className="chip-group">{summary.activities.map((a) => <Chip key={a.category} tone="teal">{a.label} · {a.count}</Chip>)}</div>
                )}
              </FeatureTile>
              <FeatureTile icon={ICON.discoveries} tone="c-blue" title="Word Discovery" on={summary.features.discoveries} wanted={want('discoveries')}>
                {summary.discoveries.count === 0 ? <p className="small muted">None in this story.</p> : (
                  <p className="small muted">{summary.discoveries.count} words with {summary.discoveries.facts} facts: {summary.discoveries.words.join(', ')}.</p>
                )}
              </FeatureTile>
              <FeatureTile icon={ICON.conversations} tone="c-plum" title="Talk to the Story" on={summary.features.conversations} wanted={want('conversations')}>
                <p className="small muted">{summary.features.conversations ? 'Your child can chat with a story character. Stay nearby the first time.' : 'Off unless you turn it on before generating.'}</p>
              </FeatureTile>
            </div>
          </section>
          {summary.characters.length > 0 && (
            <section className="stack"><h2>Characters</h2>
              <div className="rd-cards">{summary.characters.map((e) => <EntityCardView key={e.slug} e={e} />)}</div>
            </section>
          )}
          {summary.objects.length > 0 && (
            <section className="stack"><h2>Objects</h2>
              <div className="rd-cards">{summary.objects.map((e) => <EntityCardView key={e.slug} e={e} />)}</div>
            </section>
          )}
          <Banner tone="info" title="Before your child uses it">
            AI-generated content should be reviewed by a parent first. Conversations only run when you turn them on.
          </Banner>
        </>
      )}
      <div className="row">
        <Link to="/progress" className="btn btn-secondary">Open Learning Dashboard</Link>
        <Button onClick={makeAnother}>Make another story</Button>
        {hasImage && !imageGone && (
          <Button variant="danger" onClick={deletePhoto} disabled={deleting}><TrashIcon />Delete my page photo</Button>
        )}
      </div>
      {imageGone && <Banner tone="success">The page photo was deleted from this computer.</Banner>}
      <details className="collapse rd-details">
        <summary>Technical details</summary>
        <p className="small muted">Book <code>{bookId}</code> · page <code>{pageId}</code></p>
      </details>
    </div>
  );
}
