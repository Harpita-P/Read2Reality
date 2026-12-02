// Story and upload handlers for the Companion. One framework-free `(req, res, next)` handler, in the
// style of `createExperienceHandler`; the API server mounts it (Task 3) and adds auth before it.
//
// Route patterns (default `basePath` `/api/stories`; `:book` and `:page` are lowercase kebab-case ids):
//   GET    /api/stories/:book/:page          stored story text, sentences, visualContext, hasImage, draft
//   POST   /api/stories/:book/:page/image    raw JPEG/PNG/WebP body with a matching Content-Type;
//                                            <= 8 MB image, <= 12 MB request; EXIF/metadata stripped;
//                                            stored as pages/<page>/source.<ext>
//   DELETE /api/stories/:book/:page/image    removes the source image and the page draft
//   POST   /api/stories/:book/:page/text     JSON { sentences: string[] | text: string, title? };
//                                            stored through `recordStory`; never calls the PageReader
//   PUT    /api/stories/:book/:page/context  JSON { entries: VisualContextEntry[] }; stored as
//                                            pages/<page>/visualContext.json (empty list removes it)
// Errors are `{ error: { code, message } }`. Image bytes are never logged.
import { readFileSync, rmSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { join } from 'node:path';
import { segmentStory } from '@wonderpages/generation-engine';
import type { PageReadResult, VisualContext } from '@wonderpages/shared';
import { recordStory } from '../generation/page';
import { assertId, bookPaths, GenerationError } from '../generation/paths';
import { HttpError, pathOf, readBody, readJsonBody, sendError, sendJson } from './http';
import { ImageError, MAX_REQUEST_BYTES, prepareImage } from './image';
import { CONTEXT_BODY_MAX_BYTES, TEXT_INPUT_LIMITS, cleanStoryInput, cleanVisualContext } from './input';
import { deleteSourceImage, findSourceImage, openPageDir, readJsonIfExists, storeSourceImage, writeJsonFile } from './store';

export const STORIES_BASE = '/api/stories';

export interface StoriesHandlerOptions {
  /** Repository root; state lives in `<root>/.generation/<book>/pages/<page>/`. */
  root: string;
  /** URL prefix, default `/api/stories`. */
  basePath?: string;
}

export type StoriesHandler = (req: IncomingMessage, res: ServerResponse, next?: () => void) => Promise<void>;

const ALLOW: Record<string, string> = { '': 'GET', image: 'POST, DELETE', text: 'POST', context: 'PUT' };

export function createStoriesHandler(options: StoriesHandlerOptions): StoriesHandler {
  const root = options.root;
  const basePath = (options.basePath ?? STORIES_BASE).replace(/\/+$/, '');

  function get(bookId: string, pageId: string, res: ServerResponse): void {
    const page = openPageDir(root, bookId, pageId, false);
    const story = page ? readText(page.files.story) : undefined;
    const image = findSourceImage(root, bookId, pageId);
    sendJson(res, 200, {
      bookId,
      pageId,
      story: story ?? null,
      sentences: story ? segmentStory(story).map((s) => s.text) : [],
      title: (page && readJsonIfExists<{ title?: string }>(joinMeta(page.dir))?.title) || null,
      visualContext: page ? (readJsonIfExists<VisualContext>(page.files.visualContext) ?? null) : null,
      hasImage: image !== undefined,
      imageType: image?.type ?? null,
      draft: page ? (readJsonIfExists<PageReadResult>(page.files.pageDraft) ?? null) : null,
    });
  }

  async function postImage(req: IncomingMessage, res: ServerResponse, bookId: string, pageId: string): Promise<void> {
    const body = await readBody(req, MAX_REQUEST_BYTES);
    const image = prepareImage(body, String(req.headers['content-type'] ?? ''));
    storeSourceImage(root, bookId, pageId, image.type, image.bytes);
    sendJson(res, 200, { stored: true, imageType: image.type, bytes: image.bytes.length });
  }

  async function postText(req: IncomingMessage, res: ServerResponse, bookId: string, pageId: string): Promise<void> {
    const story = cleanStoryInput(await readJsonBody(req, TEXT_INPUT_LIMITS.maxBodyBytes));
    const page = openPageDir(root, bookId, pageId)!;
    recordStory(bookPaths(root, bookId), pageId, story.text);
    if (story.title) writeJsonFile(joinMeta(page.dir), { title: story.title });
    // Text input bypasses the PageReader: a stale draft from an earlier image would mislead the Review screen.
    rmSync(page.files.pageDraft, { force: true });
    sendJson(res, 200, { stored: true, sentences: story.sentences, ...(story.title ? { title: story.title } : {}) });
  }

  async function putContext(req: IncomingMessage, res: ServerResponse, bookId: string, pageId: string): Promise<void> {
    const context = cleanVisualContext(await readJsonBody(req, CONTEXT_BODY_MAX_BYTES));
    const page = openPageDir(root, bookId, pageId)!;
    // No entries means no visualContext.json: the pipeline then behaves exactly as before.
    if (context.entries.length === 0) rmSync(page.files.visualContext, { force: true });
    else writeJsonFile(page.files.visualContext, context);
    sendJson(res, 200, { stored: context.entries.length > 0, visualContext: context });
  }

  return async (req, res, next) => {
    const path = pathOf(req);
    if (path !== basePath && !path.startsWith(`${basePath}/`)) {
      if (next) next();
      else sendError(res, 404, 'NOT_FOUND', 'Not found.');
      return;
    }
    try {
      const segments = path.slice(basePath.length).split('/').filter(Boolean);
      const [bookId, pageId, action = '', ...rest] = segments;
      if (!bookId || !pageId || rest.length > 0 || !(action in ALLOW)) throw new HttpError(404, 'NOT_FOUND', 'Not found.');
      assertId('book', bookId);
      assertId('page', pageId);
      const method = req.method ?? 'GET';
      const allowed = ALLOW[action]!.split(', ');
      if (!allowed.includes(method === 'HEAD' ? 'GET' : method)) {
        throw new HttpError(405, 'METHOD_NOT_ALLOWED', `Allowed: ${ALLOW[action]}.`, { Allow: ALLOW[action]! });
      }
      if (action === '') return get(bookId, pageId, res);
      if (action === 'image' && method === 'POST') return await postImage(req, res, bookId, pageId);
      if (action === 'image') return sendJson(res, 200, { deleted: deleteSourceImage(root, bookId, pageId) });
      if (action === 'text') return await postText(req, res, bookId, pageId);
      return await putContext(req, res, bookId, pageId);
    } catch (e) {
      if (e instanceof HttpError) return sendError(res, e.status, e.code, e.message, e.headers);
      if (e instanceof ImageError) {
        const status = e.code === 'IMAGE_TOO_LARGE' ? 413 : e.code === 'UNSUPPORTED_IMAGE_TYPE' ? 415 : 400;
        return sendError(res, status, e.code, e.message);
      }
      if (e instanceof GenerationError) {
        return sendError(res, 400, e.code, e.message);
      }
      return sendError(res, 500, 'INTERNAL_ERROR', 'Something went wrong.');
    }
  };
}

const readText = (file: string): string | undefined => {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return undefined;
  }
};
const joinMeta = (dir: string): string => join(dir, 'meta.json');
