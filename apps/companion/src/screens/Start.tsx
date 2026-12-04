import { useCallback, useEffect, useRef, useState, type DragEvent, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api/client';
import type { JobInputKind, PageReadResult, PageReaderStatus } from '../api/types';
import { prepareImage, type PreparedImage } from '../lib/image';
import { newId, useJob, type VisualDraft } from '../state/JobContext';
import { Banner, Button, Card, Spinner, TextArea } from '../ui/components';
import { CameraIcon, CheckIcon, PenIcon, ResetIcon, TrashIcon, UploadIcon } from '../ui/icons';
import { Wordmark } from '../ui/Logo';
import { ProgressEntry } from '../progress/ProgressEntry';
import { ResumeCard } from '../ui/ResumeCard';
import { VisualEditor, toEntries } from '../ui/VisualEditor';
import { AnalyzingScreen } from './AnalyzingScreen';
import { friendlyError } from './friendlyError';
import '../home.css';
type Option = 'scan' | 'upload' | 'text';
type Step = 'create' | 'upload' | 'read' | 'save';
const LABEL: Record<Step, string> = {
  create: 'Getting things ready',
  upload: 'Sending your page photo',
  read: 'Reading the words and pictures',
  save: 'Saving your story',
};
const TITLE: Record<Option, string> = { scan: 'Scan a storybook', upload: 'Upload a photo', text: 'Create your own story' };
/** Which work already succeeded, so Retry resumes instead of repeating. */
interface Progress { jobId?: string; bookId?: string; pageId?: string; uploaded?: boolean; result?: PageReadResult; saved?: boolean; ctxSaved?: boolean }
export function Start() {
  const { dispatch } = useJob();
  const nav = useNavigate();
  const [option, setOption] = useState<Option | null>(null);
  const [status, setStatus] = useState<PageReaderStatus | 'unknown' | null>(null);
  const [prepared, setPrepared] = useState<PreparedImage | null>(null);
  const [prepError, setPrepError] = useState<string | null>(null);
  const [over, setOver] = useState(false);
  const [text, setText] = useState('');
  const [visuals, setVisuals] = useState<VisualDraft[]>([]);
  const [analyzing, setAnalyzing] = useState(false);
  const [step, setStep] = useState<Step | null>(null);
  const [error, setError] = useState<ReturnType<typeof friendlyError> | null>(null);
  const progress = useRef<Progress>({});
  const handedOff = useRef(false);
  const scanRef = useRef<HTMLInputElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    let live = true;
    api.pageReaderStatus().then((s) => live && setStatus(s)).catch(() => live && setStatus('unknown'));
    return () => { live = false; };
  }, []);
  useEffect(() => () => { if (prepared && !handedOff.current) URL.revokeObjectURL(prepared.url); }, [prepared]);
  const readerOff = status !== null && status !== 'unknown' && !status.configured;
  const busy = step !== null;
  const choose = useCallback(async (file: File | undefined, kind: 'scan' | 'upload') => {
    if (!file) return;
    setPrepError(null);
    setError(null);
    try {
      const p = await prepareImage(file);
      progress.current = {}; // a different photo invalidates earlier work
      setPrepared(p);
      setOption(kind);
      void run(kind, p); // start reading straight away
    } catch (e) {
      console.error('Could not open picture', e);
      setPrepError("We couldn't open that picture. Please try another.");
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- run only reads refs and stable setters
  function removeImage() {
    const p = progress.current;
    if (p.uploaded && p.bookId && p.pageId) void api.deleteImage(p.bookId, p.pageId).catch(() => undefined);
    progress.current = {};
    setPrepared(null);
    setError(null);
  }
  function onDrop(e: DragEvent) {
    e.preventDefault();
    setOver(false);
    void choose(e.dataTransfer.files[0], 'upload');
  }
  const toDrafts = (r: PageReadResult): VisualDraft[] =>
    r.visuals.map((v) => ({ id: newId(), subject: v.subject, kind: v.kind, attributes: v.attributes, ...(v.setting ? { setting: v.setting } : {}), source: 'illustration' as const, confirmed: false }));
  async function run(kind: JobInputKind, img: PreparedImage | null = prepared) {
    const p = progress.current;
    setError(null);
    // Keep the analysis view up for at least 5 s, even if reading is quicker.
    const minWait = kind === 'text' ? null : new Promise<void>((res) => setTimeout(res, 5000));
    if (kind !== 'text') setAnalyzing(true);
    try {
      if (!p.jobId) {
        setStep('create');
        const job = await api.createJob({ kind });
        Object.assign(p, { jobId: job.id, bookId: job.bookId, pageId: job.pageId });
        dispatch({ type: 'patch', patch: { jobId: job.id, bookId: job.bookId, pageId: job.pageId, inputKind: kind, snapshot: job } });
      }
      const { bookId, pageId } = p as Required<Pick<Progress, 'bookId' | 'pageId'>>;
      if (kind === 'text') {
        if (!p.saved) {
          setStep('save');
          const { sentences } = await api.saveTextRaw(bookId, pageId, text);
          p.saved = true;
          p.result = { sentences: sentences.map((t) => ({ text: t })), visuals: [], warnings: [] };
        }
        const entries = toEntries(visuals);
        if (entries.length && !p.ctxSaved) {
          await api.saveContext(bookId, pageId, entries);
          p.ctxSaved = true;
        }
        dispatch({
          type: 'patch',
          patch: {
            inputKind: 'text', imageUrl: undefined,
            sentences: p.result!.sentences.map((s) => ({ id: newId(), text: s.text })),
            originalSentences: p.result!.sentences.map((s) => s.text),
            visuals,
          },
        });
      } else {
        if (!img) return;
        if (!p.uploaded) {
          setStep('upload');
          await api.uploadImage(bookId, pageId, img.blob);
          p.uploaded = true;
        }
        if (!p.result) {
          setStep('read');
          p.result = (await api.readPage(bookId, pageId)).result;
        }
        await minWait;
        handedOff.current = true;
        dispatch({
          type: 'patch',
          patch: {
            inputKind: kind, imageUrl: img.url,
            sentences: p.result.sentences.map((s) => ({ id: newId(), text: s.text })),
            originalSentences: p.result.sentences.map((s) => s.text),
            visuals: toDrafts(p.result),
          },
        });
      }
      nav('/review');
    } catch (e) {
      console.error('Input step failed', e);
      setError(friendlyError(e));
    } finally {
      setStep(null);
      setAnalyzing(false);
    }
  }
  /** One panel open at a time; choosing the open card again closes it. Scan and Upload open the camera / file picker straight away. */
  function select(o: Option) {
    if ((o === 'scan' || o === 'upload') && readerOff) return;
    if (option === o) { setOption(null); return; }
    setOption(o);
    setError(null);
    if (!prepared && o === 'scan') scanRef.current?.click();
    if (!prepared && o === 'upload') fileRef.current?.click();
  }
  const imageKind: Option | null = option === 'scan' || option === 'upload' ? option : null;
  const canReadText = text.trim().length > 0;
  const card = (o: Option, cls: string, icon: ReactNode, off = false) => (
    <button type="button" className={`pick ${cls}`} aria-pressed={option === o} aria-expanded={option === o} aria-controls="input-panel" disabled={off} onClick={() => select(o)}>
      <span className="pick-icon">{icon}</span>
      <span className="pick-text"><strong>{TITLE[o]}</strong></span>
    </button>
  );
  if (analyzing && prepared) return <AnalyzingScreen imageUrl={prepared.url} />;
  return (
    <div className="home stack fade-in">
      <section className="hero">
        <div className="hero-mark"><Wordmark large /></div>
        <h1>Bringing words, characters and curiosity to life.</h1>
      </section>
      <div className="picks" role="group" aria-label="How would you like to start?">
        {card('scan', 'pick-scan', <CameraIcon />, readerOff)}
        <div className="picks-pair">
          {card('upload', 'pick-upload', <UploadIcon />, readerOff)}
          {card('text', 'pick-create', <PenIcon />)}
        </div>
      </div>
      {(readerOff || status === 'unknown') && (
        <p className="home-note" role="status">Photo reading is unavailable.</p>
      )}
      <input ref={scanRef} type="file" accept="image/*" capture="environment" hidden onChange={(e) => { void choose(e.target.files?.[0], 'scan'); e.target.value = ''; }} />
      <input ref={fileRef} type="file" accept="image/*" hidden onChange={(e) => { void choose(e.target.files?.[0], 'upload'); e.target.value = ''; }} />
      {prepError && <Banner tone="error" title="That picture didn't work">{prepError}</Banner>}
      {option && (
        <Card className="panel stack fade-in" id="input-panel" role="region" aria-label={TITLE[option]}>
          <div className="panel-head">
            <Button small variant="ghost" onClick={() => setOption(null)} disabled={busy}>‹ Back</Button>
            <h2>{TITLE[option]}</h2>
          </div>
          {imageKind && (
            <>
              {!prepared ? (
                <div className={`dropzone${over ? ' over' : ''}`} onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={onDrop}>
                  <p>{imageKind === 'scan' ? 'Take a photo of the page.' : <>Drop a picture here or choose one.</>}</p>
                  <Button onClick={() => (imageKind === 'scan' ? scanRef : fileRef).current?.click()}>
                    {imageKind === 'scan' ? <><CameraIcon /> Open camera</> : <><UploadIcon /> Choose a picture</>}
                  </Button>
                </div>
              ) : (
                <div>
                  <div className="preview"><img src={prepared.url} alt="Your storybook page" /></div>
                  <div className="preview-actions">
                    <Button variant="secondary" small disabled={busy} onClick={() => (imageKind === 'scan' ? scanRef : fileRef).current?.click()}>
                      {imageKind === 'scan' ? <><CameraIcon /> Retake</> : <><ResetIcon /> Replace</>}
                    </Button>
                    <Button variant="danger" small disabled={busy} onClick={removeImage}><TrashIcon /> Remove photo</Button>
                  </div>
                </div>
              )}
            </>
          )}
          {option === 'text' && (
            <>
              <TextArea
                label="Your story"
                rows={6}
                value={text}
                placeholder="Type or paste your sentences"
                onChange={(e) => { setText(e.target.value); progress.current.saved = false; }}
              />
              <details className="collapse">
                <summary>Picture notes (optional)</summary>
                <div className="stack" style={{ marginTop: 12 }}>
                  <VisualEditor items={visuals} onChange={(v) => { setVisuals(v); progress.current.ctxSaved = false; }} compact />
                </div>
              </details>
              {!busy && <Button disabled={!canReadText} onClick={() => void run('text')}>Continue to review</Button>}
            </>
          )}
          {busy && (
            <div className="row" aria-live="polite"><Spinner label={LABEL[step!]} /><strong>{LABEL[step!]}…</strong></div>
          )}
          {error && !busy && (
            <Banner
              tone="error"
              title={error.title}
              action={
                <div className="stack" style={{ gap: 8 }}>
                  {error.canRetry && <Button small variant="secondary" onClick={() => void run(option === 'text' ? 'text' : imageKind ?? 'upload')}>Try again</Button>}
                  {error.suggestText && option !== 'text' && <Button small variant="ghost" onClick={() => { setError(null); setOption('text'); }}><CheckIcon /> Type it instead</Button>}
                </div>
              }
            >
              {error.body}
            </Banner>
          )}
        </Card>
      )}
      <ResumeCard />
      <ProgressEntry />
    </div>
  );
}
