// Process runner for Jobs: detached children that survive an Api_Server restart.
// The child is `/bin/sh -c '<marker>; "$0" "$@"; echo $? > exit.code'` so the exit status survives
// a restart even though only the pid was recorded. stdout and stderr go straight to run.log.
import { execFile, execFileSync, spawn } from 'node:child_process';
import { closeSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { scrub } from '../generation/env';

export interface StartSpec {
  jobId: string;
  /** Full argv: executable first. */
  argv: string[];
  cwd: string;
  logPath: string;
  exitPath: string;
}

export interface JobRunner {
  start(spec: StartSpec): { pid: number };
  /** True while the process started for `jobId` is still running (guards against pid reuse). */
  isAlive(pid: number, jobId: string): boolean;
  /** Terminates the whole process group (SIGTERM). */
  kill(pid: number): void;
  /** Short synchronous-style command (reconcile); output is returned, never streamed to the log. */
  exec(argv: string[], cwd: string): Promise<{ code: number; stdout: string }>;
}

const markerOf = (jobId: string) => `wonderpages-job:${jobId}`;

export const systemRunner: JobRunner = {
  start({ jobId, argv, cwd, logPath, exitPath }) {
    const fd = openSync(logPath, 'a', 0o600);
    try {
      const child = spawn('/bin/sh', ['-c', `: ${markerOf(jobId)}; "$0" "$@"; echo $? > "$EXIT_FILE"`, ...argv], {
        cwd,
        detached: true,
        stdio: ['ignore', fd, fd],
        env: { ...process.env, EXIT_FILE: exitPath },
      });
      child.on('error', () => undefined);
      child.on('exit', () => undefined); // lets Node reap the child
      child.unref();
      if (!child.pid) throw new Error('spawn failed');
      return { pid: child.pid };
    } finally {
      closeSync(fd);
    }
  },
  isAlive(pid, jobId) {
    try {
      process.kill(pid, 0);
      const cmd = execFileSync('ps', ['-p', String(pid), '-o', 'command='], { encoding: 'utf8' });
      return cmd.includes(markerOf(jobId));
    } catch {
      return false;
    }
  },
  kill(pid) {
    try {
      process.kill(-pid, 'SIGTERM');
    } catch {
      try {
        process.kill(pid, 'SIGTERM');
      } catch {
        /* already gone */
      }
    }
  },
  exec(argv, cwd) {
    return new Promise((resolveP) => {
      execFile(argv[0]!, argv.slice(1), { cwd, timeout: 120_000, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => {
        const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? ((err as { code: number }).code) : 1) : 0;
        resolveP({ code, stdout: String(stdout) });
      });
    });
  },
};

/** Rewrites run.log with credential values removed (keys are also scrubbed by the CLI itself). */
export function scrubLogFile(path: string, secrets: readonly string[]): void {
  try {
    const text = readFileSync(path, 'utf8');
    const clean = scrub(text, secrets);
    if (clean !== text) writeFileSync(path, clean, { mode: 0o600 });
  } catch {
    /* no log yet */
  }
}
