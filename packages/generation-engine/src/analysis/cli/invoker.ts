import type { AnalysisError } from '@wonderpages/shared';
import { makeError } from '../errors';
import type { ProcessRunner, RunningProcess } from './processRunner';

/** `chat` subcommand is required (kiro-cli 3.6.2, verified 2026-11-30). */
export const AGENT_ARGS = [
  'chat',
  '--v3',
  '--agent',
  'storybook-analyst',
  '--no-interactive',
  '--trust-workspace',
  '--trust-tools=',
  '--output-format',
  'stream-json',
] as const;

export const INVOKER_DEFAULTS = {
  executable: 'kiro-cli',
  timeoutMs: 60_000,
  killGraceMs: 2_000,
  maxStdoutBytes: 2 * 1024 * 1024,
  maxStderrBytes: 64 * 1024,
} as const;

/** Maximum characters of (redacted) stderr placed in `NON_ZERO_EXIT` details. */
export const STDERR_EXCERPT_CHARS = 512;

/** Prompt and env values shorter than this are not scrubbed from stderr (they would match noise). */
const MIN_SCRUB_LENGTH = 4;

export interface InvokerOptions {
  executable?: string;
  cwd?: string;
  timeoutMs?: number;
  killGraceMs?: number;
  maxStdoutBytes?: number;
  maxStderrBytes?: number;
  signal?: AbortSignal;
  env?: NodeJS.ProcessEnv;
}

export type InvokeResult =
  | { ok: true; stdout: Uint8Array[]; wallMs: number }
  | { ok: false; error: AnalysisError; wallMs: number };

type Outcome = { ok: true; stdout: Uint8Array[] } | { ok: false; error: AnalysisError };

type Reason = 'timeout' | 'abort' | 'overflow';

const KEY_VALUE = /\b[A-Za-z_][A-Za-z0-9_]*=\S+/g;
const BEARER = /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi;

/** Removes the prompt, environment values, `KEY=value` pairs and bearer tokens from stderr text. */
export function redactStderr(
  text: string,
  secrets: readonly string[],
): string {
  let out = text;
  const exact = [...new Set(secrets.filter((s) => s.length >= MIN_SCRUB_LENGTH))].sort(
    (a, b) => b.length - a.length,
  );
  for (const s of exact) out = out.split(s).join('[REDACTED]');
  return out.replace(BEARER, 'Bearer [REDACTED]').replace(KEY_VALUE, (m) => {
    const eq = m.indexOf('=');
    return `${m.slice(0, eq)}=[REDACTED]`;
  });
}

function concat(chunks: Uint8Array[], total: number): Uint8Array {
  const out = new Uint8Array(total);
  let o = 0;
  for (const c of chunks) {
    out.set(c, o);
    o += c.length;
  }
  return out;
}

/** Default agent; equals the value embedded in {@link AGENT_ARGS}. */
export const DEFAULT_AGENT_NAME = 'storybook-analyst';

/** Lowercase kebab-case, at most 64 chars, never starting with `-` (so it cannot parse as a flag). */
export const AGENT_NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;

/** Index of the agent name inside {@link AGENT_ARGS}: the element after `--agent`. */
const AGENT_NAME_INDEX = AGENT_ARGS.indexOf('--agent') + 1;

/** Builds the argument array: `AGENT_ARGS` with the agent name substituted, then the prompt as one element. */
function buildArgs(prompt: string, agentName: string): string[] {
  const args: string[] = [...AGENT_ARGS];
  args[AGENT_NAME_INDEX] = agentName;
  args.push(prompt);
  return args;
}

export function invokeAgent(
  prompt: string,
  options: InvokerOptions,
  runner: ProcessRunner,
  agentName: string = DEFAULT_AGENT_NAME,
): Promise<InvokeResult> {
  if (typeof agentName !== 'string' || !AGENT_NAME_PATTERN.test(agentName)) {
    return Promise.resolve({
      ok: false,
      error: makeError('SPAWN_FAILED', 'The agent name is invalid; the CLI was not started.', {
        reason: 'INVALID_AGENT_NAME',
        pattern: AGENT_NAME_PATTERN.source,
      }),
      wallMs: 0,
    });
  }
  const executable = options.executable ?? INVOKER_DEFAULTS.executable;
  const timeoutMs = options.timeoutMs ?? INVOKER_DEFAULTS.timeoutMs;
  const killGraceMs = options.killGraceMs ?? INVOKER_DEFAULTS.killGraceMs;
  const maxStdout = options.maxStdoutBytes ?? INVOKER_DEFAULTS.maxStdoutBytes;
  const maxStderr = options.maxStderrBytes ?? INVOKER_DEFAULTS.maxStderrBytes;
  const signal = options.signal;
  const t0 = performance.now();
  const wall = (): number => Math.max(0, performance.now() - t0);

  if (signal?.aborted) {
    return Promise.resolve({
      ok: false,
      error: makeError('ABORTED', 'Analysis was aborted before the CLI started.', {
        phase: 'before-start',
      }),
      wallMs: wall(),
    });
  }

  return new Promise<InvokeResult>((resolve) => {
    let state: 'running' | 'terminating' | 'settled' = 'running';
    let reason: Reason | undefined;
    let killedWith: 'SIGTERM' | 'SIGKILL' | undefined;
    let proc: RunningProcess | undefined;
    let timeoutTimer: ReturnType<typeof setTimeout> | undefined;
    let graceTimer: ReturnType<typeof setTimeout> | undefined;
    const stdoutChunks: Uint8Array[] = [];
    let stdoutBytes = 0;
    const stderrChunks: Uint8Array[] = [];
    let stderrBytes = 0;

    const onAbort = (): void => terminate('abort');

    const settle = (result: Outcome): void => {
      if (state === 'settled') return;
      state = 'settled';
      if (timeoutTimer !== undefined) clearTimeout(timeoutTimer);
      if (graceTimer !== undefined) clearTimeout(graceTimer);
      timeoutTimer = graceTimer = undefined;
      signal?.removeEventListener('abort', onAbort);
      try {
        proc?.removeAllListeners();
      } catch {
        // Cleanup must not prevent resolution.
      }
      resolve({ ...result, wallMs: wall() });
    };

    const fail = (error: AnalysisError): void => settle({ ok: false, error });

    const reasonError = (r: Reason): AnalysisError => {
      switch (r) {
        case 'timeout':
          return makeError('TIMEOUT', `The CLI did not finish within ${timeoutMs} ms.`, {
            timeoutMs,
            killedWith,
          });
        case 'abort':
          return makeError('ABORTED', 'Analysis was aborted while the CLI was running.', {
            phase: 'running',
            killedWith,
          });
        case 'overflow':
          return makeError('OUTPUT_TOO_LARGE', 'The CLI wrote more standard output than allowed.', {
            limitBytes: maxStdout,
            stream: 'stdout',
            killedWith,
          });
      }
    };

    const safeKill = (sig: 'SIGTERM' | 'SIGKILL'): void => {
      killedWith = sig;
      try {
        proc?.kill(sig);
      } catch {
        // The process is already gone.
      }
    };

    function terminate(r: Reason): void {
      if (state !== 'running') return;
      state = 'terminating';
      reason = r;
      if (timeoutTimer !== undefined) {
        clearTimeout(timeoutTimer);
        timeoutTimer = undefined;
      }
      safeKill('SIGTERM');
      // A fake or real exit during SIGTERM may already have settled us.
      if ((state as string) === 'settled') return;
      const escalate = (): void => {
        graceTimer = undefined;
        safeKill('SIGKILL');
        // SIGKILL cannot be caught: do not wait for an exit event that may never be delivered.
        fail(reasonError(r));
      };
      // Timers clamp 0 to 1 ms; a zero grace period means "escalate now".
      if (killGraceMs <= 0) escalate();
      else graceTimer = setTimeout(escalate, killGraceMs);
    }

    try {
      proc = runner.start({
        executable,
        args: buildArgs(prompt, agentName),
        cwd: options.cwd,
        env: options.env,
      });
    } catch (e) {
      fail(spawnError(e as NodeJS.ErrnoException, executable));
      return;
    }

    const secrets = (): string[] => [
      prompt,
      ...Object.values(options.env ?? process.env).filter((v): v is string => typeof v === 'string'),
    ];

    proc.onStdout((chunk) => {
      if (state !== 'running') return;
      if (stdoutBytes + chunk.length > maxStdout) {
        terminate('overflow');
        return;
      }
      stdoutBytes += chunk.length;
      stdoutChunks.push(chunk);
    });

    proc.onStderr((chunk) => {
      if (state !== 'running') return;
      const room = maxStderr - stderrBytes;
      if (room <= 0) return;
      const part = chunk.length > room ? chunk.subarray(0, room) : chunk;
      stderrBytes += part.length;
      stderrChunks.push(part);
    });

    proc.onError((err) => {
      if (state !== 'running') return;
      fail(spawnError(err, executable));
    });

    proc.onExit((code, sig) => {
      if (state === 'settled') return;
      if (state === 'terminating') {
        fail(reasonError(reason as Reason));
        return;
      }
      if (code === 0 && sig === null) {
        settle({ ok: true, stdout: stdoutChunks });
        return;
      }
      const stderrText = new TextDecoder().decode(concat(stderrChunks, stderrBytes));
      const excerpt = redactStderr(stderrText, secrets()).slice(0, STDERR_EXCERPT_CHARS);
      fail(
        makeError('NON_ZERO_EXIT', `The CLI exited abnormally (code ${code}, signal ${sig}).`, {
          exitCode: code,
          signal: sig,
          stderrExcerpt: excerpt,
        }),
      );
    });

    signal?.addEventListener('abort', onAbort, { once: true });
    // The signal may have been aborted between the first check and listener registration.
    if (signal?.aborted) {
      terminate('abort');
    } else {
      timeoutTimer = setTimeout(() => {
        timeoutTimer = undefined;
        terminate('timeout');
      }, timeoutMs);
    }
  });
}

function spawnError(err: NodeJS.ErrnoException, executable: string): AnalysisError {
  const errno = typeof err?.code === 'string' ? err.code : undefined;
  if (errno === 'ENOENT') {
    return makeError('CLI_NOT_FOUND', `Executable "${executable}" was not found.`, {
      executable,
      errno,
    });
  }
  return makeError('SPAWN_FAILED', `Could not start "${executable}".`, { executable, errno });
}
