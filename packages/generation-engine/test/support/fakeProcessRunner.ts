import type {
  ProcessRunner,
  RunRequest,
  RunningProcess,
} from '../../src/analysis/cli/processRunner';

export type KillSignal = 'SIGTERM' | 'SIGKILL';

export interface KillRecord {
  signal: KillSignal;
  /** Index into the process's overall event log, for ordering assertions. */
  seq: number;
}

/**
 * Test double for a spawned process. Records every listener registration and removal and every
 * kill, and exposes methods to drive stdout, stderr, exit and error.
 */
export class FakeProcess implements RunningProcess {
  readonly kills: KillRecord[] = [];
  readonly registrations: string[] = [];
  removeAllListenersCalls = 0;
  /** Number of kills received after removeAllListeners() was called. */
  killsAfterRemoval = 0;
  /** When set, the process "exits" with this outcome as soon as a kill of that signal arrives. */
  exitOnKill: { signal: KillSignal; code?: number | null; killedBy?: NodeJS.Signals | null } | undefined;

  private seq = 0;
  private stdoutCbs: Array<(c: Uint8Array) => void> = [];
  private stderrCbs: Array<(c: Uint8Array) => void> = [];
  private exitCbs: Array<(code: number | null, signal: NodeJS.Signals | null) => void> = [];
  private errorCbs: Array<(e: NodeJS.ErrnoException) => void> = [];

  get activeListenerCount(): number {
    return this.stdoutCbs.length + this.stderrCbs.length + this.exitCbs.length + this.errorCbs.length;
  }

  onStdout(cb: (chunk: Uint8Array) => void): void {
    this.registrations.push('stdout');
    this.stdoutCbs.push(cb);
  }
  onStderr(cb: (chunk: Uint8Array) => void): void {
    this.registrations.push('stderr');
    this.stderrCbs.push(cb);
  }
  onExit(cb: (code: number | null, signal: NodeJS.Signals | null) => void): void {
    this.registrations.push('exit');
    this.exitCbs.push(cb);
  }
  onError(cb: (err: NodeJS.ErrnoException) => void): void {
    this.registrations.push('error');
    this.errorCbs.push(cb);
  }

  kill(signal: KillSignal): void {
    if (this.removeAllListenersCalls > 0) this.killsAfterRemoval++;
    this.kills.push({ signal, seq: this.seq++ });
    const rule = this.exitOnKill;
    if (rule && rule.signal === signal) {
      this.emitExit(rule.code ?? null, rule.killedBy ?? signal);
    }
  }

  removeAllListeners(): void {
    this.removeAllListenersCalls++;
    this.stdoutCbs = [];
    this.stderrCbs = [];
    this.exitCbs = [];
    this.errorCbs = [];
  }

  emitStdout(chunk: Uint8Array | string): void {
    const c = typeof chunk === 'string' ? new TextEncoder().encode(chunk) : chunk;
    for (const cb of [...this.stdoutCbs]) cb(c);
  }
  emitStderr(chunk: Uint8Array | string): void {
    const c = typeof chunk === 'string' ? new TextEncoder().encode(chunk) : chunk;
    for (const cb of [...this.stderrCbs]) cb(c);
  }
  emitExit(code: number | null, signal: NodeJS.Signals | null = null): void {
    for (const cb of [...this.exitCbs]) cb(code, signal);
  }
  emitError(err: NodeJS.ErrnoException): void {
    for (const cb of [...this.errorCbs]) cb(err);
  }
}

export class FakeProcessRunner implements ProcessRunner {
  readonly requests: RunRequest[] = [];
  readonly processes: FakeProcess[] = [];
  /** Configure before start(): applied to each created process. */
  exitOnKill: FakeProcess['exitOnKill'];
  /** If set, start() throws this error synchronously. */
  startThrows: Error | undefined;

  get startCount(): number {
    return this.requests.length;
  }
  get last(): FakeProcess {
    const p = this.processes[this.processes.length - 1];
    if (!p) throw new Error('FakeProcessRunner: no process started');
    return p;
  }

  start(req: RunRequest): RunningProcess {
    this.requests.push(req);
    if (this.startThrows) throw this.startThrows;
    const p = new FakeProcess();
    p.exitOnKill = this.exitOnKill;
    this.processes.push(p);
    return p;
  }
}

export function errnoError(code: string, message = code): NodeJS.ErrnoException {
  const e = new Error(message) as NodeJS.ErrnoException;
  e.code = code;
  return e;
}
