import { createElement, useEffect, useRef, useState } from 'react';
import { signPreview } from '../ready/readyApi';
import { Spinner } from '../ui/components';
import { ENABLE_POSTER_CAPTURE, getPoster, putPoster, signIfSmall } from './wordModels';

export const CubeIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z" /><path d="M12 12l8-4.5" /><path d="M12 12v9" /><path d="M12 12L4 7.5" />
  </svg>
);

/** Placeholder for a word without a model: a bolt for action words, a sparkle for describing words. */
export const WordTypeIcon = ({ type }: { type: 'verb' | 'adjective' }) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {type === 'verb' ? <path d="M13 3L5 14h6l-1 7 8-11h-6z" /> : <><path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z" /><path d="M19 17v4M17 19h4" /></>}
  </svg>
);
const reducedMotion = (): boolean => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * Captures small poster images one model at a time using a single hidden <model-viewer>.
 * Models over the size limit are skipped. Posters are cached, so later visits make no model requests at all.
 */
export function PosterCapture({ paths, onPoster }: { paths: readonly string[]; onPoster: (path: string, dataUrl: string) => void }) {
  const host = useRef<HTMLDivElement | null>(null);
  const key = paths.join('|');
  useEffect(() => {
    const todo = paths.filter((p) => !getPoster(p));
    if (!ENABLE_POSTER_CAPTURE || todo.length === 0 || !host.current) return;
    let stop = false;
    let el: (HTMLElement & { toDataURL?: (t?: string, q?: number) => Promise<string> | string }) | null = null;
    void (async () => {
      try { await import('@google/model-viewer'); } catch { return; }
      if (stop || !host.current) return;
      el = document.createElement('model-viewer');
      el.setAttribute('loading', 'eager');
      el.setAttribute('reveal', 'auto');
      el.setAttribute('interaction-prompt', 'none');
      el.setAttribute('camera-orbit', '30deg 75deg auto');
      host.current.appendChild(el);
      for (const path of todo) {
        if (stop) break;
        try {
          const url = await signIfSmall(path);
          if (!url || stop) continue;
          const node = el;
          await new Promise<void>((resolve, reject) => {
            const t = setTimeout(() => reject(new Error('timeout')), 25000);
            node.addEventListener('load', () => { clearTimeout(t); resolve(); }, { once: true });
            node.addEventListener('error', () => { clearTimeout(t); reject(new Error('load')); }, { once: true });
            node.setAttribute('src', url);
          });
          await new Promise((r) => setTimeout(r, 150)); // let one frame render
          const data = await node.toDataURL?.('image/webp', 0.8);
          if (data && data.startsWith('data:image') && !stop) { putPoster(path, data); onPoster(path, data); }
        } catch { /* this card keeps its icon */ }
      }
    })();
    return () => { stop = true; el?.remove(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return <div ref={host} className="ld-capture" aria-hidden="true" />;
}

/** The one interactive viewer: signs the URL and loads model-viewer only when its card is tapped. */
export function LiveViewer({ path, label }: { path: string; label: string }) {
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    Promise.all([signPreview(path), import('@google/model-viewer')]).then(([u]) => { if (live) setSrc(u); }).catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [path]);
  if (failed) return <span className="small muted">Preview unavailable</span>;
  if (!src) return <Spinner label="Loading 3D preview" />;
  return createElement('model-viewer', {
    src, alt: `3D model of ${label}`, 'camera-controls': true, ...(reducedMotion() ? {} : { 'auto-rotate': true }),
    'touch-action': 'pan-y', class: 'ld-viewer',
  });
}
