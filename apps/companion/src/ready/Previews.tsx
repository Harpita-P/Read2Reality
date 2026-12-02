import { createElement, useEffect, useRef, useState } from 'react';
import { PlayIcon, StopIcon } from '../ui/icons';
import { Button, Spinner } from '../ui/components';
import { signPreview } from './readyApi';
import type { PreviewRef } from './summary';

const mb = (bytes?: number): string => (bytes ? `${(bytes / 1048576).toFixed(bytes > 10485760 ? 0 : 1)} MB` : '');
const CubeIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z" /><path d="M12 12l8-4.5" /><path d="M12 12v9" /><path d="M12 12L4 7.5" />
  </svg>
);

/** 3D preview, loaded only on tap: signs the URL, then loads model-viewer (separate chunk) on first use. */
export function ModelPreview({ model, label }: { model?: PreviewRef; label: string }) {
  const [state, setState] = useState<{ phase: 'idle' | 'loading' | 'ready' | 'failed'; src?: string }>({ phase: 'idle' });
  const viewer = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const node = viewer.current;
    if (!node) return;
    const fail = () => setState({ phase: 'failed' });
    node.addEventListener('error', fail);
    return () => node.removeEventListener('error', fail);
  }, [state.phase]);
  if (!model) return <div className="rd-thumb" aria-hidden="true"><CubeIcon /></div>;
  if (state.phase === 'ready' && state.src) {
    return createElement('model-viewer', {
      ref: viewer, src: state.src, alt: `3D model of ${label}`, 'camera-controls': true, 'auto-rotate': true,
      'shadow-intensity': '1', 'touch-action': 'pan-y', class: 'rd-viewer',
    });
  }
  const load = async () => {
    setState({ phase: 'loading' });
    try {
      const [url] = await Promise.all([signPreview(model.path), import('@google/model-viewer')]);
      setState({ phase: 'ready', src: url });
    } catch {
      setState({ phase: 'failed' });
    }
  };
  return (
    <div className="rd-thumb">
      {state.phase === 'loading' ? <Spinner label="Loading 3D preview" /> : <CubeIcon />}
      {state.phase === 'failed' ? (
        <span className="small muted">Preview unavailable</span>
      ) : (
        <Button variant="secondary" small onClick={load} disabled={state.phase === 'loading'}>
          View in 3D{model.bytes ? ` (${mb(model.bytes)})` : ''}
        </Button>
      )}
    </div>
  );
}

/** Play/stop button; the signed URL is fetched on the first tap. */
export function AudioPreview({ audio, label }: { audio: PreviewRef; label: string }) {
  const el = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => () => { el.current?.pause(); }, []);
  const toggle = async () => {
    if (playing) { el.current?.pause(); setPlaying(false); return; }
    setBusy(true);
    try {
      if (!el.current) {
        const a = new Audio(await signPreview(audio.path));
        a.addEventListener('ended', () => setPlaying(false));
        a.addEventListener('error', () => { setFailed(true); setPlaying(false); });
        el.current = a;
      }
      await el.current.play();
      setPlaying(true);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Button variant="ghost" small onClick={toggle} disabled={busy || failed} aria-label={`${playing ? 'Stop' : 'Play'} ${label}`}>
      {busy ? <Spinner label="Loading audio" /> : playing ? <StopIcon /> : <PlayIcon />}
      {failed ? 'Unavailable' : playing ? 'Stop' : label}
    </Button>
  );
}
