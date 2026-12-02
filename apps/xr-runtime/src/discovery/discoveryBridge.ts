// discoveryBridge: stores the session's DiscoveryEvents. Same pattern as the activity results: kept in
// memory, written to localStorage after every event under `wonderpages.discovery.<book>.<page>`, and
// exposed on `window.__wonderpages.discovery`. Unlike activity results (latest session only) events
// accumulate across sessions so a parent can see engagement over time; the list is capped.
import type { DiscoveryEvent } from '@wonderpages/shared';
import type { StorageLike } from '@wonderpages/xr-behaviors';

export const DISCOVERY_STORAGE_PREFIX = 'wonderpages.discovery.';
export const MAX_STORED_DISCOVERY_EVENTS = 300;

export interface DiscoveryBridge {
  /** Appends an event and writes the list. Never throws. */
  record(event: DiscoveryEvent): void;
  /** Every event, stored ones first. A copy. */
  events(): DiscoveryEvent[];
}

function browserStorage(): StorageLike | undefined {
  try {
    return typeof localStorage === 'undefined' ? undefined : localStorage;
  } catch {
    return undefined; // storage can throw when blocked by privacy settings
  }
}

const isEvent = (v: unknown): v is DiscoveryEvent => {
  const e = v as Partial<DiscoveryEvent> | null;
  return (
    typeof e === 'object' &&
    e !== null &&
    typeof e.discoveryId === 'string' &&
    typeof e.word === 'string' &&
    typeof e.sentenceId === 'string' &&
    (e.type === 'opened' || e.type === 'interacted' || e.type === 'exited') &&
    typeof e.at === 'string'
  );
};

export function createDiscoveryBridge(options: { bookId: string; pageId: string; storage?: StorageLike }): DiscoveryBridge {
  const storage = options.storage ?? browserStorage();
  const key = `${DISCOVERY_STORAGE_PREFIX}${options.bookId}.${options.pageId}`;
  let list: DiscoveryEvent[] = [];
  try {
    const raw = storage?.getItem(key);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    if (Array.isArray(parsed)) list = parsed.filter(isEvent).slice(-MAX_STORED_DISCOVERY_EVENTS);
  } catch {
    list = []; // a corrupt stored list is discarded
  }
  return {
    record(event) {
      list.push(event);
      if (list.length > MAX_STORED_DISCOVERY_EVENTS) list = list.slice(-MAX_STORED_DISCOVERY_EVENTS);
      try {
        storage?.setItem(key, JSON.stringify(list));
      } catch (err) {
        console.warn('[WonderPages] could not store discovery events:', err instanceof Error ? err.message : String(err));
      }
    },
    events: () => [...list],
  };
}
