import { spawn, type ChildProcess } from 'node:child_process';

export interface RunRequest {
  executable: string;
  /** Separate arguments; never joined into a command string. */
  args: readonly string[];
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  /** Used only if standard-input delivery of the prompt is selected. */
  stdin?: string;
}

export interface RunningProcess {
  onStdout(cb: (chunk: Uint8Array) => void): void;
  onStderr(cb: (chunk: Uint8Array) => void): void;
  /** Fires once the process has ended and its output streams are drained. */
  onExit(cb: (code: number | null, signal: NodeJS.Signals | null) => void): void;
  onError(cb: (err: NodeJS.ErrnoException) => void): void;
  /** Signals the process group on POSIX. */
  kill(signal: 'SIGTERM' | 'SIGKILL'): void;
  removeAllListeners(): void;
}

export interface ProcessRunner {
  start(req: RunRequest): RunningProcess;
}

type Detach = () => void;

const noop = (): void => {};

export class NodeProcessRunner implements ProcessRunner {
  start(req: RunRequest): RunningProcess {
    const posix = process.platform !== 'win32';
    const child: ChildProcess = spawn(req.executable, [...req.args], {
      shell: false,
      cwd: req.cwd,
      env: req.env,
      detached: posix,
      stdio: [req.stdin === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
    });

    if (req.stdin !== undefined && child.stdin) {
      child.stdin.on('error', noop); // EPIPE if the child exits early
      child.stdin.end(req.stdin);
    }

    const detachers: Detach[] = [];
    const listen = (
      emitter: NodeJS.EventEmitter | null | undefined,
      event: string,
      fn: (...a: never[]) => void,
    ): void => {
      if (!emitter) return;
      emitter.on(event, fn as (...a: unknown[]) => void);
      detachers.push(() => emitter.removeListener(event, fn as (...a: unknown[]) => void));
    };

    return {
      onStdout: (cb) => listen(child.stdout, 'data', cb as (c: Buffer) => void),
      onStderr: (cb) => listen(child.stderr, 'data', cb as (c: Buffer) => void),
      // 'close' (not 'exit') so every stdout byte has been delivered before this fires.
      onExit: (cb) => listen(child, 'close', cb),
      onError: (cb) => listen(child, 'error', cb),
      kill: (signal) => {
        try {
          if (posix && child.pid !== undefined) process.kill(-child.pid, signal);
          else child.kill(signal);
        } catch {
          // Already gone (ESRCH) or not signalable; nothing further to do.
        }
      },
      removeAllListeners: () => {
        for (const d of detachers.splice(0)) d();
        // A late 'error' with no listener would crash the host process.
        child.on('error', noop);
        child.stdout?.on('error', noop);
        child.stderr?.on('error', noop);
      },
    };
  }
}
