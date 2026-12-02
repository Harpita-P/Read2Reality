// Per-job append-only event log: `.generation/_jobs/<id>/events.jsonl`, one `{ "k": dedupeKey, "e": JobEvent }`
// per line. Ids are monotonic per job and double as SSE ids. A restart reloads the log, so replaying the same
// source files (which the normalizer does from scratch) appends nothing twice.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { JobEvent, NewJobEvent } from '@wonderpages/shared';

type Listener = (e: JobEvent) => void;

export class JobEventStore {
  private events: JobEvent[] = [];
  private keys = new Set<string>();
  private listeners = new Set<Listener>();
  private last = 0;
  readonly file: string;

  constructor(
    private dir: string,
    private now: () => Date = () => new Date(),
  ) {
    this.file = join(dir, 'events.jsonl');
    if (existsSync(this.file)) {
      for (const line of readFileSync(this.file, 'utf8').split('\n')) {
        if (!line) continue;
        try {
          const { k, e } = JSON.parse(line) as { k: string; e: JobEvent };
          if (typeof k !== 'string' || typeof e?.id !== 'number') continue;
          this.keys.add(k);
          this.events.push(e);
          this.last = Math.max(this.last, e.id);
        } catch {
          /* a torn last line from a crash is skipped */
        }
      }
    }
  }

  get lastId(): number {
    return this.last;
  }

  /** Appends unless `key` was seen; returns the stored event, or undefined for a duplicate. */
  append(ev: NewJobEvent, key: string): JobEvent | undefined {
    if (this.keys.has(key)) return undefined;
    const full = { ...ev, id: this.last + 1, ts: ev.ts ?? this.now().toISOString() } as JobEvent;
    mkdirSync(this.dir, { recursive: true });
    appendFileSync(this.file, JSON.stringify({ k: key, e: full }) + '\n', { mode: 0o600 });
    this.keys.add(key);
    this.events.push(full);
    this.last = full.id;
    for (const l of this.listeners) l(full);
    return full;
  }

  /** Events with id greater than `afterId`, in order. */
  since(afterId = 0): JobEvent[] {
    return this.events.filter((e) => e.id > afterId);
  }

  subscribe(l: Listener): () => void {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }
}
