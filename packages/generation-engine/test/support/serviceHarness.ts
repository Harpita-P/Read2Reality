// Test harness for analyzeStory: a scripted fake runner and stream builders that follow the envelope
// of the real capture (runStarted, sessionUpdate noise, metadata, runFinished). No real process is spawned.
import { vi } from 'vitest';
import type { RunRequest, RunningProcess } from '../../src/analysis/cli/processRunner';
import { FakeProcess, FakeProcessRunner } from './fakeProcessRunner';

export const SAMPLE_STORY =
  'Lily opens a bright red box. A small orange cat jumps out of the box. Lily smiles and touches the cat.';

export type Script =
  | { kind: 'stream'; chunks: Array<Uint8Array | string>; code?: number | null; signal?: NodeJS.Signals | null; stderr?: string }
  | { kind: 'hang' }
  | { kind: 'throw'; error: Error }
  | { kind: 'emitError'; error: NodeJS.ErrnoException }
  | { kind: 'broken' }
  | { kind: 'custom'; run: (p: FakeProcess) => void };

/** A FakeProcessRunner whose n-th start() follows scripts[n] (the last script repeats). */
export class ScriptedRunner extends FakeProcessRunner {
  constructor(readonly scripts: readonly Script[]) {
    super();
  }

  override start(req: RunRequest): RunningProcess {
    const script = this.scripts[Math.min(this.requests.length, this.scripts.length - 1)]!;
    if (script.kind === 'broken') {
      this.requests.push(req);
      return {} as RunningProcess;
    }
    this.startThrows = script.kind === 'throw' ? script.error : undefined;
    const proc = super.start(req) as FakeProcess;
    queueMicrotask(() => {
      switch (script.kind) {
        case 'stream':
          if (script.stderr) proc.emitStderr(script.stderr);
          for (const c of script.chunks) proc.emitStdout(c);
          proc.emitExit(script.code === undefined ? 0 : script.code, script.signal ?? null);
          break;
        case 'emitError':
          proc.emitError(script.error);
          break;
        case 'custom':
          script.run(proc);
          break;
        default:
          break;
      }
    });
    return proc;
  }

  /** Every created process had removeAllListeners called and received no later kill. */
  get allCleaned(): boolean {
    return this.processes.every((p) => p.removeAllListenersCalls >= 1 && p.killsAfterRemoval === 0);
  }
}

export interface StreamOptions {
  finalText?: unknown;
  /** `null` omits the field; default 'success'. */
  status?: string | null;
  truncated?: boolean;
  turnDurationMs?: number;
  credits?: number;
  omitMetadata?: boolean;
  omitRunFinished?: boolean;
  /** Number of agent_message_chunk noise events. */
  chunks?: number;
  eol?: '\n' | '\r\n';
}

const SESSION = 'sess_<ID-1>';

/** JSON Lines text with the envelope of the real capture. */
export function buildStream(o: StreamOptions = {}): string {
  const events: unknown[] = [
    { type: 'runStarted', data: { payloadSchema: 'acp', acpProtocolVersion: 1, engine: 'v3' } },
    { type: 'sessionUpdate', data: { sessionId: SESSION, update: { sessionUpdate: 'config_option_update', configOptions: [] } } },
    { type: 'sessionUpdate', data: { sessionId: SESSION, update: { sessionUpdate: 'available_commands_update', availableCommands: [] } } },
  ];
  for (let i = 0; i < (o.chunks ?? 2); i++) {
    events.push({
      type: 'sessionUpdate',
      data: { sessionId: SESSION, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '{"x' } } },
    });
  }
  events.push({ type: 'sessionUpdate', data: { sessionId: SESSION, update: { sessionUpdate: 'session_info_update' } } });
  if (!o.omitMetadata) {
    const data: Record<string, unknown> = { sessionId: SESSION, contextUsagePercentage: 0.9 };
    if (o.credits !== undefined) data.meteringUsage = [{ value: o.credits, unit: 'credit', unitPlural: 'credits' }];
    if (o.turnDurationMs !== undefined) data.turnDurationMs = o.turnDurationMs;
    events.push({ type: 'metadata', data });
  }
  events.push({ type: 'sessionUpdate', data: { sessionId: SESSION, update: { sessionUpdate: 'session_info_update' } } });
  if (!o.omitRunFinished) {
    const data: Record<string, unknown> = { sessionId: SESSION, stopReason: 'end_turn' };
    if (o.status !== null) data.status = o.status ?? 'success';
    if ('finalText' in o) data.finalText = o.finalText;
    data.finalTextTruncated = o.truncated ?? false;
    events.push({ type: 'runFinished', data });
  }
  const eol = o.eol ?? '\n';
  return events.map((e) => JSON.stringify(e)).join(eol) + eol;
}

/** Splits bytes at the given cut points (taken modulo length + 1). */
export function chunkBytes(bytes: Uint8Array, cuts: readonly number[]): Uint8Array[] {
  const points = [...new Set(cuts.map((c) => (bytes.length === 0 ? 0 : c % (bytes.length + 1))))].sort((a, b) => a - b);
  const out: Uint8Array[] = [];
  let prev = 0;
  for (const p of points) {
    out.push(bytes.slice(prev, p));
    prev = p;
  }
  out.push(bytes.slice(prev));
  return out;
}

export const streamScript = (text: string, cuts: readonly number[] = []): Script => ({
  kind: 'stream',
  chunks: chunkBytes(new TextEncoder().encode(text), cuts),
});

/** Awaits `p` while advancing fake timers; throws if it has not settled after `maxSteps` steps. */
export async function settleWithTimers<T>(p: Promise<T>, stepMs = 1000, maxSteps = 40): Promise<T> {
  let done = false;
  const w = p.then(
    (value) => ({ value }),
    (error: unknown) => ({ error }),
  );
  void w.then(() => {
    done = true;
  });
  for (let i = 0; i < maxSteps && !done; i++) await vi.advanceTimersByTimeAsync(stepMs);
  if (!done) throw new Error('promise did not settle');
  const r = await w;
  if ('error' in r) throw r.error;
  return r.value;
}
