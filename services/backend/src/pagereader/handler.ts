// Page-reader handler. One framework-free `(req, res, next)` handler; the API server mounts it (Task 3)
// behind its auth. Route patterns (default `basePath` `/api/page-reader`):
//   GET  /api/page-reader/status   -> { configured: boolean, model: string }   (never calls the provider)
//   POST /api/page-reader/read     JSON { bookId, pageId }: reads the stored source image of that page,
//                                  validates the result, stores pages/<page>/pagedraft.json and returns
//                                  { result, model }. 503 PAGE_READER_UNAVAILABLE when no key is configured.
// Errors are `{ error: { code, message } }` and are scrubbed of the key; the uploaded image is kept so
// the parent can retry or switch to text input.
import { readFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { readEnvValue, scrub } from '../generation/env';
import { assertId, GenerationError } from '../generation/paths';
import { HttpError, pathOf, readJsonBody, sendError, sendJson } from '../stories/http';
import { findSourceImage, openPageDir, writeJsonFile } from '../stories/store';
import { GEMINI_KEY, GeminiPageReader, isPageReaderConfigured, resolvePageReaderModel, type FetchLike } from './gemini';
import { PageReaderError, type PageReader } from './types';
import { validatePageRead } from './validate';
import { join } from 'node:path';

export const PAGE_READER_BASE = '/api/page-reader';
export type PageReaderHandler = (req: IncomingMessage, res: ServerResponse, next?: () => void) => Promise<void>;

export interface PageReaderHandlerOptions {
  root: string;
  basePath?: string;
  /** Replaces the Gemini reader (tests, other providers). */
  reader?: PageReader;
  /** Injected into the default Gemini reader. */
  fetch?: FetchLike;
  /** Overrides `PAGE_READER_MODEL`. */
  model?: string;
}

const READ_BODY_MAX_BYTES = 1024;

export function createPageReaderHandler(options: PageReaderHandlerOptions): PageReaderHandler {
  const root = options.root;
  const basePath = (options.basePath ?? PAGE_READER_BASE).replace(/\/+$/, '');
  const secrets = (): string[] => {
    const k = process.env[GEMINI_KEY] || readEnvValue(join(root, '.env'), GEMINI_KEY);
    return k ? [k] : [];
  };
  const reader = (): PageReader =>
    options.reader ?? new GeminiPageReader({ root, ...(options.model ? { model: options.model } : {}), ...(options.fetch ? { fetch: options.fetch } : {}) });

  async function read(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const body = await readJsonBody(req, READ_BODY_MAX_BYTES);
    if (typeof body.bookId !== 'string' || typeof body.pageId !== 'string') throw new HttpError(400, 'INVALID_REQUEST', 'Send bookId and pageId.');
    const bookId = assertId('book', body.bookId);
    const pageId = assertId('page', body.pageId);
    if (!options.reader && !isPageReaderConfigured(root)) {
      throw new HttpError(503, 'PAGE_READER_UNAVAILABLE', 'Page reading is not set up yet. You can type the text instead.');
    }
    const image = findSourceImage(root, bookId, pageId);
    if (!image) throw new HttpError(404, 'NO_SOURCE_IMAGE', 'Upload a page image first.');
    const r = reader();
    const raw = await r.read({ bytes: readFileSync(image.file), mimeType: image.type });
    const v = validatePageRead(raw);
    if (!v.ok) {
      sendJson(res, 422, { error: { code: 'PAGE_READ_REJECTED', message: 'The page could not be used as read.', issues: v.issues } });
      return;
    }
    const page = openPageDir(root, bookId, pageId)!;
    writeJsonFile(page.files.pageDraft, v.result);
    sendJson(res, 200, { result: v.result, model: r.model });
  }

  return async (req, res, next) => {
    const path = pathOf(req);
    if (path !== basePath && !path.startsWith(`${basePath}/`)) {
      if (next) next();
      else sendError(res, 404, 'NOT_FOUND', 'Not found.');
      return;
    }
    try {
      const tail = path.slice(basePath.length).replace(/\/+$/, '');
      if (tail === '/status') {
        if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'METHOD_NOT_ALLOWED', 'Only GET is supported.', { Allow: 'GET' });
        let model: string;
        try {
          model = options.reader?.model ?? resolvePageReaderModel(root, options.model);
        } catch {
          model = 'invalid';
        }
        return sendJson(res, 200, { configured: options.reader ? true : isPageReaderConfigured(root), model });
      }
      if (tail === '/read') {
        if (req.method !== 'POST') throw new HttpError(405, 'METHOD_NOT_ALLOWED', 'Only POST is supported.', { Allow: 'POST' });
        return await read(req, res);
      }
      throw new HttpError(404, 'NOT_FOUND', 'Not found.');
    } catch (e) {
      if (e instanceof HttpError) return sendError(res, e.status, e.code, e.message, e.headers);
      if (e instanceof PageReaderError) {
        const status = e.code === 'PAGE_READER_UNAVAILABLE' ? 503 : e.code === 'PAGE_READER_TIMEOUT' ? 504 : e.transient ? 503 : 502;
        return sendError(res, status, e.code, scrub(e.message, secrets()), e.transient ? { 'Retry-After': '5' } : {});
      }
      if (e instanceof GenerationError) return sendError(res, 400, e.code, scrub(e.message, secrets()));
      return sendError(res, 500, 'INTERNAL_ERROR', 'Something went wrong.');
    }
  };
}
