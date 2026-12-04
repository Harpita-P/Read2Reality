// Small API helpers for the Ready screen. The experience GET is open; signing needs the pairing token.
import type { ExperiencePackage } from '@wonderpages/shared';
import { ApiError, UNAUTHORIZED_EVENT, getToken } from '../api/client';

export interface QuestInfo {
  lobbyUrls: string[];
  adbReverse: string;
  lobbyUrlViaAdb: string;
  companionUrls?: string[];
}

export async function fetchPackage(bookId: string, pageId: string): Promise<ExperiencePackage> {
  let res: Response;
  try {
    res = await fetch(`/api/experiences/${encodeURIComponent(bookId)}/${encodeURIComponent(pageId)}`);
  } catch {
    throw new ApiError('network', 0, 'NETWORK', "We couldn't reach the Read2Reality server. Is it running?");
  }
  if (res.status === 404) throw new ApiError('client', 404, 'NOT_FOUND', 'That story has not been generated yet.');
  if (!res.ok) throw new ApiError('server', res.status, 'HTTP', `The server answered ${res.status}.`);
  return (await res.json()) as ExperiencePackage;
}

export async function fetchQuestInfo(): Promise<QuestInfo> {
  const res = await fetch('/api/quest/lobby-info');
  if (!res.ok) throw new Error(`quest info ${res.status}`);
  return (await res.json()) as QuestInfo;
}

/** Returns a short-lived URL for a logical path. Never receives or returns a filesystem path. */
export async function signPreview(path: string): Promise<string> {
  const token = getToken();
  const res = await fetch(`/api/previews/sign?path=${encodeURIComponent(path)}`, {
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });
  if (res.status === 401) window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
  if (!res.ok) throw new Error(`sign ${res.status}`);
  const body = (await res.json()) as { url?: unknown };
  if (typeof body.url !== 'string') throw new Error('bad sign response');
  return body.url;
}

/** Cover image URL (from the open experiences list) when the story has one; undefined otherwise. */
export async function fetchCoverUrl(bookId: string, pageId: string): Promise<string | undefined> {
  try {
    const res = await fetch('/api/experiences');
    if (!res.ok) return undefined;
    const list = (await res.json()) as Array<{ bookId?: string; pageId?: string; coverUrl?: unknown }>;
    const e = list.find((x) => x.bookId === bookId && x.pageId === pageId);
    return typeof e?.coverUrl === 'string' && e.coverUrl.startsWith('/api/experiences/') ? e.coverUrl : undefined;
  } catch {
    return undefined;
  }
}

/** Open list of generated experiences (title and cover); empty on any failure. */
export async function fetchExperiences(): Promise<Array<{ bookId: string; pageId: string; title?: string; coverUrl?: string }>> {
  try {
    const res = await fetch('/api/experiences');
    if (!res.ok) return [];
    const list = (await res.json()) as Array<{ bookId?: unknown; pageId?: unknown; title?: unknown; coverUrl?: unknown }>;
    return list.flatMap((e) => typeof e.bookId === 'string' && typeof e.pageId === 'string'
      ? [{ bookId: e.bookId, pageId: e.pageId, ...(typeof e.title === 'string' ? { title: e.title } : {}), ...(typeof e.coverUrl === 'string' && e.coverUrl.startsWith('/api/experiences/') ? { coverUrl: e.coverUrl } : {}) }]
      : []);
  } catch {
    return [];
  }
}
