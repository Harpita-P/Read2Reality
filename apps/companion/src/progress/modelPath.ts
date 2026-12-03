// Pure word -> model lookup (same logic family as the flashcards).
import { logicalPath } from '../ready/summary';
import type { FlashcardPackage } from './flashcards';

/** Logical model path for a vocabulary word, or undefined when the word has no generated model (procedural or absent). */
export function modelPathForWord(pkg: FlashcardPackage, word: string): string | undefined {
  const { plan } = pkg;
  const acts = plan.sentences.flatMap((s) => s.activities);
  const wb = acts.find((a) => a.category === 'word-building' && a.letterSequence.letters.toLowerCase() === word);
  const slug = wb && wb.category === 'word-building' ? wb.entitySlug ?? word : word;
  const req = plan.assetRequirements.find((r) => r.entitySlugs.includes(slug)) ?? plan.assetRequirements.find((r) => r.entitySlugs.includes(word));
  const url = req ? pkg.assets[req.assetId]?.url : undefined;
  return url ? logicalPath(url, pkg.bookId, pkg.pageId) : undefined;
}
