// activityBridge: owns the session's results store and publishes the console hooks. Results are
// kept in memory, written to localStorage (key `wonderpages.activities.<book>.<page>`, latest page
// session only) after every finished or skipped item, and exposed on
// `window.__wonderpages.activities`. A corrupt stored session is discarded by the store.
import type { ActivityResult } from '@wonderpages/shared';
import { createResultsStore, type ResultsStore, type StorageLike } from '@wonderpages/xr-behaviors';

export interface ActivityBridge {
  readonly store: ResultsStore;
  /** Writes the current session. Never throws. */
  save(): void;
  /** The stored session as it was when the page opened (empty when none or corrupt). */
  readonly restored: readonly ActivityResult[];
}

function browserStorage(): StorageLike | undefined {
  try {
    return typeof localStorage === 'undefined' ? undefined : localStorage;
  } catch {
    return undefined; // storage can throw when blocked by privacy settings
  }
}

export function createActivityBridge(options: { bookId: string; pageId: string; storage?: StorageLike }): ActivityBridge {
  const store = createResultsStore({ storage: options.storage ?? browserStorage() });
  const restored = store.load(options.bookId, options.pageId);
  return {
    store,
    restored,
    save() {
      store.save(options.bookId, options.pageId);
    },
  };
}
