import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ApiError, api } from '../api/client';
import { LaunchCard } from '../ready/LaunchCard';
import { AudioPreview, ModelPreview } from '../ready/Previews';
import { fetchPackage } from '../ready/readyApi';
import { summarize, type EntityCard, type ReadySummary } from '../ready/summary';
import { useJob } from '../state/JobContext';
import { Banner, Button, Card, Chip, Spinner } from '../ui/components';
import { CheckIcon, TrashIcon } from '../ui/icons';
import '../ready/ready.css';

const SPARKS = Array.from({ length: 16 }, (_, i) => ({
  left: `${(i * 37 + 8) % 96}%`,
  delay: `${((i * 0.37) % 3).toFixed(2)}s`,
  color: ['#f2b84b', '#2a9d93', '#b9a8ee', '#3b2a6b'][i % 4],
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
const FEATURES: { key: Feature; label: string }[] = [
  { key: 'narration', label: 'Read Aloud narration' },
  { key: 'discoveries', label: 'Word Discovery' },
  { key: 'activities', label: 'Vocabulary activities' },
  { key: 'conversations', label: 'Talk to the Story (conversations)' },
];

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

  useEffect(() => {
    if (!bookId || !pageId) return;
    let alive = true;
    setSummary(null);
    setError(null);
    fetchPackage(bookId, pageId)
      .then((pkg) => alive && setSummary(summarize(pkg)))
      .catch((e: unknown) => alive && setError(e instanceof ApiError ? e.message : 'Could not load this story.'));
    api.getPage(bookId, pageId).then((p) => alive && setHasImage(p.hasImage)).catch(() => undefined);
    return () => { alive = false; };
  }, [bookId, pageId]);

  const title = useMemo(() => summary?.sentences[0] ?? '', [summary]);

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

  return (
    <div className="stack fade-in">
      <section className="rd-hero">
        {SPARKS.map((s, i) => (
          <span key={i} className="rd-spark" aria-hidden="true" style={{ left: s.left, top: 0, animationDelay: s.delay, background: s.color, ['--y' as string]: s.y }} />
        ))}
        <h1>Your story is ready!</h1>
        {title && <p>“{title}”</p>}
        <p className="ids">{bookId} / {pageId}</p>
      </section>

      {error && <Banner tone="error" title="We couldn't open this story">{error}</Banner>}
      {!summary && !error && <div className="row"><Spinner label="Loading your story" /><span className="muted">Loading your story…</span></div>}

      {summary && (
        <>
          <LaunchCard bookId={bookId} pageId={pageId} />

          <Banner tone="info" title="Before your child uses it">
            AI-generated content should be reviewed by a parent first. Conversations only run when you turn them on.
          </Banner>

          <Card className="stack">
            <h2>The story</h2>
            <ol className="rd-story">{summary.sentences.map((s, i) => <li key={i}>{s}</li>)}</ol>
          </Card>

          <Card className="stack">
            <h2>What's inside</h2>
            <div className="rd-stats">
              <div className="rd-stat"><b>{summary.sentences.length}</b>sentences</div>
              <div className="rd-stat"><b>{summary.characters.length}</b>characters</div>
              <div className="rd-stat"><b>{summary.objects.length}</b>objects</div>
              <div className="rd-stat"><b>{summary.vocabulary.length}</b>vocabulary words</div>
              <div className="rd-stat"><b>{summary.discoveries.facts}</b>discovery facts</div>
            </div>
            {summary.vocabulary.length > 0 && <div className="chip-group">{summary.vocabulary.map((w) => <Chip key={w}>{w}</Chip>)}</div>}
          </Card>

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

          <Card className="stack">
            <h2>Activities</h2>
            {summary.activities.length === 0 ? <p className="muted">No activities in this story.</p> : (
              <div className="chip-group">{summary.activities.map((a) => <Chip key={a.category} tone="teal">{a.label} · {a.count}</Chip>)}</div>
            )}
            <h3>Word Discovery</h3>
            {summary.discoveries.count === 0 ? <p className="muted">None in this story.</p> : (
              <p>{summary.discoveries.count} words with {summary.discoveries.facts} facts: {summary.discoveries.words.join(', ')}.</p>
            )}
            <h3>Read Aloud</h3>
            {summary.narration.available ? (
              <div className="row">
                <span>{summary.narration.sentences} sentences, about {summary.narration.seconds} seconds.</span>
                {summary.narration.sample && <AudioPreview audio={summary.narration.sample} label="Hear first sentence" />}
              </div>
            ) : <p className="muted">Not included.</p>}
          </Card>

          <Card className="stack">
            <h2>Features</h2>
            <ul className="rd-checks">
              {FEATURES.map(({ key, label }) => {
                const present = summary.features[key];
                const wanted = chosen ? chosen[key] : present;
                return (
                  <li key={key}>
                    {present ? <Chip tone="teal"><CheckIcon />On</Chip> : <Chip tone={wanted ? 'danger' : undefined}>{wanted ? 'Missing' : 'Off'}</Chip>}
                    <span>{label}{wanted && !present ? ' (chosen, but not generated)' : ''}</span>
                  </li>
                );
              })}
            </ul>
          </Card>
        </>
      )}

      <div className="row">
        <Link to="/progress">See vocabulary progress</Link>
      </div>
      <div className="row">
        <Button onClick={makeAnother}>Make another story</Button>
        {hasImage && !imageGone && (
          <Button variant="danger" onClick={deletePhoto} disabled={deleting}><TrashIcon />Delete my page photo</Button>
        )}
      </div>
      {imageGone && <Banner tone="success">The page photo was deleted from this computer.</Banner>}
    </div>
  );
}
