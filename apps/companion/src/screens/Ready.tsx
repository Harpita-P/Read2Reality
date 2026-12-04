import { useEffect, useState, type ReactElement } from 'react';
import { BOOK_TITLE_FALLBACK, BOOK_TITLE_MAX } from '@wonderpages/shared';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api } from '../api/client';
import { DeepLinkQr, LaunchCard } from '../ready/LaunchCard';
import { AudioPreview, ModelPreview } from '../ready/Previews';
import { fetchCoverUrl, fetchPackage } from '../ready/readyApi';
import { CoverArt } from '../ready/CoverArt';
import { summarize, type EntityCard, type ReadySummary } from '../ready/summary';
import { useJob } from '../state/JobContext';
import { Banner, Button, Card, Chip, Spinner } from '../ui/components';
import { ArrowRightIcon, BookIcon, ChatIcon, CubeIcon, PenIcon, SearchIcon, SpeakerIcon, StarIcon, TextIcon, TrashIcon } from '../ui/icons';
import '../ready/ready.css';
const TECH_TAGS = ['Multisensory Environment', 'WebXR', 'Immersive Web SDK', 'Hand Tracking', 'Meta Quest'];

function EntityCardView({ e }: { e: EntityCard }) {
  return (
    <div className="rd-card">
      <ModelPreview model={e.model} label={e.label} />
      <div>
        <h3>{e.persona?.name ?? e.label}{e.count > 1 ? ` ×${e.count}` : ''}</h3>
        {e.persona && <p className="small muted">Voice: {e.persona.voice}</p>}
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
const CATEGORY_ICON: Record<string, () => ReactElement> = {
  'see-and-speak': ChatIcon, 'spatial-placement': CubeIcon, 'sound-association': SpeakerIcon, 'word-building': TextIcon, 'color-and-paint': PenIcon,
};
function Sparks({ flip }: { flip?: boolean }) {
  return (
    <svg className={`rd-sparks${flip ? ' flip' : ''}`} viewBox="0 0 40 40" fill="none" stroke="#EAB510" strokeWidth="3.4" strokeLinecap="round" aria-hidden="true">
      <path d="M30 6 L24 14" /><path d="M16 4 L16 14" /><path d="M36 20 L26 22" />
    </svg>
  );
}
function Headset() {
  return (
    <svg className="rd-headset" viewBox="0 0 72 56" fill="none" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <g stroke="#EAB510" strokeWidth="3.4"><path d="M36 3v7" /><path d="M20 8l3 6" /><path d="M52 8l-3 6" /></g>
      <g stroke="#242424" strokeWidth="3.2">
        <rect x="6" y="20" width="60" height="28" rx="12" />
        <path d="M27 48c3-6 15-6 18 0" />
        <path d="M6 32H2M66 32h4" />
      </g>
    </svg>
  );
}
const CONFETTI_COLORS = ['#D4381C', '#EAB510', '#2E9E5B', '#3B6FB6', '#8B6FD0', '#F4A27A'];
const CONFETTI = Array.from({ length: 28 }, (_, i) => ({
  left: ((i * 37) % 97) + 1.5,
  color: CONFETTI_COLORS[i % CONFETTI_COLORS.length],
  round: i % 3 === 0,
  size: 7 + ((i * 5) % 6),
  delay: -(((i * 0.37) % 5.2)),
  dur: 4.4 + ((i * 7) % 15) / 10,
  sway: (i % 2 ? 1 : -1) * (10 + ((i * 3) % 14)),
  spin: (i % 2 ? 1 : -1) * (180 + ((i * 41) % 260)),
}));
function Confetti() {
  return (
    <div className="rd-confetti" aria-hidden="true">
      {CONFETTI.map((c, i) => (
        <span key={i} className={`rd-conf${c.round ? ' round' : ''}`} style={{ left: `${c.left}%`, width: c.size, height: c.round ? c.size : c.size * 1.6, background: c.color, animationDelay: `${c.delay}s`, animationDuration: `${c.dur}s`, ['--sway' as string]: `${c.sway}px`, ['--spin' as string]: `${c.spin}deg` }} />
      ))}
    </div>
  );
}
function Divider({ children }: { children: string }) {
  return <h2 className="rd-divider"><span>{children}</span></h2>;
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
      .catch((e: unknown) => { console.error('Could not load story', e); if (alive) setError('error'); });
    api.getPage(bookId, pageId).then((p) => alive && setHasImage(p.hasImage)).catch(() => undefined);
    void fetchCoverUrl(bookId, pageId).then((u) => { if (alive) setCoverUrl(u); });
    return () => { alive = false; };
  }, [bookId, pageId]);
  if (!bookId || !pageId) {
    return (
      <Card className="stack fade-in">
        <h1>No story selected</h1>
        <Link to="/">Home</Link>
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
      console.error('Could not save title', e);
      setTitleError("Couldn't save the title.");
    } finally { setSavingTitle(false); }
  };
  const want = (k: Feature): boolean => (chosen ? chosen[k] : !!summary?.features[k]);
  const cards: { key: string; label: string; Icon: () => ReactElement; tone: string }[] = [];
  if (summary) {
    if (summary.features.narration) cards.push({ key: 'narration', label: 'Read Aloud', Icon: SpeakerIcon, tone: 'peach' });
    if (summary.features.discoveries) cards.push({ key: 'discoveries', label: 'Word Discovery', Icon: SearchIcon, tone: 'blue' });
    if (summary.features.conversations) cards.push({ key: 'talk', label: 'Talk to the Story', Icon: ChatIcon, tone: 'lav' });
    if (summary.features.activities) cards.push({ key: 'activities', label: 'Interactive Activities', Icon: StarIcon, tone: 'mint' });
  }
  const entities = summary ? [...summary.characters, ...summary.objects] : [];
  return (
    <div className="stack fade-in rd-page">
      <Confetti />
      <h1 className="rd-h1"><Sparks /><span>Your Mixed Reality Experience is Ready!</span><Sparks flip /></h1>
      <section className="rd-hero">
        <CoverArt url={coverUrl} label={title ?? BOOK_TITLE_FALLBACK} size={270} />
        <div className="rd-info">
          {editing ? (
            <form className="row rd-edit" onSubmit={(e) => { e.preventDefault(); void saveTitle(); }}>
              <input className="input" aria-label="Book title" value={draft} maxLength={BOOK_TITLE_MAX} autoFocus onChange={(e) => setDraft(e.target.value)} />
              <Button small disabled={savingTitle}>{savingTitle ? 'Saving…' : 'Save'}</Button>
              <Button small variant="ghost" type="button" disabled={savingTitle} onClick={() => setEditing(false)}>Cancel</Button>
            </form>
          ) : (
            <div className="rd-title-row">
              <h2 className="rd-book-title">{title ?? BOOK_TITLE_FALLBACK}</h2>
              <button type="button" className="rd-link" onClick={() => { setDraft(title ?? ''); setTitleError(null); setEditing(true); }}>{title ? 'Edit title' : 'Add a title'}</button>
            </div>
          )}
          {titleError && <p className="hint warn" role="alert">{titleError}</p>}
          <ul className="rd-tech" aria-label="Built with">{TECH_TAGS.map((t, k) => <li key={t} className={`rd-tech-tag t${k % 5}`}>{t}</li>)}</ul>
          <div className="rd-launch-simple">
            <DeepLinkQr bookId={bookId} pageId={pageId} className="rd-hero-qr" />
            <span className="rd-vsep" aria-hidden="true" />
            <Headset />
            <div className="rd-launch-text">
              <p>Open Read2Reality in a WebXR-enabled browser on your VR headset to launch your experience.</p>
              <span className="rd-url-label">Go to this on your Quest:</span>
              <code className="rd-url-chip">https://localhost:5173</code>
            </div>
          </div>
          <details className="collapse wp-panel rd-more"><summary>More ways to launch</summary><LaunchCard bookId={bookId} pageId={pageId} /></details>
        </div>
      </section>
      {error && <Banner tone="error" title="We couldn't open this story" />}
      {!summary && !error && <div className="row rd-center"><Spinner label="Loading your story" /><span className="muted">Loading your story…</span></div>}
      {summary && (
        <>
          <section className="rd-section">
            <Divider>What’s inside</Divider>
            <ul className="rd-features">
              {cards.map(({ key, label, Icon, tone }) => (
                <li key={key} className={`rd-feat ${tone}`}><span className="rd-feat-ico"><Icon /></span><span>{label}</span></li>
              ))}
            </ul>
            {summary.activities.length > 0 && (
              <ul className="rd-pills">
                {summary.activities.map((a) => { const I = CATEGORY_ICON[a.category] ?? StarIcon; return <li key={a.category} className="rd-pill"><I />{a.label}</li>; })}
              </ul>
            )}
            {cards.length < 4 && <p className="cn-pill rd-center">Not generated: {(['narration', 'activities', 'discoveries', 'conversations'] as Feature[]).filter((k) => want(k) && !summary.features[k]).join(', ') || 'none'}</p>}
            {summary.narration.available && summary.narration.sample && <div className="rd-center"><AudioPreview audio={summary.narration.sample} label="Hear first sentence" /></div>}
          </section>
          <section className="rd-story-card" aria-label="The story">
            <span className="rd-story-tile"><BookIcon /></span>
            <span className="rd-vsep" aria-hidden="true" />
            <div className="rd-story-body">
              <h2>The story</h2>
              <ol className="rd-story">{summary.sentences.map((t, i) => <li key={i}><span className="rd-num">{i + 1}</span><span>{t}</span></li>)}</ol>
            </div>
          </section>
          {entities.length > 0 && (
            <section className="rd-section">
              <Divider>Characters &amp; objects</Divider>
              <ul className="rd-mini-row">
                {entities.map((e) => (
                  <li key={e.slug} className="rd-mini"><span className="rd-mini-ico"><CubeIcon /></span>{e.persona?.name ?? e.label}{e.count > 1 ? ` ×${e.count}` : ''}</li>
                ))}
              </ul>
              {(
                <details className="collapse wp-panel rd-previews">
                  <summary>Previews</summary>
                  {summary.characters.length > 0 && <div className="rd-cards">{summary.characters.map((e) => <EntityCardView key={e.slug} e={e} />)}</div>}
                  {summary.objects.length > 0 && <div className="rd-cards">{summary.objects.map((e) => <EntityCardView key={e.slug} e={e} />)}</div>}
                </details>
              )}
            </section>
          )}
        </>
      )}
      <div className="rd-actions">
        <Link to="/progress" className="rd-cta">Open Learning Dashboard<ArrowRightIcon /></Link>
        {(
          <div className="rd-quiet">
            <button type="button" className="rd-link" onClick={makeAnother}>Make another story</button>
            {hasImage && !imageGone && <button type="button" className="rd-link" onClick={deletePhoto} disabled={deleting}><TrashIcon />Delete my page photo</button>}
          </div>
        )}
      </div>
      {imageGone && <Banner tone="success">Photo deleted.</Banner>}
    </div>
  );
}
