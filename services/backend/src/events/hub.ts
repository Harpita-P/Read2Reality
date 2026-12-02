// JobEventHub: one store + normalizer per job, a poller that runs only while a job is running, and the SSE route.
//
//   GET /api/jobs/:id/events   text/event-stream (Bearer, or ?token= since EventSource cannot set headers)
//     - `Last-Event-ID` header (or ?lastEventId=) resumes after that id; history comes from events.jsonl
//     - each message is `id: <n>\ndata: <JobEvent json>\n\n` (unnamed event: use onmessage; the payload has `type`)
//     - `: hb` comment every 15 s; `retry: 3000` once; the stream stays open until the client disconnects
import { join } from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { JobActivity, JobEvent } from '@wonderpages/shared';
import type { JobManager } from '../jobs/manager';
import { RUNNING, type JobState } from '../jobs/types';
import type { Router } from '../server/router';
import { EventNormalizer } from './normalizer';
import { JobEventStore } from './store';

export interface HubOptions {
  root: string;
  jobs: JobManager;
  /** Crew home override (tests). */
  crewHome?: string;
  /** Poll interval while a job runs (default 500 ms). 0 disables the timer (tests call `sync`). */
  pollMs?: number;
  heartbeatMs?: number;
}

interface Entry {
  store: JobEventStore;
  normalizer: EventNormalizer;
}

export class JobEventHub {
  private entries = new Map<string, Entry>();
  private watched = new Set<string>();
  private timer?: NodeJS.Timeout;
  readonly heartbeatMs: number;
  private pollMs: number;

  constructor(private o: HubOptions) {
    this.pollMs = o.pollMs ?? 500;
    this.heartbeatMs = o.heartbeatMs ?? 15_000;
    o.jobs.onChange((job) => this.onJobChange(job));
  }

  private entry(id: string): Entry {
    let e = this.entries.get(id);
    if (!e) {
      const store = new JobEventStore(join(this.o.jobs.jobsDir, id));
      e = { store, normalizer: new EventNormalizer({ root: this.o.root, store, ...(this.o.crewHome ? { crewHome: this.o.crewHome } : {}) }) };
      this.entries.set(id, e);
    }
    return e;
  }
  store(id: string): JobEventStore {
    return this.entry(id).store;
  }

  /** One normalizer pass over every source of the job. */
  sync(id: string): void {
    this.syncJob(this.o.jobs.load(id));
  }
  private syncJob(job: JobState): void {
    this.entry(job.id).normalizer.tick(job);
  }
  activity(id: string): JobActivity {
    return this.entry(id).normalizer.activity();
  }

  /** Called after every persisted job change: tick now, and keep polling while the job runs. */
  onJobChange(job: JobState): void {
    this.syncJob(job);
    if (RUNNING.includes(job.status)) this.watch(job.id);
  }

  /** After an API restart: pick up the jobs that are still running. */
  resume(): void {
    for (const j of this.o.jobs.list()) if (RUNNING.includes(j.status)) this.watch(j.id);
  }

  private watch(id: string): void {
    this.watched.add(id);
    if (!this.timer && this.pollMs > 0) {
      this.timer = setInterval(() => this.poll(), this.pollMs);
      this.timer.unref();
    }
  }
  /** One timer pass; a job leaves the watch list after its final tick, and the timer stops when none is left (no idle polling). */
  poll(): void {
    for (const id of [...this.watched]) {
      try {
        const job = this.o.jobs.load(id);
        this.syncJob(job);
        if (!RUNNING.includes(job.status)) this.watched.delete(id);
      } catch {
        this.watched.delete(id);
      }
    }
    if (this.watched.size === 0 && this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }
  get polling(): boolean {
    return this.timer !== undefined;
  }
  close(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }
}

const lastEventId = (req: IncomingMessage, url: URL): number => {
  const raw = req.headers['last-event-id'] ?? url.searchParams.get('lastEventId') ?? '';
  const n = Number(Array.isArray(raw) ? raw[0] : raw);
  return Number.isInteger(n) && n > 0 ? n : 0;
};

export const sseFrame = (e: JobEvent): string => `id: ${e.id}\ndata: ${JSON.stringify(e)}\n\n`;

/** Streams stored events to `res` after `after`, then live ones; returns the cleanup. */
export function streamEvents(hub: JobEventHub, id: string, req: IncomingMessage, res: ServerResponse, after: number): () => void {
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.write('retry: 3000\n\n');
  const store = hub.store(id);
  let sent = after;
  const send = (e: JobEvent) => {
    if (e.id <= sent) return;
    sent = e.id;
    res.write(sseFrame(e));
  };
  const unsub = store.subscribe(send); // before replay, so nothing slips between history and live
  for (const e of store.since(after)) send(e);
  const hb = setInterval(() => res.write(': hb\n\n'), hub.heartbeatMs);
  let done = false;
  const cleanup = () => {
    if (done) return;
    done = true;
    clearInterval(hb);
    unsub();
  };
  res.on('close', cleanup);
  req.on('error', cleanup);
  return cleanup;
}

export function registerEventRoutes(router: Router, hub: JobEventHub, jobs: JobManager): void {
  router.get('/api/jobs/:id/events', (c) => {
    const id = c.params.id!;
    const job = jobs.load(id); // 404 before any header is written
    hub.sync(id);
    if (RUNNING.includes(job.status)) hub.onJobChange(job);
    streamEvents(hub, id, c.req, c.res, lastEventId(c.req, c.url));
  });
}
