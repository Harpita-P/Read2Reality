import type { ExperienceListEntry } from '../experience/ExperienceClient';
/** Newest first by `generatedAt` (entries without a time go last), then by ids for a stable order. */
export function sortNewestFirst(entries: readonly ExperienceListEntry[]): ExperienceListEntry[] {
  return [...entries].sort((a, b) => {
    const ta = a.generatedAt ?? '';
    const tb = b.generatedAt ?? '';
    if (ta !== tb) return ta < tb ? 1 : -1;
    return `${a.bookId}/${a.pageId}`.localeCompare(`${b.bookId}/${b.pageId}`);
  });
}
