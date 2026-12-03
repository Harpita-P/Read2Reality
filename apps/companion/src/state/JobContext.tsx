import { createContext, useContext, useEffect, useMemo, useReducer, type Dispatch, type ReactNode } from 'react';
import type { FeatureToggles, JobInputKind, JobSnapshot, VisualContextEntry, VoiceChoices } from '../api/types';

export interface SentenceItem { id: string; text: string }
export interface VisualDraft extends VisualContextEntry { id: string }

export interface JobViewState {
  jobId?: string;
  bookId?: string;
  pageId?: string;
  inputKind?: JobInputKind;
  /** Object URL of the (downsized) page image. Not persisted: a refresh drops it. */
  imageUrl?: string;
  /** Parent-given book title (at most 80 characters); empty until entered. */
  title: string;
  sentences: SentenceItem[];
  /** The text as first extracted or entered, kept for "reset to original". */
  originalSentences: string[];
  visuals: VisualDraft[];
  features: FeatureToggles;
  voices: VoiceChoices;
  snapshot?: JobSnapshot;
}

export const DEFAULT_FEATURES: FeatureToggles = { narration: true, discoveries: true, activities: true, conversations: false };

export const initialJobState: JobViewState = {
  title: '', sentences: [], originalSentences: [], visuals: [], features: DEFAULT_FEATURES, voices: {},
};

export type JobAction = { type: 'patch'; patch: Partial<JobViewState> } | { type: 'reset' } | { type: 'restore'; snapshot: JobSnapshot };

const pickFeatures = (f: Record<string, boolean>): Partial<FeatureToggles> =>
  Object.fromEntries(Object.keys(DEFAULT_FEATURES).filter((k) => typeof f[k] === 'boolean').map((k) => [k, f[k]])) as Partial<FeatureToggles>;

/** Full hydration from a server snapshot: identifiers, input kind, features and the snapshot. Text is re-read by Review. */
export function restoreFromSnapshot(prev: JobViewState, snap: JobSnapshot): JobViewState {
  if (prev.imageUrl) URL.revokeObjectURL(prev.imageUrl);
  return {
    ...initialJobState,
    title: snap.title ?? (prev.jobId === snap.id ? prev.title : ''),
    jobId: snap.id, bookId: snap.bookId, pageId: snap.pageId, inputKind: snap.input.kind,
    features: { ...DEFAULT_FEATURES, ...pickFeatures(snap.features) },
    voices: prev.jobId === snap.id ? prev.voices : {},
    snapshot: snap,
  };
}

export function reducer(state: JobViewState, action: JobAction): JobViewState {
  if (action.type === 'restore') return restoreFromSnapshot(state, action.snapshot);
  if (action.type === 'reset') {
    if (state.imageUrl) URL.revokeObjectURL(state.imageUrl);
    return initialJobState;
  }
  return { ...state, ...action.patch };
}

let counter = 0;
export const newId = (): string => `i${Date.now().toString(36)}${(counter++).toString(36)}`;

// Only identifiers and choices persist (localStorage, so any tab of this browser can resume); text is re-read from the server.
export const JOB_KEY = 'r2r.job';
type Persisted = Pick<JobViewState, 'jobId' | 'bookId' | 'pageId' | 'inputKind' | 'features' | 'voices' | 'title'>;
type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
/** Reads the stored job; a value left in per-tab sessionStorage by an older build is moved once. */
export function loadJobState(store: Store, legacy?: Store): JobViewState {
  try {
    let raw = store.getItem(JOB_KEY);
    if (raw === null && legacy) {
      raw = legacy.getItem(JOB_KEY);
      if (raw !== null) store.setItem(JOB_KEY, raw);
    }
    legacy?.removeItem(JOB_KEY);
    const p = JSON.parse(raw ?? 'null') as Persisted | null;
    if (p?.jobId) return { ...initialJobState, ...p, title: typeof p.title === 'string' ? p.title : '', features: { ...DEFAULT_FEATURES, ...p.features }, voices: p.voices ?? {} };
  } catch { /* ignore */ }
  return initialJobState;
}
export function saveJobState(store: Store, s: JobViewState): void {
  const { jobId, bookId, pageId, inputKind, features, voices, title } = s;
  try {
    if (!jobId) store.removeItem(JOB_KEY);
    else store.setItem(JOB_KEY, JSON.stringify({ jobId, bookId, pageId, inputKind, features, voices, title } satisfies Persisted));
  } catch { /* storage blocked */ }
}
const Ctx = createContext<{ state: JobViewState; dispatch: Dispatch<JobAction> } | null>(null);

export function JobProvider({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer(reducer, undefined, () => loadJobState(localStorage, sessionStorage));
  useEffect(() => {
    saveJobState(localStorage, state);
  }, [state.jobId, state.bookId, state.pageId, state.inputKind, state.features, state.voices, state.title]); // eslint-disable-line react-hooks/exhaustive-deps
  const value = useMemo(() => ({ state, dispatch }), [state]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useJob() {
  const v = useContext(Ctx);
  if (!v) throw new Error('useJob must be used inside JobProvider');
  return v;
}
