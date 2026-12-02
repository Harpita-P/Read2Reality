// The authoritative per-run work queue: one entry per generated requirement of the page plan, the
// agent that handles it, and whether it already has a terminal step result from this run.
import { existsSync, readFileSync } from 'node:fs';
import { ASSET_AGENT, SOUND_AGENT } from './crew';
import type { Ledger } from './ledger';
import { readPlan } from './page';
import { GenerationError, type Paths } from './paths';
import { pageRequirements } from './narration';
import { requirementId } from './requirements';
import { resultPathFor } from './steps';

export type QueueOutcome = 'pending' | 'in_progress' | 'busy' | 'succeeded' | 'reused' | 'skipped' | 'failed' | 'ambiguous';

export interface QueueItem {
  key: string;
  kind: 'asset' | 'sound' | 'narration';
  id: string;
  agent: string;
  /** Title for the work item, e.g. "asset hen". */
  title: string;
  resultPath: string;
  /** `discovery` for Word Discovery requirements, `greeting` or `fallback` for character lines; absent for story requirements. */
  role?: 'discovery' | 'greeting' | 'fallback';
  outcome: QueueOutcome;
  /** A step result written during this run says the work is finished (success, reuse, or a skip with its reason). */
  terminal: boolean;
  code?: string;
  message?: string;
}

export interface Queue {
  items: QueueItem[];
  pending: QueueItem[];
  complete: boolean;
}

/** Narration reuses the sound-designer worker (it has both guarded tools); no new agent. */
export const agentForKind = (kind: 'asset' | 'sound' | 'narration'): string => (kind === 'asset' ? ASSET_AGENT : SOUND_AGENT);
const TERMINAL = new Set(['succeeded', 'skipped', 'failed', 'ambiguous']);

/** `sinceMs` is the start of the run: older step results do not count. */
export function requirementQueue(paths: Paths, pageId: string, ledger: Ledger, sinceMs: number): Queue {
  const items: QueueItem[] = pageRequirements(paths, ledger.bookId, pageId, readPlan(paths, pageId)).map((r) => {
    const id = requirementId(r.inputs);
    const resultPath = resultPathFor(paths, r.key);
    const base = { key: r.key, kind: r.inputs.kind, id, agent: agentForKind(r.inputs.kind), title: `${r.inputs.kind} ${id}`, resultPath, ...(r.role ? { role: r.role } : {}) };
    let res: { key?: string; status?: string; reused?: boolean; code?: string; message?: string; updatedAt?: string } | undefined;
    try {
      if (existsSync(resultPath)) res = JSON.parse(readFileSync(resultPath, 'utf8'));
    } catch {
      res = undefined;
    }
    const fresh = !!res && res.key === r.key && Date.parse(res.updatedAt ?? '') >= sinceMs;
    if (!res || !fresh || typeof res.status !== 'string') return { ...base, outcome: 'pending' as const, terminal: false };
    const outcome = (res.status === 'succeeded' && res.reused ? 'reused' : res.status) as QueueOutcome;
    return { ...base, outcome, terminal: TERMINAL.has(res.status), ...(res.code ? { code: res.code } : {}), ...(res.message ? { message: res.message.slice(0, 200) } : {}) };
  });
  const pending = items.filter((i) => !i.terminal);
  return { items, pending, complete: pending.length === 0 };
}

/** Refuses packaging while any requirement has no terminal result from this run. */
export function assertQueueComplete(q: Queue): void {
  if (q.complete) return;
  throw new GenerationError('REQUIREMENTS_PENDING', `${q.pending.length} of ${q.items.length} requirements have no terminal result from this run; dispatch one work item for each, then call package_page again.`, {
    pending: q.pending.map(({ key, kind, id, agent, title, resultPath, outcome }) => ({ key, kind, id, agent, title, resultPath, outcome })),
  });
}
