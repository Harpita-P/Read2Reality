import { useCallback, useEffect, useMemo, useState } from 'react';
import { TRACKED_SKILLS } from '@wonderpages/shared';
import { Link } from 'react-router-dom';
import { api, type ProgressWords } from '../api/client';
import { Flashcards } from '../progress/FlashcardDeck';
import { buildFlashcard, type Flashcard } from '../progress/flashcards';
import { Composition, Insights, Metric, WordTile, type WordPreviewState } from '../progress/DashboardParts';
import { buildInsights, composition, overview, skillMastery } from '../progress/summary';
import { PosterCapture } from '../progress/WordPreview';
import { getPackage, getPoster, resolveWordModels } from '../progress/wordModels';
import { buildWordList, needsPracticePairs, type PracticePair } from '../progress/wordList';
import { FocusNext, Mastery, RecentActivity, Stories } from '../progress/DashboardSections';
import { distinctSkills, entries as entriesOf, recent, storiesExplored, storyStats } from '../progress/insights';
import { fetchExperiences } from '../ready/readyApi';
import { Banner, Button, Spinner } from '../ui/components';
import { TrashIcon } from '../ui/icons';
import '@fontsource/fredoka/500.css';
import '@fontsource/fredoka/600.css';
import '../ready/ready.css';
import '../progress/progress.css';
import '../progress/dashboard.css';
const failMessage = (_e: unknown): string => 'Progress is unavailable right now.';

/** Learning Dashboard: overview, skill charts, insights and the word collection on one screen. */
export function Progress() {
  const [data, setData] = useState<ProgressWords | null>(null);
  const [now] = useState(() => Date.now());
  const [titles, setTitles] = useState<Record<string, string>>({});
  const [covers, setCovers] = useState<Record<string, string | undefined>>({});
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
    let live = true;
    void fetchExperiences().then((l) => { if (live) { setTitles(Object.fromEntries(l.filter((e) => e.title).map((e) => [e.bookId, e.title as string]))); } if (live) setCovers(Object.fromEntries(l.filter((e) => e.coverUrl).map((e) => [e.bookId, e.coverUrl]))); });
    return () => { live = false; };
  }, []);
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

  const startFlashcards = async (only?: readonly PracticePair[]) => {
    setLoadingDeck(true);
    setNote(null);
    const cards: Flashcard[] = [];
    let skipped = 0;
    for (const pair of only ?? pairs) {
      try {
        const card = buildFlashcard(await getPackage(pair.source.bookId, pair.source.pageId), pair.status);
        if (card) cards.push(card); else skipped++;
      } catch {
        skipped++;
      }
    }
    setLoadingDeck(false);
    if (skipped > 0) setNote(cards.length > 0 ? "Some flashcards couldn't be loaded." : "Flashcards couldn't be loaded.");
    if (cards.length > 0) setDeck(cards);
  };
  const clear = async () => {
    setBusy(true);
    try { await api.clearProgress(); setConfirming(false); setDeck(null); setNote(null); setActive(null); load(); } catch (e) { setError(failMessage(e)); } finally { setBusy(false); }
  };

  const ents = useMemo(() => entriesOf(words), [words]);
  const focus = useMemo(() => pairs.slice().sort((a, b) => Date.parse(a.status.lastPracticedAt ?? '') - Date.parse(b.status.lastPracticedAt ?? '')).slice(0, 3), [pairs]);
  const storyList = useMemo(() => [...new Set(ents.map((e) => e.bookId))].map((bookId) => ({ bookId, title: titles[bookId] ?? 'Story', stat: storyStats(ents, bookId) })), [ents, titles]);
  const back = <Link to="/" className="ld-back">← Home</Link>;
  if (deck) return <div className="ld stack">{back}<Flashcards cards={deck} onDone={() => setDeck(null)} /></div>;
  return (
    <div className="ld ld-wide fade-in">
      <header className="ld-head">
        <div className="ld-title">{back}<h1>Learning dashboard</h1></div>
      </header>
      {error && <Banner tone="error" title={error} action={<Button small variant="ghost" onClick={load}>Retry</Button>} />}
      {!data && !error && <div className="row"><Spinner label="Loading" /><span className="muted">Loading…</span></div>}
      {data && words.length === 0 && <p className="muted">No practice yet.</p>}
      {words.length > 0 && (
        <>
          <section className="ld-metrics ld-metrics-5" aria-label="Overview">
            <Metric value={ov.words} label="Words practiced" />
            <Metric value={ov.mastered} label="Skills mastered" tone="ok" />
            <Metric value={ov.needsPractice} label="Skills needing practice" tone="warn" />
            <Metric value={storiesExplored(ents)} label="Stories practiced" />
            <Metric value={`${distinctSkills(words)} of ${TRACKED_SKILLS.length}`} label="Skills practiced" />
          </section>
          <div className="ld-charts">
            <Composition shares={shares} pairs={ov.pairs} />
            <Mastery rows={mastery} />
          </div>
          {(ents.length > 0 || focus.length > 0) && (
            <div className="ld-charts ld-charts-2">
              <RecentActivity items={recent(ents)} now={now} />
              <FocusNext pairs={focus} busy={loadingDeck} onPractice={(p) => void startFlashcards([p])} />
            </div>
          )}
          <Insights lines={insights} />
          <Stories covers={covers} stories={storyList} />
          <section aria-labelledby="ld-coll-h">
            <div className="ld-coll-head">
              <h2 id="ld-coll-h">Vocabulary collection</h2>
              {pairs.length > 0 && <Button onClick={() => void startFlashcards()} disabled={loadingDeck}>{loadingDeck ? 'Getting flashcards…' : 'Practice Flashcards'}</Button>}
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
                <span className="row"><Button small variant="danger" disabled={busy} onClick={clear}>Clear</Button><Button small variant="ghost" onClick={() => setConfirming(false)}>Cancel</Button></span>} />
            ) : (
              <Button variant="ghost" small onClick={() => setConfirming(true)}><TrashIcon />Clear practice history</Button>
            )}
          </div>
        </>
      )}
    </div>
  );
}
