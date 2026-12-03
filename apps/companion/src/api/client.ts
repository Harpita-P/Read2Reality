// Typed API client: Bearer token from the pairing store (localStorage), error mapping, SSE URL helper.
import type {
  ApprovalRequest, JobInputKind, JobSnapshot, PageReadResult, PageReaderStatus, PlanRequest, StoredPage, VisualContextEntry, VoiceInfo,
} from './types';

import { createPairing, extractPairParam } from './pairing';
import type { TrackedSkill } from '@wonderpages/shared';
export interface WordSkill { skill: TrackedSkill; status: 'mastered' | 'needs-practice'; detail?: string; lastPracticedAt?: string; source: { bookId: string; pageId: string } }
export interface ProgressWord { word: string; label: string; skills: WordSkill[]; /** Extra action/descriptive Word Building words only. */ wordType?: 'verb' | 'adjective' }
export interface ProgressWords { words: ProgressWord[] }
// ---- Pairing token ------------------------------------------------------------------------------------
/** Fired when any authenticated request gets a 401. The pairing store re-checks the token before dropping it. */
export const UNAUTHORIZED_EVENT = 'r2r:unauthorized';
export const pairing = createPairing({
  storage: localStorage,
  legacyStorage: sessionStorage,
  fetchFn: (input, init) => fetch(input, init),
});
window.addEventListener(UNAUTHORIZED_EVENT, () => { void pairing.onUnauthorized(); });
export const getToken = (): string | null => pairing.getToken();
export const clearToken = (): void => pairing.clearToken();
/** Call once on load: moves `?pair=<token>` into storage (replacing any older token) and strips it from the URL. */
export function capturePairingToken(): void {
  const { token, cleaned } = extractPairParam(window.location.href);
  if (cleaned === undefined) return;
  if (token) pairing.adopt(token);
  window.history.replaceState(null, '', cleaned);
}
// ---- Errors -------------------------------------------------------------------------------------------
export type ApiErrorKind = 'unauthorized' | 'unavailable' | 'rejected' | 'network' | 'server' | 'client';

export class ApiError extends Error {
  constructor(
    readonly kind: ApiErrorKind,
    readonly status: number,
    readonly code: string,
    message: string,
    readonly issues: string[] = [],
  ) {
    super(message);
  }
}


function mapStatus(status: number, code: string): ApiErrorKind {
  if (status === 401) return 'unauthorized';
  if (status === 503 && code === 'PAGE_READER_UNAVAILABLE') return 'unavailable';
  if (status === 422) return 'rejected';
  if (status >= 500) return 'server';
  return 'client';
}

function issueList(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return v.map((i) => (typeof i === 'string' ? i : typeof i === 'object' && i && 'message' in i ? String((i as { message: unknown }).message) : '')).filter(Boolean);
}

async function request<T>(method: string, path: string, body?: BodyInit | null, contentType?: string): Promise<T> {
  const headers: Record<string, string> = { accept: 'application/json' };
  const token = getToken();
  if (token) headers.authorization = `Bearer ${token}`;
  if (contentType) headers['content-type'] = contentType;
  let res: Response;
  try {
    res = await fetch(path, { method, headers, body: body ?? null });
  } catch {
    throw new ApiError('network', 0, 'NETWORK', "We couldn't reach the Read2Reality server. Check that it is running and that your phone is on the same Wi-Fi.");
  }
  let data: unknown = null;
  const text = await res.text();
  if (text) {
    try { data = JSON.parse(text); } catch { /* non-JSON error page from a proxy */ }
  }
  if (!res.ok) {
    const e = (data as { error?: { code?: string; message?: string; issues?: unknown } } | null)?.error;
    const code = e?.code ?? `HTTP_${res.status}`;
    const kind = mapStatus(res.status, code);
    if (kind === 'unauthorized') window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
    // Proxy with nothing behind it answers 5xx without our error envelope.
    const message = e?.message ?? (res.status >= 500 ? "The Read2Reality server isn't answering. Is it running?" : `Request failed (${res.status}).`);
    throw new ApiError(kind, res.status, code, message, issueList(e?.issues));
  }
  return data as T;
}

const json = <T>(method: string, path: string, payload: unknown): Promise<T> =>
  request<T>(method, path, JSON.stringify(payload), 'application/json');
const seg = encodeURIComponent;
const pagePath = (b: string, p: string): string => `/api/stories/${seg(b)}/${seg(p)}`;

// ---- Endpoints ----------------------------------------------------------------------------------------
export const api = {
  pageReaderStatus: () => request<PageReaderStatus>('GET', '/api/page-reader/status'),
  readPage: (bookId: string, pageId: string) =>
    json<{ result: PageReadResult; model: string }>('POST', '/api/page-reader/read', { bookId, pageId }),

  getPage: (b: string, p: string) => request<StoredPage>('GET', pagePath(b, p)),
  uploadImage: (b: string, p: string, blob: Blob) =>
    request<{ stored: boolean; imageType: string; bytes: number }>('POST', `${pagePath(b, p)}/image`, blob, blob.type),
  deleteImage: (b: string, p: string) => request<{ deleted: boolean }>('DELETE', `${pagePath(b, p)}/image`),
  saveText: (b: string, p: string, sentences: string[], title?: string) =>
    json<{ stored: boolean; sentences: string[] }>('POST', `${pagePath(b, p)}/text`, { sentences, ...(title ? { title } : {}) }),
  saveTextRaw: (b: string, p: string, text: string, title?: string) =>
    json<{ stored: boolean; sentences: string[] }>('POST', `${pagePath(b, p)}/text`, { text, ...(title ? { title } : {}) }),
  saveContext: (b: string, p: string, entries: VisualContextEntry[]) =>
    json<{ stored: boolean }>('PUT', `${pagePath(b, p)}/context`, { entries }),

  createJob: (input: { kind: JobInputKind; title?: string; features?: Record<string, boolean> }) =>
    json<JobSnapshot>('POST', '/api/jobs', { input: { kind: input.kind }, title: input.title, features: input.features, autoStart: false }),
  getJob: (id: string) => request<JobSnapshot>('GET', `/api/jobs/${seg(id)}`),
  /** Task 3 must add this route (see PlanRequest). */
  planJob: (id: string, body: PlanRequest) => json<JobSnapshot>('POST', `/api/jobs/${seg(id)}/plan`, body),
  cancelJob: (id: string) => request<JobSnapshot>('POST', `/api/jobs/${seg(id)}/cancel`, '{}', 'application/json'),

  approveJob: (id: string, body: ApprovalRequest) => json<JobSnapshot>('POST', `/api/jobs/${seg(id)}/approve`, body),
  retryJob: (id: string) => json<JobSnapshot>('POST', `/api/jobs/${seg(id)}/retry`, {}),
  fallbackDirect: (id: string) => json<JobSnapshot>('POST', `/api/jobs/${seg(id)}/fallback-direct`, {}),
  /** Only `mark-failed` needs no task id; adopt-* decisions are not offered in the UI. */
  reconcile: (id: string, requirementKey: string) => json<unknown>('POST', `/api/jobs/${seg(id)}/reconcile`, { requirementKey, decision: 'mark-failed' }),
  /** Adds or edits the title of a finished story without regenerating it. An empty title clears it. */
  setExperienceTitle: (b: string, p: string, title: string) =>
    json<{ bookId: string; pageId: string; title: string; hasTitle: boolean }>('PATCH', `/api/experiences/${seg(b)}/${seg(p)}/meta`, { title }),
  progressWords: () => request<ProgressWords>('GET', '/api/progress/words'),
  clearProgress: () => request<{ deleted: number }>('DELETE', '/api/progress/words'),
  signPreview: (path: string) => request<{ url: string; expiresAt?: string }>('GET', `/api/previews/sign?path=${seg(path)}`),
  listJobs: () => request<JobSnapshot[]>('GET', '/api/jobs'),
  voices: (kind: 'narrator' | 'character') => request<VoiceInfo[] | { voices: VoiceInfo[] }>('GET', `/api/voices?for=${kind}`)
    .then((r) => (Array.isArray(r) ? r : r.voices ?? [])),
};

/** SSE URL. EventSource cannot set headers, so the API accepts `?token=`. Resume uses the browser's Last-Event-ID. */
export function jobEventsUrl(jobId: string): string {
  const token = getToken();
  return `/api/jobs/${seg(jobId)}/events${token ? `?token=${seg(token)}` : ''}`;
}
