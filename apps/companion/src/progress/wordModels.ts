// Word -> existing model mapping (same lookup as the flashcards) plus the small poster cache. No generation, read-only.
import { fetchPackage, signPreview } from '../ready/readyApi';
import type { FlashcardPackage } from './flashcards';
import { modelPathForWord } from './modelPath';
import type { WordCard } from './wordList';
export { modelPathForWord };

/** Set false to turn off background poster capture (cards then keep the neutral icon until tapped). */
export const ENABLE_POSTER_CAPTURE = true;
/** Models larger than this are never loaded in the background. */
export const MAX_POSTER_MODEL_BYTES = 25 * 1024 * 1024;

const packages = new Map<string, Promise<FlashcardPackage>>();
/** Package fetch shared by flashcards and previews; failed loads are forgotten so they can be retried. */
export function getPackage(bookId: string, pageId: string): Promise<FlashcardPackage> {
  const k = `${bookId}/${pageId}`;
  let got = packages.get(k);
  if (!got) {
    got = fetchPackage(bookId, pageId);
    packages.set(k, got);
    got.catch(() => packages.delete(k));
  }
  return got;
}

export async function resolveWordModels(words: readonly WordCard[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  await Promise.all(words.map(async (w) => {
    for (const s of w.skills) {
      try {
        const p = modelPathForWord(await getPackage(s.source.bookId, s.source.pageId), w.word);
        if (p) { out.set(w.word, p); return; }
      } catch { /* try the next source; the card keeps its icon */ }
    }
  }));
  return out;
}

// ---- poster cache (memory + localStorage, keyed by the logical path so signing never matters) ----
const KEY = 'r2r:poster:v1:';
const mem = new Map<string, string>();
export function getPoster(path: string): string | undefined {
  const hit = mem.get(path);
  if (hit) return hit;
  try {
    const v = localStorage.getItem(KEY + path);
    if (v) { mem.set(path, v); return v; }
  } catch { /* storage unavailable */ }
  return undefined;
}
export function putPoster(path: string, dataUrl: string): void {
  mem.set(path, dataUrl);
  try { localStorage.setItem(KEY + path, dataUrl); } catch { /* quota: memory only */ }
}

/** Signed URL for a model if it is small enough for background capture (HEAD content-length), else undefined. */
export async function signIfSmall(path: string): Promise<string | undefined> {
  const url = await signPreview(path);
  try {
    const head = await fetch(url, { method: 'HEAD' });
    const len = Number(head.headers.get('content-length'));
    if (!head.ok || !Number.isFinite(len) || len <= 0 || len > MAX_POSTER_MODEL_BYTES) return undefined;
  } catch { return undefined; }
  return url;
}
