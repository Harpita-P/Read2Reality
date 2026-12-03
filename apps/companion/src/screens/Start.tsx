import { useCallback, useEffect, useRef, useState, type DragEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { ApiError, api } from '../api/client';
import type { JobInputKind, PageReadResult, PageReaderStatus } from '../api/types';
import { prepareImage, type PreparedImage } from '../lib/image';
import { newId, useJob, type VisualDraft } from '../state/JobContext';
import { Banner, Button, Card, Spinner, TextArea } from '../ui/components';
import { CameraIcon, CheckIcon, ResetIcon, TextIcon, TrashIcon, UploadIcon } from '../ui/icons';
import { ProgressEntry } from '../progress/ProgressEntry';
import { ResumeCard } from '../ui/ResumeCard';
import { VisualEditor, toEntries } from '../ui/VisualEditor';

type Option = 'scan' | 'upload' | 'text';
type Step = 'create' | 'upload' | 'read' | 'save';

const LABEL: Record<Step, string> = {
  create: 'Getting things ready',
  upload: 'Sending your page photo',
  read: 'Reading the words and pictures',
  save: 'Saving your story',
};

/** Which work already succeeded, so Retry resumes instead of repeating. */
interface Progress { jobId?: string; bookId?: string; pageId?: string; uploaded?: boolean; result?: PageReadResult; saved?: boolean; ctxSaved?: boolean }

function describeError(e: unknown): { title: string; body: string; issues: string[]; canRetry: boolean; suggestText: boolean } {
  if (e instanceof ApiError) {
    if (e.kind === 'unavailable') return { title: "Page reading isn't set up yet", body: 'You can type your story instead. It only takes a moment.', issues: [], canRetry: false, suggestText: true };
    if (e.kind === 'rejected') {
      return {
        title: "We couldn't use that page as read",
        body: 'The picture might be blurry, cropped or too busy. Try a clearer photo, or type the story instead.',
        issues: e.issues, canRetry: true, suggestText: true,
      };
    }
    if (e.status === 413) return { title: 'That photo is too large', body: 'Try another photo.', issues: [], canRetry: false, suggestText: false };
    if (e.kind === 'network') return { title: "Can't reach the server", body: e.message, issues: [], canRetry: true, suggestText: false };
    return { title: 'Something went wrong', body: e.message, issues: e.issues, canRetry: true, suggestText: e.status >= 500 };
  }
  return { title: 'Something went wrong', body: e instanceof Error ? e.message : 'Please try again.', issues: [], canRetry: true, suggestText: false };
}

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
  const [step, setStep] = useState<Step | null>(null);
  const [error, setError] = useState<ReturnType<typeof describeError> | null>(null);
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
    } catch (e) {
      setPrepError(e instanceof Error ? e.message : "We couldn't open that picture.");
    }
  }, []);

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

  async function run(kind: JobInputKind) {
    const p = progress.current;
    setError(null);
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
        if (!prepared) return;
        if (!p.uploaded) {
          setStep('upload');
          await api.uploadImage(bookId, pageId, prepared.blob);
          p.uploaded = true;
        }
        if (!p.result) {
          setStep('read');
          p.result = (await api.readPage(bookId, pageId)).result;
        }
        handedOff.current = true;
        dispatch({
          type: 'patch',
          patch: {
            inputKind: kind, imageUrl: prepared.url,
            sentences: p.result.sentences.map((s) => ({ id: newId(), text: s.text })),
            originalSentences: p.result.sentences.map((s) => s.text),
            visuals: toDrafts(p.result),
          },
        });
      }
      nav('/review');
    } catch (e) {
      setError(describeError(e));
    } finally {
      setStep(null);
    }
  }

  const imageKind: Option | null = option === 'scan' || option === 'upload' ? option : null;
  const canReadText = text.trim().length > 0;

  return (
    <div className="stack fade-in">
      <section className="hero">
        <h1>Bring the words they read to life.</h1>
        <p>Empowering parents to make reading more engaging for neurodivergent children through dynamic, multisensory 3D experiences powered by a specialized crew of Kiro AI agents.</p>
      </section>
      <ResumeCard />
      {readerOff && (
        <Banner tone="warn" title="Reading pages from photos isn't set up yet">
          Scanning and uploading need a vision service key on the server. You can still type your story below.
        </Banner>
      )}
      {status === 'unknown' && (
        <Banner tone="warn" title="We couldn't check the page reader">Photo reading may not be available right now. Typing your story always works.</Banner>
      )}

      <div className="choices" role="group" aria-label="How would you like to start?">
        <Card className="card-choice" role="button" tabIndex={0} aria-disabled={readerOff} aria-pressed={option === 'scan'}
          onClick={() => !readerOff && scanRef.current?.click()}
          onKeyDown={(e) => { if ((e.key === 'Enter' || e.key === ' ') && !readerOff) { e.preventDefault(); scanRef.current?.click(); } }}
          style={readerOff ? { opacity: 0.55 } : undefined}>
          <span className="icon c-red"><CameraIcon /></span>
          <div><h3>Scan a page</h3><p>Use your camera to photograph a book page.</p></div>
        </Card>
        <Card className="card-choice" role="button" tabIndex={0} aria-disabled={readerOff} aria-pressed={option === 'upload'}
          onClick={() => !readerOff && setOption('upload')}
          onKeyDown={(e) => { if ((e.key === 'Enter' || e.key === ' ') && !readerOff) { e.preventDefault(); setOption('upload'); } }}
          style={readerOff ? { opacity: 0.55 } : undefined}>
          <span className="icon c-gold"><UploadIcon /></span>
          <div><h3>Upload an image</h3><p>Pick a photo or screenshot you already have.</p></div>
        </Card>
        <Card className="card-choice" role="button" tabIndex={0} aria-pressed={option === 'text'}
          onClick={() => setOption('text')}
          onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setOption('text'); } }}>
          <span className="icon c-blue"><TextIcon /></span>
          <div><h3>Enter text</h3><p>Type or paste the sentences, and add notes about the pictures.</p></div>
        </Card>
      </div>

      <ProgressEntry />
      <input ref={scanRef} type="file" accept="image/*" capture="environment" hidden onChange={(e) => { void choose(e.target.files?.[0], 'scan'); e.target.value = ''; }} />
      <input ref={fileRef} type="file" accept="image/*" hidden onChange={(e) => { void choose(e.target.files?.[0], 'upload'); e.target.value = ''; }} />

      {prepError && <Banner tone="error" title="That picture didn't work">{prepError}</Banner>}

      {imageKind && (
        <Card className="stack fade-in">
          {!prepared ? (
            <div className={`dropzone${over ? ' over' : ''}`} onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={onDrop}>
              <p><strong>Drop a picture here</strong> or choose one from your device.</p>
              <Button onClick={() => fileRef.current?.click()}><UploadIcon /> Choose a picture</Button>
            </div>
          ) : (
            <div>
              <div className="preview"><img src={prepared.url} alt="Your page photo" /></div>
              <div className="preview-actions">
                <Button variant="secondary" small disabled={busy} onClick={() => (imageKind === 'scan' ? scanRef : fileRef).current?.click()}>
                  {imageKind === 'scan' ? <><CameraIcon /> Retake</> : <><ResetIcon /> Replace</>}
                </Button>
                <Button variant="danger" small disabled={busy} onClick={removeImage}><TrashIcon /> Remove photo</Button>
              </div>
              <p className="hint">Resized to {prepared.width}×{prepared.height}. Location and camera details are removed before sending.</p>
            </div>
          )}
          <Banner tone="info" title="Before you send">
            Your page photo is sent to an AI vision service to read the text and describe the pictures. Delete it any time.
            {prepared && <> <button type="button" className="btn btn-ghost btn-small" onClick={removeImage} disabled={busy}>Delete photo</button></>}
          </Banner>
          {prepared && !busy && <Button disabled={readerOff} onClick={() => void run(imageKind)}>Read this page</Button>}
        </Card>
      )}

      {option === 'text' && (
        <Card className="stack fade-in">
          <TextArea
            label="Your story"
            rows={6}
            value={text}
            placeholder="Type or paste one or more sentences."
            onChange={(e) => { setText(e.target.value); progress.current.saved = false; }}
            hint="Up to 12 sentences works best. You can edit them on the next screen."
          />
          <details className="collapse">
            <summary>Add notes about the pictures (optional)</summary>
            <div className="stack" style={{ marginTop: 12 }}>
              <p className="hint">Describe characters, objects or places. These only add detail to how things look. Your story text stays the source of truth.</p>
              <VisualEditor items={visuals} onChange={(v) => { setVisuals(v); progress.current.ctxSaved = false; }} compact />
            </div>
          </details>
          <Banner tone="info">Your text and picture notes are sent to AI services to plan the experience.</Banner>
          {!busy && <Button disabled={!canReadText} onClick={() => void run('text')}>Continue to review</Button>}
        </Card>
      )}

      {busy && (
        <Card tone="soft" aria-live="polite">
          <div className="row"><Spinner label={LABEL[step!]} /><strong>{LABEL[step!]}…</strong></div>
          <p className="hint" style={{ marginTop: 8 }}>This can take up to a minute for photos.</p>
        </Card>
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
          {error.issues.length > 0 && <ul>{error.issues.slice(0, 5).map((i) => <li key={i}>{i}</li>)}</ul>}
        </Banner>
      )}
    </div>
  );
}
