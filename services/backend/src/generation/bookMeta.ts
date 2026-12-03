// Per-book metadata kept beside the generation state: the parent-given title (`meta.json`) and the cached
// cover (`cover.webp` + `cover.json`). All under `.generation/<book>/`, which is gitignored.
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanBookTitle } from '@wonderpages/shared';
import { type Paths } from './paths';
export const metaFile = (paths: Paths): string => join(paths.book, 'meta.json');
export const coverImageFile = (paths: Paths): string => join(paths.book, 'cover.webp');
export const coverInfoFile = (paths: Paths): string => join(paths.book, 'cover.json');
function writeAtomic(file: string, data: unknown): void {
  mkdirSync(join(file, '..'), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n');
  renameSync(tmp, file);
}
/** The stored title, validated again on read; undefined when none (or the file is unreadable). */
export function readBookTitle(paths: Paths): string | undefined {
  try {
    const m = JSON.parse(readFileSync(metaFile(paths), 'utf8')) as { title?: unknown };
    return cleanBookTitle(m.title);
  } catch {
    return undefined;
  }
}
/** Validates and stores the title; an empty value removes it. Throws Error (safe message) when invalid. */
export function writeBookTitle(paths: Paths, title: unknown): string | undefined {
  const clean = cleanBookTitle(title);
  writeAtomic(metaFile(paths), { ...(clean ? { title: clean } : {}), updatedAt: new Date().toISOString() });
  return clean;
}
export interface CoverInfo {
  status: 'ok' | 'failed';
  promptHash: string;
  model: string;
  pageId?: string;
  costUsd?: number;
  bytes?: number;
  width?: number;
  createdAt: string;
  /** Failure code only (never a response body or a key). */
  error?: string;
}
export function readCoverInfo(paths: Paths): CoverInfo | undefined {
  try {
    const c = JSON.parse(readFileSync(coverInfoFile(paths), 'utf8')) as CoverInfo;
    return c && (c.status === 'ok' || c.status === 'failed') && typeof c.promptHash === 'string' ? c : undefined;
  } catch {
    return undefined;
  }
}
export function writeCoverInfo(paths: Paths, info: CoverInfo): void {
  writeAtomic(coverInfoFile(paths), info);
}
/** The cached cover file's modification time (ms) when a usable cover exists. */
export function coverVersion(paths: Paths): number | undefined {
  try {
    const info = readCoverInfo(paths);
    if (info?.status !== 'ok' || !existsSync(coverImageFile(paths))) return undefined;
    return Math.floor(statSync(coverImageFile(paths)).mtimeMs);
  } catch {
    return undefined;
  }
}
