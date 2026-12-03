// Experience_Server: a framework-free Node request handler that lists generated Experience_Packages,
// returns a resolved package and streams its GLB and audio files from the gitignored experiences/ folder.
// Check order per request: method, id format, name decoding, manifest allowlist, realpath containment.
// Error bodies are `{ error: { code, message } }` and never contain a filesystem path.
import { createReadStream } from 'node:fs';
import { readdir, readFile, realpath, stat } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { extname, join, resolve, sep } from 'node:path';
import { pipeline } from 'node:stream';
import type { ExperiencePackage } from '@wonderpages/shared';
import { isSafeFileRef, isSafeId, validateExperiencePackage } from '@wonderpages/xr-behaviors';
import { BOOK_TITLE_FALLBACK, cleanBookTitle } from '@wonderpages/shared';
import { coverImageFile, coverVersion, readBookTitle } from '../generation/bookMeta';
import { bookPaths } from '../generation/paths';

export interface ExperienceHandlerOptions {
  /** Repository root; packages live in `<root>/experiences/<bookId>/<pageId>/`. */
  root: string;
  /** URL prefix, default `/api/experiences`. */
  basePath?: string;
}

export type ExperienceHandler = (req: IncomingMessage, res: ServerResponse, next?: () => void) => Promise<void>;

type FileDir = 'assets' | 'sounds' | 'narration' | 'characters' | 'pronunciations';

const CONTENT_TYPES: Record<string, string> = {
  '.glb': 'model/gltf-binary',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.webp': 'image/webp',
};

const MESSAGES: Record<string, string> = {
  METHOD_NOT_ALLOWED: 'Only GET and HEAD are supported.',
  INVALID_ID: 'Book and page ids must be lowercase kebab-case, 1 to 64 characters.',
  INVALID_FILE_NAME: 'Invalid file name.',
  NOT_FOUND: 'Not found.',
  RANGE_NOT_SATISFIABLE: 'Requested range is not satisfiable.',
  INTERNAL_ERROR: 'Internal error.',
};

class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly headers: Record<string, string> = {},
  ) {
    super(code);
  }
}

const notFound = () => new HttpError(404, 'NOT_FOUND');

function sendJson(
  res: ServerResponse,
  status: number,
  body: unknown,
  head: boolean,
  extra: Record<string, string> = {},
): void {
  const payload = Buffer.from(JSON.stringify(body));
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': payload.length,
    'Cache-Control': 'no-cache',
    ...extra,
  });
  res.end(head ? undefined : payload);
}

function sendError(res: ServerResponse, err: HttpError, head: boolean): void {
  if (res.headersSent) {
    res.destroy();
    return;
  }
  sendJson(res, err.status, { error: { code: err.code, message: MESSAGES[err.code] ?? 'Error.' } }, head, err.headers);
}

/** Decodes one URL path segment once and rejects separators, `..`, NUL, absolute and drive-letter forms. */
function decodeFileName(raw: string): string {
  let name: string;
  try {
    name = decodeURIComponent(raw);
  } catch {
    throw new HttpError(400, 'INVALID_FILE_NAME');
  }
  if (
    name.length === 0 ||
    /[\\/\0]/.test(name) ||
    name.includes('..') ||
    name.startsWith('/') ||
    /^[A-Za-z]:/.test(name)
  ) {
    throw new HttpError(400, 'INVALID_FILE_NAME');
  }
  return name;
}

/** Parses a single-range `Range` header. Returns null when it should be ignored (absent, unsupported, multi-range). */
function parseRange(header: string | undefined, size: number): { start: number; end: number } | null {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m || (m[1] === '' && m[2] === '')) return null;
  let start: number;
  let end: number;
  if (m[1] === '') {
    const suffix = Number(m[2]);
    if (suffix === 0) throw rangeError(size);
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1);
  }
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= size) {
    throw rangeError(size);
  }
  return { start, end };
}

const rangeError = (size: number) =>
  new HttpError(416, 'RANGE_NOT_SATISFIABLE', { 'Content-Range': `bytes */${size}` });

function etagMatches(header: string | string[] | undefined, etag: string): boolean {
  if (!header) return false;
  const value = Array.isArray(header) ? header.join(',') : header;
  return value.split(',').some((t) => {
    const tag = t.trim().replace(/^W\//, '');
    return tag === '*' || tag === etag;
  });
}

export function createExperienceHandler(options: ExperienceHandlerOptions): ExperienceHandler {
  const basePath = (options.basePath ?? '/api/experiences').replace(/\/+$/, '');

  /** Reads and validates `<root>/experiences/<book>/<page>/experience.json`; null when missing or invalid. */
  async function loadPackage(bookId: string, pageId: string): Promise<{ pkg: ExperiencePackage; dir: string } | null> {
    const dir = bookPaths(options.root, bookId).experience(pageId);
    try {
      const [dirReal, fileReal] = await Promise.all([realpath(dir), realpath(`${dir}${sep}experience.json`)]);
      if (!fileReal.startsWith(dirReal + sep)) return null;
      const result = validateExperiencePackage(JSON.parse(await readFile(fileReal, 'utf8')));
      if (!result.ok || result.pkg.bookId !== bookId || result.pkg.pageId !== pageId) return null;
      return { pkg: result.pkg, dir: dirReal };
    } catch {
      return null;
    }
  }

  /** Newest-first ordering key: experience.json modification time (ISO 8601), '' when unreadable. */
  async function packageTime(bookId: string, pageId: string): Promise<string> {
    try {
      return (await stat(`${bookPaths(options.root, bookId).experience(pageId)}${sep}experience.json`)).mtime.toISOString();
    } catch {
      return '';
    }
  }
  /** The parent's title (sidecar, editable without regenerating) over the packaged one; undefined when neither exists. */
  function titleOf(bookId: string, pkgTitle: unknown): string | undefined {
    try {
      return readBookTitle(bookPaths(options.root, bookId)) ?? cleanBookTitle(pkgTitle);
    } catch {
      return undefined;
    }
  }
  const coverUrlOf = (bookId: string, pageId: string): string | undefined => {
    const v = coverVersion(bookPaths(options.root, bookId));
    return v === undefined ? undefined : `${basePath}/${bookId}/${pageId}/cover?v=${v}`;
  };
  interface ListEntry {
    bookId: string;
    pageId: string;
    generatedAt?: string;
    /** Always present: the parent's title or a neutral fallback. */
    title: string;
    coverUrl?: string;
  }
  async function listPackages(): Promise<ListEntry[]> {
    const out: ListEntry[] = [];
    const subdirs = async (dir: string): Promise<string[]> => {
      try {
        const entries = await readdir(dir, { withFileTypes: true });
        return entries
          .filter((e) => e.isDirectory() && isSafeId(e.name))
          .map((e) => e.name)
          .sort();
      } catch {
        return [];
      }
    };
    const experiencesDir = join(resolve(options.root), 'experiences');
    for (const bookId of await subdirs(experiencesDir)) {
      for (const pageId of await subdirs(`${experiencesDir}${sep}${bookId}`)) {
        const loaded = await loadPackage(bookId, pageId);
        if (loaded) {
          const generatedAt = await packageTime(bookId, pageId);
          const coverUrl = coverUrlOf(bookId, pageId);
          out.push({ bookId, pageId, ...(generatedAt ? { generatedAt } : {}), title: titleOf(bookId, loaded.pkg.title) ?? BOOK_TITLE_FALLBACK, ...(coverUrl ? { coverUrl } : {}) });
        }
      }
    }
    return out;
  }

  function resolvePackage(pkg: ExperiencePackage): ExperiencePackage {
    const prefix = `${basePath}/${pkg.bookId}/${pkg.pageId}/files/`;
    const rewrite = <T extends { url: string }>(m: Record<string, T>, dir: FileDir): Record<string, T> =>
      Object.fromEntries(
        Object.entries(m).map(([id, entry]) => [id, isSafeFileRef(entry.url, dir) ? { ...entry, url: prefix + entry.url } : entry]),
      );
    const rewriteNarration = (m: NonNullable<ExperiencePackage['narration']>) => rewrite(m, 'narration');
    const title = titleOf(pkg.bookId, pkg.title);
    return {
      ...pkg,
      ...(title ? { title } : {}),
      assets: rewrite(pkg.assets, 'assets'),
      sounds: rewrite(pkg.sounds, 'sounds'),
      ...(pkg.narration ? { narration: rewriteNarration(pkg.narration) } : {}),
      ...(pkg.pronunciations ? { pronunciations: rewrite(pkg.pronunciations, 'pronunciations') } : {}),
      ...(pkg.characters
        ? {
            characters: pkg.characters.map((c) => ({
              ...c,
              greeting: isSafeFileRef(c.greeting.audioPath, 'characters') ? { ...c.greeting, audioPath: prefix + c.greeting.audioPath } : c.greeting,
              fallback: isSafeFileRef(c.fallback.audioPath, 'characters') ? { ...c.fallback, audioPath: prefix + c.fallback.audioPath } : c.fallback,
            })),
          }
        : {}),
      ...(pkg.discoveries
        ? { discoveries: { assets: rewrite(pkg.discoveries.assets, 'assets'), sounds: rewrite(pkg.discoveries.sounds, 'sounds') } }
        : {}),
    };
  }

  async function serveFile(
    req: IncomingMessage,
    res: ServerResponse,
    bookId: string,
    pageId: string,
    dir: FileDir,
    rawName: string,
    head: boolean,
  ): Promise<void> {
    const name = decodeFileName(rawName);
    const ref = `${dir}/${name}`;
    if (!isSafeFileRef(ref, dir)) throw new HttpError(400, 'INVALID_FILE_NAME');

    const loaded = await loadPackage(bookId, pageId);
    if (!loaded) throw notFound();
    // The allowlist is the story manifest plus the discovery manifest of the same kind.
    const disc = loaded.pkg.discoveries;
    const manifests: Record<string, { url: string; sha256?: string }>[] =
      dir === 'assets'
        ? [loaded.pkg.assets, ...(disc ? [disc.assets] : [])]
        : dir === 'narration'
          ? [loaded.pkg.narration ?? {}]
          : dir === 'pronunciations'
            ? [loaded.pkg.pronunciations ?? {}]
          : dir === 'characters'
            ? // Character greeting and fallback audio (Talk to the Story).
              [Object.fromEntries((loaded.pkg.characters ?? []).flatMap((c) => [c.greeting, c.fallback]).map((a, i) => [String(i), { url: a.audioPath }]))]
            : [loaded.pkg.sounds, ...(disc ? [disc.sounds] : [])];
    const entry = manifests.flatMap((m) => Object.values(m)).find((e) => e.url === ref);
    if (!entry) throw notFound();

    let fileReal: string;
    let size: number;
    let mtimeMs: number;
    try {
      fileReal = await realpath(`${loaded.dir}${sep}${dir}${sep}${name}`);
      if (!fileReal.startsWith(loaded.dir + sep)) throw notFound();
      const st = await stat(fileReal);
      if (!st.isFile()) throw notFound();
      size = st.size;
      mtimeMs = st.mtimeMs;
    } catch (e) {
      throw e instanceof HttpError ? e : notFound();
    }

    // Narration entries carry no hash in the manifest; the size and mtime identify the file.
    const etag = entry.sha256 ? `"${entry.sha256}"` : `"${size.toString(16)}-${Math.floor(mtimeMs).toString(16)}"`;
    const headers: Record<string, string | number> = {
      'Content-Type': CONTENT_TYPES[extname(name).toLowerCase()] ?? 'application/octet-stream',
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-cache',
      ETag: etag,
    };

    if (etagMatches(req.headers['if-none-match'], etag)) {
      res.writeHead(304, headers);
      res.end();
      return;
    }

    const ifRange = req.headers['if-range'];
    const honorRange = ifRange === undefined || ifRange === etag;
    const range = honorRange ? parseRange(req.headers.range, size) : null;

    if (range) {
      res.writeHead(206, {
        ...headers,
        'Content-Range': `bytes ${range.start}-${range.end}/${size}`,
        'Content-Length': range.end - range.start + 1,
      });
    } else {
      res.writeHead(200, { ...headers, 'Content-Length': size });
    }
    if (head || size === 0) {
      res.end();
      return;
    }
    const stream = createReadStream(fileReal, range ? { start: range.start, end: range.end } : undefined);
    pipeline(stream, res, () => {
      if (!res.writableEnded) res.destroy();
    });
  }

  /** GET /:book/:page/cover: the cached cover image of the book (a fixed file name, no client-supplied path). */
  async function serveCover(req: IncomingMessage, res: ServerResponse, bookId: string, head: boolean): Promise<void> {
    const paths = bookPaths(options.root, bookId);
    if (coverVersion(paths) === undefined) throw notFound();
    let fileReal: string;
    let st: Awaited<ReturnType<typeof stat>>;
    try {
      const dirReal = await realpath(paths.book);
      fileReal = await realpath(coverImageFile(paths));
      if (!fileReal.startsWith(dirReal + sep)) throw notFound();
      st = await stat(fileReal);
      if (!st.isFile()) throw notFound();
    } catch (e) {
      throw e instanceof HttpError ? e : notFound();
    }
    const etag = `"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`;
    const headers = { 'Content-Type': 'image/webp', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff', ETag: etag };
    if (etagMatches(req.headers['if-none-match'], etag)) {
      res.writeHead(304, headers);
      res.end();
      return;
    }
    res.writeHead(200, { ...headers, 'Content-Length': st.size });
    if (head) {
      res.end();
      return;
    }
    pipeline(createReadStream(fileReal), res, () => {
      if (!res.writableEnded) res.destroy();
    });
  }
  return async (req, res, next) => {
    const url = req.url ?? '/';
    const rawPath = url.split(/[?#]/, 1)[0] ?? '';
    if (rawPath !== basePath && !rawPath.startsWith(`${basePath}/`)) {
      if (next) next();
      else sendError(res, notFound(), req.method === 'HEAD');
      return;
    }

    const head = req.method === 'HEAD';
    try {
      if (req.method !== 'GET' && !head) throw new HttpError(405, 'METHOD_NOT_ALLOWED', { Allow: 'GET, HEAD' });

      const segments = rawPath.slice(basePath.length).split('/').slice(1);
      if (segments.length > 0 && segments[segments.length - 1] === '') segments.pop();
      const [bookId, pageId, files, dir, rawName, ...rest] = segments;

      if (segments.length === 0) {
        sendJson(res, 200, await listPackages(), head);
        return;
      }
      if (!isSafeId(bookId) || (pageId !== undefined && !isSafeId(pageId))) throw new HttpError(400, 'INVALID_ID');
      if (pageId === undefined) throw notFound();

      if (segments.length === 2) {
        const loaded = await loadPackage(bookId, pageId);
        if (!loaded) throw notFound();
        sendJson(res, 200, resolvePackage(loaded.pkg), head);
        return;
      }
      if (files === 'cover' && segments.length === 3) {
        if (!(await loadPackage(bookId, pageId))) throw notFound();
        await serveCover(req, res, bookId, head);
        return;
      }
      if (files === 'files' && (dir === 'assets' || dir === 'sounds' || dir === 'narration' || dir === 'characters' || dir === 'pronunciations') && rawName !== undefined) {
        // Extra segments stay in the name so that a literal "/" or ".." is rejected with 400, not routed away.
        await serveFile(req, res, bookId, pageId, dir, [rawName, ...rest].join('/'), head);
        return;
      }
      throw notFound();
    } catch (err) {
      sendError(res, err instanceof HttpError ? err : new HttpError(500, 'INTERNAL_ERROR'), head);
    }
  };
}
