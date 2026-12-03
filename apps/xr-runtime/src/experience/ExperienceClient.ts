// Loads generated ExperiencePackages from the same-origin Experience_Server and re-validates them.
// The server is not trusted blindly: schema, ids, numbers and every resolved URL are checked again.
import type { ExperiencePackage } from '@wonderpages/shared';
import { isSafeFileRef, isSafeId, validateExperiencePackage } from '@wonderpages/xr-behaviors';

export type PackageErrorCode = 'NETWORK' | 'NOT_FOUND' | 'INVALID_PACKAGE' | 'UNSUPPORTED_SCHEMA';

export interface PackageError {
  code: PackageErrorCode;
  message: string;
}

export type LoadResult = { ok: true; pkg: ExperiencePackage } | { ok: false; error: PackageError };

export interface ExperienceListEntry {
  bookId: string;
  pageId: string;
  /** ISO 8601 time of the package file; absent from older servers. */
  generatedAt?: string;
  /** Parent-given book title; the server falls back to a neutral name. Absent from older servers. */
  title?: string;
  /** Same-origin URL of the cached cover image; absent when the story has none. */
  coverUrl?: string;
}

export interface ExperienceClient {
  list(): Promise<ExperienceListEntry[]>;
  load(bookId: string, pageId: string): Promise<LoadResult>;
}

export type FetchLike = (url: string) => Promise<Pick<Response, 'ok' | 'status' | 'json'>>;

export interface ExperienceClientOptions {
  /** Injectable for tests; defaults to the global fetch. */
  fetch?: FetchLike;
  /** Same-origin API prefix. */
  basePath?: string;
}

const DEFAULT_BASE = '/api/experiences';

const fail = (code: PackageErrorCode, message: string): LoadResult => ({ ok: false, error: { code, message } });

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Checks that every manifest URL is `procedural:` (assets only) or a same-origin
 * `<base>/<book>/<page>/files/<dir>/<name>` path. Returns a copy of the package whose manifest URLs
 * are reduced to `<dir>/<name>` so the shared validator can check them, plus the first problem found.
 */
function normalizeUrls(
  raw: Rec,
  base: string,
  bookId: string,
  pageId: string,
): { copy: Rec; problem?: string } {
  const prefix = `${base}/${bookId}/${pageId}/files/`;
  const copy: Rec = { ...raw };
  let problem: string | undefined;
  const normalizeManifests = (holder: Rec, label: string): Rec => {
    const result: Rec = { ...holder };
    for (const dir of ['assets', 'sounds', 'narration', 'pronunciations'] as const) {
      const manifest = holder[dir];
      if (!isRec(manifest)) continue;
      const next: Rec = {};
      for (const [id, entry] of Object.entries(manifest)) {
        if (!isRec(entry) || typeof entry.url !== 'string') {
          next[id] = entry; // the shared validator reports this
          continue;
        }
        const url = entry.url;
        if (dir === 'assets' && url.startsWith('procedural:')) {
          next[id] = entry;
        } else if (url.startsWith(prefix) && isSafeFileRef(url.slice(prefix.length), dir)) {
          next[id] = { ...entry, url: url.slice(prefix.length) };
        } else {
          problem ??= `${label}${dir}.${id}.url is not a same-origin experience file URL.`;
          next[id] = entry;
        }
      }
      result[dir] = next;
    }
    return result;
  };
  Object.assign(copy, normalizeManifests(raw, ''));
  // Optional character audio: each audioPath must be a same-origin experience file in `characters/`.
  if (Array.isArray(raw.characters)) {
    copy.characters = raw.characters.map((c: unknown, i: number) => {
      if (!isRec(c)) return c;
      const next: Rec = { ...c };
      for (const role of ['greeting', 'fallback'] as const) {
        const a = c[role];
        if (!isRec(a) || typeof a.audioPath !== 'string') continue;
        if (a.audioPath.startsWith(prefix) && isSafeFileRef(a.audioPath.slice(prefix.length), 'characters')) next[role] = { ...a, audioPath: a.audioPath.slice(prefix.length) };
        else problem ??= `characters[${i}].${role}.audioPath is not a same-origin experience file URL.`;
      }
      return next;
    });
  }
  // Optional Word Discovery manifests are re-checked the same way.
  if (isRec(raw.discoveries)) copy.discoveries = normalizeManifests(raw.discoveries, 'discoveries.');
  return { copy, problem };
}

export function createExperienceClient(options: ExperienceClientOptions = {}): ExperienceClient {
  const base = (options.basePath ?? DEFAULT_BASE).replace(/\/+$/, '');
  const doFetch: FetchLike = options.fetch ?? ((url) => globalThis.fetch(url));

  return {
    async list() {
      const res = await doFetch(`${base}/`);
      if (!res.ok) throw new Error(`Experience list failed with status ${res.status}.`);
      const body: unknown = await res.json();
      if (!Array.isArray(body)) return [];
      return body.filter(
        (e): e is ExperienceListEntry => isRec(e) && isSafeId(e.bookId) && isSafeId(e.pageId),
      );
    },

    async load(bookId, pageId) {
      if (!isSafeId(bookId) || !isSafeId(pageId)) return fail('INVALID_PACKAGE', 'Invalid book or page id.');
      let res: Awaited<ReturnType<FetchLike>>;
      try {
        res = await doFetch(`${base}/${bookId}/${pageId}`);
      } catch (err) {
        return fail('NETWORK', `Could not reach the experience server: ${(err as Error).message}`);
      }
      if (res.status === 404) return fail('NOT_FOUND', `No package for ${bookId}/${pageId}.`);
      if (!res.ok) return fail('NETWORK', `Experience server returned status ${res.status}.`);

      let body: unknown;
      try {
        body = await res.json();
      } catch {
        return fail('INVALID_PACKAGE', 'Response was not valid JSON.');
      }
      if (!isRec(body)) return fail('INVALID_PACKAGE', 'Package must be an object.');
      if (body.bookId !== bookId || body.pageId !== pageId) {
        return fail('INVALID_PACKAGE', 'Package ids do not match the request.');
      }

      const { copy, problem } = normalizeUrls(body, base, bookId, pageId);
      if (problem) return fail('INVALID_PACKAGE', problem);
      const result = validateExperiencePackage(copy);
      if (!result.ok) {
        const unsupported = result.issues.some((i) => i.code === 'UNSUPPORTED_SCHEMA');
        const first = result.issues[0];
        return fail(
          unsupported ? 'UNSUPPORTED_SCHEMA' : 'INVALID_PACKAGE',
          `${first?.path ?? ''} ${first?.message ?? 'Invalid package.'}`.trim() +
            (result.issues.length > 1 ? ` (+${result.issues.length - 1} more)` : ''),
        );
      }
      // Return the server's package with its resolved URLs, not the normalized copy.
      return { ok: true, pkg: body as unknown as ExperiencePackage };
    },
  };
}

export interface Selection {
  bookId?: string;
  pageId?: string;
  sentence?: number;
  reducedMotion: boolean;
  controls: boolean;
  /** `experience=1`: dynamic mode requested. */
  experience: boolean;
}

const truthy = (v: string | null): boolean => v === '1' || v === 'true';

/** Parses the runtime URL query. Unsafe ids are dropped, never passed on. */
export function readSelection(search: string): Selection {
  const q = new URLSearchParams(search);
  const book = q.get('book');
  const page = q.get('page');
  const sentenceRaw = q.get('sentence');
  const sentence = sentenceRaw !== null && /^\d{1,4}$/.test(sentenceRaw) ? Number(sentenceRaw) : undefined;
  const selection: Selection = {
    reducedMotion: truthy(q.get('reducedMotion')),
    controls: truthy(q.get('controls')),
    experience: truthy(q.get('experience')),
  };
  if (isSafeId(book)) selection.bookId = book;
  if (isSafeId(page)) selection.pageId = page;
  if (sentence !== undefined) selection.sentence = sentence;
  return selection;
}

/** True when dynamic mode is requested but book or page is missing, so a picker should show. */
export const needsPicker = (s: Selection): boolean => s.experience && (!s.bookId || !s.pageId);

/**
 * Shows a `<select>` of available packages. Choosing one reloads the page with book and page set.
 * DOM only, shown before XR entry.
 */
export function showPicker(
  entries: ExperienceListEntry[],
  doc: Document = document,
  loc: Pick<Location, 'search' | 'assign' | 'pathname'> = location,
): HTMLElement {
  const wrap = doc.createElement('div');
  wrap.id = 'wp-experience-picker';
  wrap.setAttribute('role', 'region');
  const label = doc.createElement('label');
  label.textContent = entries.length > 0 ? 'Choose a story page: ' : 'No story pages are available yet.';
  wrap.appendChild(label);
  if (entries.length > 0) {
    const select = doc.createElement('select');
    const placeholder = doc.createElement('option');
    placeholder.value = '';
    placeholder.textContent = 'Select…';
    select.appendChild(placeholder);
    for (const e of entries) {
      const opt = doc.createElement('option');
      opt.value = `${e.bookId}/${e.pageId}`;
      opt.textContent = `${e.bookId} / ${e.pageId}`;
      select.appendChild(opt);
    }
    select.addEventListener('change', () => {
      const [book, page] = select.value.split('/');
      if (!isSafeId(book) || !isSafeId(page)) return;
      const params = new URLSearchParams(loc.search);
      params.set('experience', '1');
      params.set('book', book);
      params.set('page', page);
      loc.assign(`${loc.pathname}?${params.toString()}`);
    });
    label.appendChild(select);
  }
  doc.body.appendChild(wrap);
  return wrap;
}

/**
 * Shows a neutral message in the page DOM (outside the headset) and logs details to the console.
 * Technical text is limited to the `<pre>` details; the headline stays child-safe.
 */
export function showPackageError(
  error: PackageError,
  doc: Document = document,
  log: (...args: unknown[]) => void = console.warn,
): HTMLElement {
  log('[experience]', error.code, error.message);
  let el = doc.getElementById('wp-experience-error');
  if (!el) {
    el = doc.createElement('div');
    el.id = 'wp-experience-error';
    el.setAttribute('role', 'status');
    doc.body.appendChild(el);
  }
  el.textContent = '';
  const headline = doc.createElement('p');
  headline.textContent = 'This story page is not ready yet.';
  const details = doc.createElement('pre');
  details.textContent = `${error.code}: ${error.message}`;
  el.append(headline, details);
  return el;
}
