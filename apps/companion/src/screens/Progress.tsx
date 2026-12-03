import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ApiError, api, type ProgressWords } from '../api/client';
import { Flashcards } from '../progress/FlashcardDeck';
import { buildFlashcard, type Flashcard } from '../progress/flashcards';
import { Composition, Insights, Mastery, Overview3, WordTile, type WordPreviewState } from '../progress/DashboardParts';
import { buildInsights, composition, overview, skillMastery } from '../progress/summary';
import { PosterCapture } from '../progress/WordPreview';
import { getPackage, getPoster, resolveWordModels } from '../progress/wordModels';
import { buildWordList, needsPracticePairs } from '../progress/wordList';
import { Banner, Button, Spinner } from '../ui/components';
import { TrashIcon } from '../ui/icons';
import '@fontsource/fredoka/500.css';
import '@fontsource/fredoka/600.css';
import '../ready/ready.css';
import '../progress/progress.css';
import '../progress/dashboard.css';
const failMessage = (e: unknown): string => (e instanceof ApiError ? e.message : 'Progress is unavailable right now.');

/** Learning Dashboard: overview, skill charts, insights and the word collection on one screen. */
export function Progress() {
  const [data, setData] = useState<ProgressWords | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [deck, setDeck] = useState<Flashcard[] | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [loadingDeck, setLoadingDeck] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [paths, setPaths] = useState<Map<string, string>>(new Map());
  const [posters, setPosters] = useState<Record<string, string>>({});
  const [active, setActive] = useState<string | null>(null);
  const load = useCallback(() => {
    api.progressWords().then((d) => { setData(d); setError(null); }).catch((e: unknown) => setError(failMessage(e)));
  }, []);
  useEffect(load, [load]);
  useEffect(() => {
    const on = () => { if (document.visibilityState === 'visible') load(); };
    document.addEventListener('visibilitychange', on);
    return () => document.removeEventListener('visibilitychange', on);
  }, [load]);
  const words = useMemo(() => buildWordList(data), [data]);
  const pairs = useMemo(() => needsPracticePairs(words), [words]);
  const ov = useMemo(() => overview(words), [words]);
  const shares = useMemo(() => composition(words), [words]);
  const mastery = useMemo(() => skillMastery(words), [words]);
  const insights = useMemo(() => buildInsights(words), [words]);

  useEffect(() => {
    let live = true;
    void resolveWordModels(words).then((m) => { if (live) setPaths(m); });
    return () => { live = false; };
  }, [words]);
  const pathList = useMemo(() => [...new Set(paths.values())], [paths]);
  const previewOf = (word: string): WordPreviewState => {
    const path = paths.get(word);
    const poster = path ? posters[path] ?? getPoster(path) : undefined;
    return { ...(path ? { path } : {}), ...(poster ? { poster } : {}) };
  };

  const startFlashcards = async () => {
    setLoadingDeck(true);
    setNote(null);
    const cards: Flashcard[] = [];
    let skipped = 0;
    for (const pair of pairs) {
      try {
        const card = buildFlashcard(await getPackage(pair.source.bookId, pair.source.pageId), pair.status);
        if (card) cards.push(card); else skipped++;
      } catch {
        skipped++;
      }
    }
    setLoadingDeck(false);
    if (skipped > 0) setNote(cards.length > 0 ? 'Some flashcards were skipped because their story files could not be loaded.' : 'Flashcards need the story files, which could not be loaded.');
    if (cards.length > 0) setDeck(cards);
  };
  const clear = async () => {
    setBusy(true);
    try { await api.clearProgress(); setConfirming(false); setDeck(null); setNote(null); setActive(null); load(); } catch (e) { setError(failMessage(e)); } finally { setBusy(false); }
  };

  const back = <Link to="/" className="ld-back">← Home</Link>;
  if (deck) return <div className="ld stack">{back}<Flashcards cards={deck} onDone={() => setDeck(null)} /></div>;
  return (
    <div className="ld fade-in">
      <header className="ld-head">
        <div className="ld-title">{back}<h1>Learning dashboard</h1></div>
        <p className="ld-note">Mastered means correct on the first try in the most recent practice. It is not a formal assessment.</p>
      </header>
      {error && <Banner tone="error" title="Progress is unavailable right now" action={<Button small variant="ghost" onClick={load}>Retry</Button>}>{error}</Banner>}
      {!data && !error && <div className="row"><Spinner label="Loading" /><span className="muted">Loading…</span></div>}
      {data && words.length === 0 && <p className="muted">No practice yet. Play the activities on the Quest and your child's words appear here.</p>}
      {words.length > 0 && (
        <>
          <Overview3 o={ov} />
          <div className="ld-charts">
            <Composition shares={shares} pairs={ov.pairs} />
            <Mastery rows={mastery} />
          </div>
          <Insights lines={insights} />
          <section aria-labelledby="ld-coll-h">
            <div className="ld-coll-head">
              <h2 id="ld-coll-h">Vocabulary collection</h2>
              {pairs.length > 0 && <Button onClick={startFlashcards} disabled={loadingDeck}>{loadingDeck ? 'Getting flashcards…' : 'Practice Flashcards'}</Button>}
            </div>
            {note && <p className="small muted" role="status">{note}</p>}
            <ul className="ld-grid">
              {words.map((w) => (
                <WordTile key={w.word} word={w} preview={previewOf(w.word)} active={active === w.word} onToggle={() => setActive(active === w.word ? null : w.word)} />
              ))}
            </ul>
          </section>
          <PosterCapture paths={pathList} onPoster={(p, d) => setPosters((cur) => ({ ...cur, [p]: d }))} />
          <div className="ld-foot">
            {confirming ? (
              <Banner tone="warn" title="Clear practice history?" action={
                <span className="row"><Button small variant="danger" disabled={busy} onClick={clear}>Clear</Button><Button small variant="ghost" onClick={() => setConfirming(false)}>Cancel</Button></span>}>
                This clears the recorded practice results for your stories.
              </Banner>
            ) : (
              <Button variant="ghost" small onClick={() => setConfirming(true)}><TrashIcon />Clear practice history</Button>
            )}
          </div>
        </>
      )}
    </div>
  );
}
