// PATCH /api/experiences/:book/:page/meta  body { title }   (Bearer, Origin/Host: any mutating route)
// Lets a parent add or edit the book title of an existing experience without regenerating anything. The title
// is stored in `.generation/<book>/meta.json` and merged when experiences are listed or served.
import { existsSync } from 'node:fs';
import { BOOK_TITLE_FALLBACK, cleanBookTitle } from '@wonderpages/shared';
import { isSafeId } from '@wonderpages/xr-behaviors';
import { writeBookTitle } from '../generation/bookMeta';
import { bookPaths } from '../generation/paths';
import { ApiError, sendJson, type Router } from '../server/router';
export function registerExperienceMetaRoutes(router: Router, root: string): void {
  router.add('PATCH', '/api/experiences/:book/:page/meta', async (c) => {
    const { book, page } = c.params as { book: string; page: string };
    if (!isSafeId(book) || !isSafeId(page)) throw new ApiError(400, 'INVALID_ID', 'Invalid book or page id.');
    if (!existsSync(`${bookPaths(root, book).experience(page)}/experience.json`)) throw new ApiError(404, 'NOT_FOUND', 'Not found.');
    const body = await c.json<{ title?: unknown }>();
    if (body === null || typeof body !== 'object' || Array.isArray(body) || !('title' in body)) throw new ApiError(400, 'INVALID_REQUEST', 'A title is required (it may be empty to clear it).');
    let title: string | undefined;
    try {
      cleanBookTitle(body.title); // validate first so nothing is written for an invalid title
      title = writeBookTitle(bookPaths(root, book), body.title);
    } catch (e) {
      throw new ApiError(400, 'INVALID_TITLE', e instanceof Error ? e.message : 'Invalid title.');
    }
    sendJson(c.res, 200, { bookId: book, pageId: page, title: title ?? BOOK_TITLE_FALLBACK, hasTitle: title !== undefined });
  });
}
