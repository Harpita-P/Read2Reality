// On-disk page state for the stories and page-reader handlers, with realpath containment: every
// file lives under `<root>/.generation/<book>/pages/<page>/`, and ids are validated by `assertId`.
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { bookPaths, GenerationError } from '../generation/paths';
import { pageFiles } from '../generation/page';
import { IMAGE_EXTENSIONS, type ImageType } from './image';

const EXTENSIONS = ['jpg', 'png', 'webp'] as const;
const TYPE_BY_EXTENSION: Record<(typeof EXTENSIONS)[number], ImageType> = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };

export interface PageDir {
  /** Real path of the page directory (created if missing). */
  dir: string;
  files: ReturnType<typeof pageFiles>;
}

/** Validates both ids, creates the page directory and verifies it resolves inside `.generation`. */
export function openPageDir(root: string, bookId: string, pageId: string, create = true): PageDir | undefined {
  const paths = bookPaths(root, bookId); // assertId on the book
  const dir = paths.page(pageId); // assertId on the page
  if (!existsSync(dir)) {
    if (!create) return undefined;
    mkdirSync(dir, { recursive: true });
  }
  const base = realpathSync(join(paths.root, '.generation'));
  const real = realpathSync(dir);
  if (!real.startsWith(base + sep)) throw new GenerationError('INVALID_PATH', 'The page folder is outside the generation folder.');
  return { dir: real, files: pageFiles(paths, pageId) };
}

/** The stored source image of a page, if any (a regular file inside the page directory). */
export function findSourceImage(root: string, bookId: string, pageId: string): { file: string; type: ImageType } | undefined {
  const page = openPageDir(root, bookId, pageId, false);
  if (!page) return undefined;
  for (const ext of EXTENSIONS) {
    const file = join(page.dir, `source.${ext}`);
    try {
      const real = realpathSync(file);
      if (real.startsWith(page.dir + sep) && statSync(real).isFile()) return { file: real, type: TYPE_BY_EXTENSION[ext] };
    } catch {
      /* not present */
    }
  }
  return undefined;
}

/** Atomically stores the image as `source.<ext>`, replacing any earlier source image. */
export function storeSourceImage(root: string, bookId: string, pageId: string, type: ImageType, bytes: Uint8Array): void {
  const page = openPageDir(root, bookId, pageId)!;
  const ext = IMAGE_EXTENSIONS[type];
  const tmp = join(page.dir, `source.${ext}.tmp`);
  writeFileSync(tmp, bytes, { mode: 0o600 });
  for (const e of EXTENSIONS) if (e !== ext) rmSync(join(page.dir, `source.${e}`), { force: true });
  renameSync(tmp, join(page.dir, `source.${ext}`));
}

/** Removes the source image and the page draft derived from it. Returns whether an image existed. */
export function deleteSourceImage(root: string, bookId: string, pageId: string): boolean {
  const page = openPageDir(root, bookId, pageId, false);
  if (!page) return false;
  let existed = false;
  for (const ext of EXTENSIONS) {
    const f = join(page.dir, `source.${ext}`);
    if (existsSync(f)) existed = true;
    rmSync(f, { force: true });
  }
  rmSync(page.files.pageDraft, { force: true });
  return existed;
}

export function readJsonIfExists<T>(file: string): T | undefined {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T;
  } catch {
    return undefined;
  }
}

export function writeJsonFile(file: string, data: unknown): void {
  writeFileSync(file, JSON.stringify(data, null, 2) + '\n');
}
