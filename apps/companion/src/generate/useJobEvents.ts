import { useEffect, useReducer, useState } from 'react';
import { UNAUTHORIZED_EVENT, jobEventsUrl } from '../api/client';
import type { JobEvent } from '../api/types';
import { initialViewModel, reduceEvent, type JobViewModel } from './viewModel';

export type Connection = 'off' | 'connecting' | 'open' | 'reconnecting';

const RECONNECT_MS = [1000, 2000, 4000, 8000];
const reducer = (vm: JobViewModel, action: { type: 'event'; e: JobEvent } | { type: 'reset' }): JobViewModel =>
  action.type === 'reset' ? initialViewModel() : reduceEvent(vm, action.e);

const isEvent = (v: unknown): v is JobEvent =>
  typeof v === 'object' && v !== null && typeof (v as JobEvent).id === 'number' && typeof (v as JobEvent).type === 'string';

/**
 * Subscribes to the job's SSE stream and folds real events into a view model. The browser resends Last-Event-ID on
 * its own reconnects; when the stream is closed outright we reopen it (the server replays and `reduceEvent` drops
 * duplicates by id). Nothing is generated locally: no events means an empty view model.
 */
export function useJobEvents(jobId: string | undefined, enabled: boolean): { vm: JobViewModel; connection: Connection } {
  const [vm, dispatch] = useReducer(reducer, undefined, initialViewModel);
  const [connection, setConnection] = useState<Connection>('off');

  useEffect(() => {
    dispatch({ type: 'reset' });
    if (!jobId || !enabled) { setConnection('off'); return; }
    let es: EventSource | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let attempt = 0;
    let stopped = false;
    const open = () => {
      setConnection(attempt === 0 ? 'connecting' : 'reconnecting');
      es = new EventSource(jobEventsUrl(jobId));
      es.onopen = () => { attempt = 0; setConnection('open'); };
      es.onmessage = (m) => {
        try {
          const data: unknown = JSON.parse(m.data);
          if (isEvent(data)) dispatch({ type: 'event', e: data });
        } catch { /* malformed frame: ignore */ }
      };
      es.onerror = () => {
        setConnection('reconnecting');
        if (es && es.readyState === EventSource.CLOSED && !stopped) {
          es.close();
          window.dispatchEvent(new Event(UNAUTHORIZED_EVENT)); // a refused stream may mean a stale token; the pairing store re-checks it
          timer = setTimeout(open, RECONNECT_MS[Math.min(attempt++, RECONNECT_MS.length - 1)]);
        } // otherwise the browser retries by itself, with Last-Event-ID
      };
    };
    open();
    return () => { stopped = true; if (timer) clearTimeout(timer); es?.close(); };
  }, [jobId, enabled]);

  return { vm, connection };
}
