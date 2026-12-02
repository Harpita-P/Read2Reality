// Signed, short-lived preview URLs for <img>, <audio> and <model-viewer>, which cannot send Bearer headers.
//   GET /api/previews/sign?path=<logical path>   (Bearer)  -> { url, expiresAt }
//   GET /api/previews/<token>                    (token is the credential) -> the file
// Logical paths: `experiences/<book>/<page>/<assets|sounds|narration|characters>/<file>` or
// `cache/<book>/<assets|sounds|narration>/<file>` (generation cache, for artifacts that landed before packaging) or
// `source/<book>/<page>` (the uploaded page image `.generation/<book>/pages/<page>/source.<png|jpg|webp>`).
// The path is validated when signing and again when serving; the token only names it.
import { createHmac, randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { extname, join, resolve, sep } from 'node:path';
import { pipeline } from 'node:stream';
import { isSafeFileRef, isSafeId } from '@wonderpages/xr-behaviors';
import { ApiError } from './router';
import { safeEqual } from './security';

export const PREVIEW_TTL_MS = 5 * 60_000;
const TYPES: Record<string, string> = {
  '.glb': 'model/gltf-binary',
  '.mp3': 'audio/mpeg',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
};
const FILE_DIRS = ['assets', 'sounds', 'narration', 'characters'] as const;
const SOURCE_EXTS = ['.png', '.jpg', '.webp'];

const b64 = (s: string | Buffer) => Buffer.from(s).toString('base64url');

export interface PreviewSigner {
  sign(path: string): Promise<{ token: string; expiresAt: number }>;
  /** Verifies the token and returns the resolved real file path. */
  open(token: string): Promise<{ file: string; ext: string }>;
}

export function createPreviewSigner(opts: { root: string; secret?: Buffer; now?: () => number }): PreviewSigner {
  const root = resolve(opts.root);
  const secret = opts.secret ?? randomBytes(32);
  const now = opts.now ?? Date.now;
  const mac = (payload: string) => createHmac('sha256', secret).update(payload).digest('base64url');
  const bad = () => new ApiError(400, 'INVALID_PATH', 'That path cannot be previewed.');
  const gone = () => new ApiError(404, 'NOT_FOUND', 'Not found.');

  /** Resolves a logical path to a real file inside its allowed directory; throws 400 or 404. */
  async function resolveLogical(logical: string): Promise<{ file: string; ext: string }> {
    if (logical.length > 300 || logical.includes('\0') || logical.includes('\\')) throw bad();
    const seg = logical.split('/');
    let dir: string;
    let candidates: string[];
    if (seg[0] === 'experiences' && seg.length === 5) {
      const [, book, page, sub, name] = seg as [string, string, string, string, string];
      if (!isSafeId(book) || !isSafeId(page) || !(FILE_DIRS as readonly string[]).includes(sub)) throw bad();
      if (!isSafeFileRef(`${sub}/${name}`, sub as (typeof FILE_DIRS)[number])) throw bad();
      dir = join(root, 'experiences', book, page);
      candidates = [join(dir, sub, name)];
    } else if (seg[0] === 'cache' && seg.length === 4) {
      // Mid-run artifacts: `.generation/<book>/cache/<assets|sounds|narration>/<file>` (before packaging).
      const [, book, sub, name] = seg as [string, string, string, string];
      if (!isSafeId(book) || !['assets', 'sounds', 'narration'].includes(sub) || !isSafeFileRef(`${sub}/${name}`, sub as 'assets' | 'sounds' | 'narration')) throw bad();
      dir = join(root, '.generation', book, 'cache');
      candidates = [join(dir, sub, name)];
    } else if (seg[0] === 'source' && seg.length === 3) {
      const [, book, page] = seg as [string, string, string];
      if (!isSafeId(book) || !isSafeId(page)) throw bad();
      dir = join(root, '.generation', book, 'pages', page);
      candidates = SOURCE_EXTS.map((e) => join(dir, `source${e}`));
    } else throw bad();
    const ext = extname(candidates[0]!).toLowerCase();
    if (!TYPES[ext] || !candidates.every((c) => TYPES[extname(c).toLowerCase()])) throw bad();
    let dirReal: string;
    try {
      dirReal = await realpath(dir);
    } catch {
      throw gone();
    }
    for (const c of candidates) {
      try {
        const file = await realpath(c);
        if (!file.startsWith(dirReal + sep)) throw gone();
        if (!(await stat(file)).isFile()) continue;
        return { file, ext: extname(file).toLowerCase() };
      } catch (e) {
        if (e instanceof ApiError) throw e;
      }
    }
    throw gone();
  }

  return {
    async sign(path) {
      await resolveLogical(path);
      const expiresAt = now() + PREVIEW_TTL_MS;
      const payload = b64(JSON.stringify({ p: path, e: expiresAt }));
      return { token: `${payload}.${mac(payload)}`, expiresAt };
    },
    async open(token) {
      const [payload, sig, extra] = token.split('.');
      if (!payload || !sig || extra !== undefined || !safeEqual(sig, mac(payload))) throw new ApiError(403, 'INVALID_PREVIEW', 'This preview link is not valid.');
      let claim: { p?: unknown; e?: unknown };
      try {
        claim = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
      } catch {
        throw new ApiError(403, 'INVALID_PREVIEW', 'This preview link is not valid.');
      }
      if (typeof claim.p !== 'string' || typeof claim.e !== 'number') throw new ApiError(403, 'INVALID_PREVIEW', 'This preview link is not valid.');
      if (claim.e <= now()) throw new ApiError(403, 'PREVIEW_EXPIRED', 'This preview link has expired.');
      return resolveLogical(claim.p);
    },
  };
}

/** Streams the file with single-range support and `no-store`. */
export async function sendPreviewFile(req: IncomingMessage, res: ServerResponse, file: string, ext: string): Promise<void> {
  const size = (await stat(file)).size;
  const headers: Record<string, string | number> = {
    'Content-Type': TYPES[ext] ?? 'application/octet-stream',
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  };
  let range: { start: number; end: number } | undefined;
  const m = /^bytes=(\d*)-(\d*)$/.exec((req.headers.range ?? '').trim());
  if (m && (m[1] || m[2])) {
    const start = m[1] === '' ? Math.max(0, size - Number(m[2])) : Number(m[1]);
    const end = m[1] === '' || m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1);
    if (!(start <= end && start < size)) {
      throw new ApiError(416, 'RANGE_NOT_SATISFIABLE', 'Requested range is not satisfiable.', { 'Content-Range': `bytes */${size}` });
    }
    range = { start, end };
  }
  if (range) res.writeHead(206, { ...headers, 'Content-Range': `bytes ${range.start}-${range.end}/${size}`, 'Content-Length': range.end - range.start + 1 });
  else res.writeHead(200, { ...headers, 'Content-Length': size });
  if (req.method === 'HEAD' || size === 0) return void res.end();
  pipeline(createReadStream(file, range), res, () => {
    if (!res.writableEnded) res.destroy();
  });
}
