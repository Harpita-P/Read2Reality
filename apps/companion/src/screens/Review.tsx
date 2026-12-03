import { BOOK_TITLE_MAX, PAGE_READ_LIMITS, cleanBookTitle } from '@wonderpages/shared';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { ApiError, api } from '../api/client';
import type { FeatureToggles, VoiceInfo } from '../api/types';
import { estimate } from '../lib/estimate';
import { newId, useJob } from '../state/JobContext';
import { Banner, Button, Card, Chip, Field, Spinner, TextArea, Toggle } from '../ui/components';
import { DownIcon, GripIcon, PlayIcon, PlusIcon, ResetIcon, StopIcon, TrashIcon, UpIcon } from '../ui/icons';
import { VisualEditor, toEntries } from '../ui/VisualEditor';

const MAX_SENTENCES = PAGE_READ_LIMITS.maxSentences;
const MAX_CHARS = PAGE_READ_LIMITS.maxSentenceChars;
const SAVE_DELAY_MS = 900;
const wordCount = (s: string) => (s.trim() ? s.trim().split(/\s+/).length : 0);

type SaveState = 'idle' | 'saving' | 'saved' | 'error';

export function Review() {
  const { state, dispatch } = useJob();
  const nav = useNavigate();
  const { bookId, pageId, jobId } = state;
  const [hydrating, setHydrating] = useState(state.sentences.length === 0 && !!jobId);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saveState, setSaveState] = useState<SaveState>('idle');
  const [planning, setPlanning] = useState(false);
  const [planError, setPlanError] = useState<string | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const [overId, setOverId] = useState<string | null>(null);
  const lastText = useRef<string | null>(null);
  const lastCtx = useRef<string | null>(null);

  // Resume after a refresh: identifiers persist, the text is read back from the server.
  useEffect(() => {
    if (!hydrating || !bookId || !pageId) return;
    let live = true;
    api.getPage(bookId, pageId).then((p) => {
      if (!live) return;
      const original = p.draft?.sentences.map((s) => s.text) ?? p.sentences;
      lastText.current = JSON.stringify(p.sentences);
      lastCtx.current = JSON.stringify(p.visualContext?.entries ?? []);
      dispatch({
        type: 'patch',
        patch: {
          sentences: p.sentences.map((t) => ({ id: newId(), text: t })),
          originalSentences: original,
          visuals: (p.visualContext?.entries ?? []).map((e) => ({ ...e, id: newId() })),
        },
      });
      setHydrating(false);
    }).catch((e: unknown) => {
      if (!live) return;
      setLoadError(e instanceof Error ? e.message : 'We could not load your story.');
      setHydrating(false);
    });
    return () => { live = false; };
  }, [hydrating, bookId, pageId, dispatch]);

  const texts = useMemo(() => state.sentences.map((s) => s.text.trim()).filter(Boolean), [state.sentences]);
  const entries = useMemo(() => toEntries(state.visuals), [state.visuals]);

  const saveAll = useCallback(async (): Promise<void> => {
    if (!bookId || !pageId) return;
    const t = JSON.stringify(texts);
    const c = JSON.stringify(entries);
    if (texts.length === 0 || (t === lastText.current && c === lastCtx.current)) return;
    setSaveState('saving');
    try {
      if (t !== lastText.current) { await api.saveText(bookId, pageId, texts); lastText.current = t; }
      if (c !== lastCtx.current) { await api.saveContext(bookId, pageId, entries); lastCtx.current = c; }
      setSaveState('saved');
    } catch (e) {
      setSaveState('error');
      throw e;
    }
  }, [bookId, pageId, texts, entries]);

  // Debounced autosave. The first render after reading counts as unsaved (null) so the reader output is stored too.
  useEffect(() => {
    if (hydrating || !bookId) return;
    const h = setTimeout(() => { void saveAll().catch(() => undefined); }, SAVE_DELAY_MS);
    return () => clearTimeout(h);
  }, [saveAll, hydrating, bookId]);

  // ---- voices ----
  const [narrators, setNarrators] = useState<VoiceInfo[] | null>(null);
  const [characters, setCharacters] = useState<VoiceInfo[] | null>(null);
  const [voiceError, setVoiceError] = useState(false);
  useEffect(() => {
    let live = true;
    Promise.all([api.voices('narrator'), api.voices('character')])
      .then(([n, c]) => { if (live) { setNarrators(n); setCharacters(c); } })
      .catch(() => live && setVoiceError(true));
    return () => { live = false; };
  }, []);

  if (!jobId || !bookId) return <Navigate to="/" replace />;
  if (hydrating) return <div className="row" style={{ justifyContent: 'center', padding: 48 }}><Spinner label="Loading your story" /> <span>Loading your story…</span></div>;
  if (loadError) return <Banner tone="error" title="We couldn't load your story" action={<Button small variant="secondary" onClick={() => nav('/')}>Start over</Button>}>{loadError}</Banner>;

  const { sentences, features } = state;
  const setSentences = (next: typeof sentences) => dispatch({ type: 'patch', patch: { sentences: next } });
  const setText = (id: string, text: string) => setSentences(sentences.map((s) => (s.id === id ? { ...s, text } : s)));
  const move = (from: number, to: number) => {
    if (to < 0 || to >= sentences.length || from === to) return;
    const next = [...sentences];
    const [item] = next.splice(from, 1);
    next.splice(to, 0, item!);
    setSentences(next);
  };
  const setFeature = (k: keyof FeatureToggles, v: boolean) => dispatch({ type: 'patch', patch: { features: { ...features, [k]: v } } });
  const est = estimate(texts.length, entries.length, features);
  const tooMany = texts.length > MAX_SENTENCES;
  const range = (r: [number, number]) => (r[0] === r[1] ? `${r[0]}` : `${r[0]}–${r[1]}`);

  async function plan() {
    setPlanError(null);
    setPlanning(true);
    try {
      await saveAll();
      const cleanTitle = (() => { try { return cleanBookTitle(state.title); } catch { return undefined; } })();
      const snap = await api.planJob(jobId!, { features, voices: state.voices, ...(cleanTitle ? { title: cleanTitle } : {}) });
      dispatch({ type: 'patch', patch: { snapshot: snap } });
      nav('/generate');
    } catch (e) {
      setPlanError(
        e instanceof ApiError && (e.status === 404 || e.status === 405)
          ? "This server can't start planning yet. Please update Read2Reality and try again."
          : e instanceof Error ? e.message : 'Something went wrong.',
      );
    } finally {
      setPlanning(false);
    }
  }

  return (
    <div className="stack fade-in">
      <div>
        <h1>Check your story</h1>
        <p className="muted">Fix anything we read wrong, then choose what to include. Nothing is made until you press Generate Experience.</p>
      </div>

      <div className="grid-2 grid-review">
        <div className="stack sticky">
          {state.imageUrl ? (
            <Card>
              <details className="collapse" open>
                <summary>Your page photo</summary>
                <div className="preview" style={{ marginTop: 8 }}><img src={state.imageUrl} alt="The page you scanned" /></div>
              </details>
            </Card>
          ) : state.inputKind !== 'text' ? (
            <Banner tone="info">The page photo isn't shown after a refresh, but it is still stored with your story.</Banner>
          ) : null}
          <EstimatePanel est={est} range={range} />
        </div>

        <div className="stack">
          <Card className="stack">
            <Field label="Book title">
              {(id) => (
                <input id={id} className="input" type="text" value={state.title} maxLength={BOOK_TITLE_MAX} placeholder="For example: The Little Red Hen"
                  autoComplete="off" onChange={(e) => dispatch({ type: 'patch', patch: { title: e.target.value } })} />
              )}
            </Field>
            <p className="hint">Shown on the ready screen and in your headset. You can change it later. {state.title.length}/{BOOK_TITLE_MAX}</p>
          </Card>
          <Card className="stack">
            <div className="row between">
              <div className="step-title"><span className="num" aria-hidden="true">1</span><h2>Story sentences</h2></div>
              <span className="save-state" aria-live="polite">
                {saveState === 'saving' && 'Saving…'}
                {saveState === 'saved' && 'All changes saved'}
                {saveState === 'error' && <span className="hint warn">Couldn't save. We'll try again.</span>}
              </span>
            </div>
            <p className={`hint${tooMany ? ' warn' : ''}`}>{texts.length} of {MAX_SENTENCES} sentences. Shorter stories make better experiences.</p>

            <ol style={{ listStyle: 'none', padding: 0, margin: 0 }} className="stack">
              {sentences.map((s, i) => {
                const chars = s.text.length;
                return (
                  <li
                    key={s.id}
                    className={`sentence${dragId === s.id ? ' dragging' : ''}${overId === s.id && dragId !== s.id ? ' dragover' : ''}`}
                    onDragOver={(e) => { if (dragId) { e.preventDefault(); setOverId(s.id); } }}
                    onDrop={(e) => { e.preventDefault(); const from = sentences.findIndex((x) => x.id === dragId); move(from, i); setDragId(null); setOverId(null); }}
                  >
                    <span className="idx" aria-hidden="true">{i + 1}</span>
                    <div className="grow">
                      <TextArea
                        aria-label={`Sentence ${i + 1}`}
                        value={s.text}
                        rows={2}
                        onChange={(e) => setText(s.id, e.target.value)}
                        hint={<span className={chars > MAX_CHARS ? 'warn' : undefined}>{wordCount(s.text)} words · {chars}/{MAX_CHARS} characters</span>}
                      />
                    </div>
                    <div className="side">
                      <span draggable onDragStart={() => setDragId(s.id)} onDragEnd={() => { setDragId(null); setOverId(null); }} className="btn btn-ghost btn-small btn-icon drag-handle" aria-hidden="true" title="Drag to reorder"><GripIcon /></span>
                      <Button variant="ghost" small icon aria-label={`Move sentence ${i + 1} up`} disabled={i === 0} onClick={() => move(i, i - 1)}><UpIcon /></Button>
                      <Button variant="ghost" small icon aria-label={`Move sentence ${i + 1} down`} disabled={i === sentences.length - 1} onClick={() => move(i, i + 1)}><DownIcon /></Button>
                      <Button variant="danger" small icon aria-label={`Delete sentence ${i + 1}`} onClick={() => setSentences(sentences.filter((x) => x.id !== s.id))}><TrashIcon /></Button>
                    </div>
                  </li>
                );
              })}
            </ol>
            {sentences.length === 0 && <Banner tone="warn">Add at least one sentence to continue.</Banner>}
            <div className="row">
              <Button variant="secondary" small disabled={sentences.length >= MAX_SENTENCES} onClick={() => setSentences([...sentences, { id: newId(), text: '' }])}><PlusIcon /> Add a sentence</Button>
              <Button variant="ghost" small disabled={state.originalSentences.length === 0} onClick={() => setSentences(state.originalSentences.map((t) => ({ id: newId(), text: t })))}><ResetIcon /> Reset to original</Button>
            </div>
            {state.originalSentences.length > 0 && (
              <details className="collapse">
                <summary>See the original text</summary>
                <ol className="muted small">{state.originalSentences.map((t, i) => <li key={i}>{t}</li>)}</ol>
              </details>
            )}
          </Card>

          <Card className="stack">
            <div className="step-title"><span className="num" aria-hidden="true">2</span><h2>Picture notes</h2></div>
            <p className="hint">These only add detail to how things look. Your story text stays the source of truth.</p>
            <VisualEditor items={state.visuals} onChange={(v) => dispatch({ type: 'patch', patch: { visuals: v } })} />
          </Card>

          <Card className="stack">
            <div className="step-title"><span className="num" aria-hidden="true">3</span><h2>What to include</h2></div>
            <Toggle checked={features.narration} onChange={(v) => setFeature('narration', v)} title="Narration (Read Aloud)" description="A voice reads each sentence aloud." />
            <Toggle checked={features.discoveries} onChange={(v) => setFeature('discoveries', v)} title="Word discovery and fun facts" description="Tap words to hear what they mean, with a short fun fact." />
            <Toggle checked={features.activities} onChange={(v) => setFeature('activities', v)} title="Vocabulary activities" description="Games like naming things, placing objects, matching sounds and spelling." />
            <Toggle
              checked={features.conversations}
              onChange={(v) => setFeature('conversations', v)}
              title="Character conversations"
              description="Off unless you turn it on. Your child can talk with story characters."
            />
            {features.conversations && (
              <Banner tone="warn" title="Please read before turning this on">
                Your child's questions are processed by AI services to create spoken answers. Parents should review the AI-generated content and stay nearby.
              </Banner>
            )}
          </Card>

          <Card className="stack">
            <div className="step-title"><span className="num" aria-hidden="true">4</span><h2>Voices</h2></div>
            {voiceError && <Banner tone="info">Voice previews aren't available right now. We'll pick friendly defaults.</Banner>}
            {!voiceError && narrators === null && <div className="row"><Spinner label="Loading voices" /> <span className="muted">Loading voices…</span></div>}
            {narrators && <VoicePicker label="Narrator" voices={narrators} value={state.voices.narratorVoiceId} onChange={(id) => dispatch({ type: 'patch', patch: { voices: { ...state.voices, narratorVoiceId: id } } })} defaultLabel="Let Read2Reality choose" />}
            {characters && (
              <details className="collapse">
                <summary>Character voices</summary>
                <p className="hint">Each character's voice is chosen to fit them. You can use one voice for all characters instead.</p>
                <VoicePicker label="Voice for all characters (optional)" voices={characters} value={state.voices.characterVoiceId} onChange={(id) => dispatch({ type: 'patch', patch: { voices: { ...state.voices, characterVoiceId: id } } })} defaultLabel="Chosen automatically for each character" />
              </details>
            )}
          </Card>

          {planError && <Banner tone="error" title="We couldn't start planning">{planError}</Banner>}
          <div className="savebar row between">
            <Button variant="ghost" onClick={() => nav('/')}>Back</Button>
            <Button disabled={planning || texts.length === 0 || tooMany} onClick={() => void plan()}>
              {planning ? <><Spinner label="Starting" /> Starting…</> : 'Generate Experience'}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}

function EstimatePanel({ est, range }: { est: ReturnType<typeof estimate>; range: (r: [number, number]) => string }) {
  return (
    <Card tone="gold">
      <div className="row between"><h3 style={{ margin: 0 }}>Rough estimate</h3><Chip tone="gold">Not final</Chip></div>
      <dl className="estimate" style={{ marginTop: 12 }}>
        <dt>3D models</dt><dd>{range(est.assets)}</dd>
        <dt>Narration lines</dt><dd>{est.narrationLines}</dd>
        <dt>Sounds</dt><dd>{range(est.sounds)}</dd>
        <dt>Credits</dt><dd>{range(est.credits)}</dd>
        <dt>Time</dt><dd>{range(est.minutes)} min</dd>
      </dl>
      <p className="hint" style={{ marginTop: 12 }}>A guess based on your text. After planning, the real estimate is shown while your experience is made. Spending stays within safety limits.</p>
    </Card>
  );
}

function VoicePicker({ label, voices, value, onChange, defaultLabel }: { label: string; voices: VoiceInfo[]; value?: string; onChange: (id: string | undefined) => void; defaultLabel: string }) {
  const [more, setMore] = useState(false);
  const [playing, setPlaying] = useState<string | null>(null);
  const audio = useRef<HTMLAudioElement | null>(null);
  useEffect(() => () => audio.current?.pause(), []);
  const shown = more ? voices : voices.slice(0, 6);

  function toggle(v: VoiceInfo) {
    audio.current?.pause();
    if (playing === v.voiceId || !v.previewUrl) { setPlaying(null); return; }
    const a = new Audio(v.previewUrl); // provider preview clip: free, no text-to-speech spend
    audio.current = a;
    a.onended = () => setPlaying(null);
    a.onerror = () => setPlaying(null);
    setPlaying(v.voiceId);
    void a.play().catch(() => setPlaying(null));
  }

  return (
    <div className="stack" role="radiogroup" aria-label={label}>
      <div className="label">{label}</div>
      <div className="voice" role="radio" aria-checked={value === undefined} tabIndex={0} onClick={() => onChange(undefined)} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onChange(undefined); } }}>
        <div className="grow"><strong>{defaultLabel}</strong></div>
      </div>
      {shown.map((v) => (
        <div key={v.voiceId} className="voice" role="radio" aria-checked={value === v.voiceId} tabIndex={0} onClick={() => onChange(v.voiceId)} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onChange(v.voiceId); } }}>
          <div className="grow">
            <strong>{v.name}</strong>
            {(v.description || Object.keys(v.labels).length > 0) && <div className="hint">{v.description ?? Object.values(v.labels).slice(0, 3).join(' · ')}</div>}
          </div>
          {v.previewUrl && (
            <Button variant="secondary" small icon aria-label={`${playing === v.voiceId ? 'Stop' : 'Play'} preview of ${v.name}`} onClick={(e) => { e.stopPropagation(); toggle(v); }}>
              {playing === v.voiceId ? <StopIcon /> : <PlayIcon />}
            </Button>
          )}
        </div>
      ))}
      {voices.length > 6 && <Button variant="ghost" small onClick={() => setMore(!more)}>{more ? 'Show fewer' : `Show all ${voices.length}`}</Button>}
    </div>
  );
}
