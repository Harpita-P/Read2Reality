import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AGENT_ARGS,
  INVOKER_DEFAULTS,
  invokeAgent,
  redactStderr,
  STDERR_EXCERPT_CHARS,
} from '../src/analysis/cli/invoker';
import { FakeProcessRunner, errnoError } from './support/fakeProcessRunner';

afterEach(() => {
  vi.useRealTimers();
});

describe('invokeAgent', () => {
  it('uses kiro-cli, the documented defaults and passes the prompt as one trailing argument', async () => {
    const runner = new FakeProcessRunner();
    const p = invokeAgent('hello world', {}, runner);
    expect(runner.requests).toHaveLength(1);
    expect(runner.requests[0]!.executable).toBe('kiro-cli');
    expect(runner.requests[0]!.args).toEqual([...AGENT_ARGS, 'hello world']);
    expect(INVOKER_DEFAULTS).toMatchObject({ timeoutMs: 60_000, killGraceMs: 2_000 });
    expect(INVOKER_DEFAULTS.maxStdoutBytes).toBe(2 * 1024 * 1024);
    expect(INVOKER_DEFAULTS.maxStderrBytes).toBe(64 * 1024);
    runner.last.emitExit(0);
    await p;
  });

  it('passes a configured executable, cwd and env to the runner', async () => {
    const runner = new FakeProcessRunner();
    const env = { A: 'b' };
    const p = invokeAgent('x', { executable: '/opt/kiro', cwd: '/repo', env }, runner);
    expect(runner.requests[0]).toMatchObject({ executable: '/opt/kiro', cwd: '/repo', env });
    runner.last.emitExit(0);
    await p;
  });

  it('substitutes only the agent name when one is given, keeping the prompt as one element', async () => {
    const runner = new FakeProcessRunner();
    const p = invokeAgent('a b; c', {}, runner, 'scene-architect');
    const args = runner.requests[0]!.args;
    expect(args).toEqual([...AGENT_ARGS.map((a) => (a === 'storybook-analyst' ? 'scene-architect' : a)), 'a b; c']);
    expect(args).toHaveLength(AGENT_ARGS.length + 1);
    runner.last.emitExit(0);
    await p;
  });

  it.each(['', '-agent', '--v3', 'Scene', 'a b', 'a;b', 'a\nb', '../x', 'a'.repeat(65), ' scene'])(
    'rejects invalid agent name %j with a structured error and never starts the CLI',
    async (name) => {
      const runner = new FakeProcessRunner();
      const r = await invokeAgent('x', {}, runner, name);
      expect(runner.startCount).toBe(0);
      expect(r.ok).toBe(false);
      if (r.ok) return;
      expect(r.error.code).toBe('SPAWN_FAILED');
      expect(r.error.details).toMatchObject({ reason: 'INVALID_AGENT_NAME' });
      expect(JSON.stringify(r.error)).not.toContain(name || '\u0000');
    },
  );

  it('accepts a 64-character agent name', async () => {
    const runner = new FakeProcessRunner();
    const p = invokeAgent('x', {}, runner, 'a'.repeat(64));
    expect(runner.startCount).toBe(1);
    runner.last.emitExit(0);
    await p;
  });

  it('returns stdout chunks on a clean exit', async () => {
    const runner = new FakeProcessRunner();
    const p = invokeAgent('x', {}, runner);
    runner.last.emitStdout('ab');
    runner.last.emitStdout('cd');
    runner.last.emitExit(0);
    const r = await p;
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.stdout.map((c) => new TextDecoder().decode(c)).join('')).toBe('abcd');
      expect(r.wallMs).toBeGreaterThanOrEqual(0);
    }
  });

  it('maps ENOENT to CLI_NOT_FOUND and other errors to SPAWN_FAILED', async () => {
    const a = new FakeProcessRunner();
    const pa = invokeAgent('x', {}, a);
    a.last.emitError(errnoError('ENOENT'));
    const ra = await pa;
    expect(ra.ok === false && ra.error.code).toBe('CLI_NOT_FOUND');

    const b = new FakeProcessRunner();
    const pb = invokeAgent('x', {}, b);
    b.last.emitError(errnoError('EACCES'));
    const rb = await pb;
    expect(rb.ok === false && rb.error.code).toBe('SPAWN_FAILED');
    expect(rb.ok === false && rb.error.details.errno).toBe('EACCES');
  });

  it('maps a synchronous runner.start failure to SPAWN_FAILED / CLI_NOT_FOUND', async () => {
    const runner = new FakeProcessRunner();
    runner.startThrows = errnoError('ENOENT');
    const r = await invokeAgent('x', {}, runner);
    expect(r.ok === false && r.error.code).toBe('CLI_NOT_FOUND');
  });

  it('maps a non-zero exit to NON_ZERO_EXIT with the exact code and a bounded stderr excerpt', async () => {
    const runner = new FakeProcessRunner();
    const p = invokeAgent('x', {}, runner);
    runner.last.emitStderr('e'.repeat(5000));
    runner.last.emitExit(7);
    const r = await p;
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.code).toBe('NON_ZERO_EXIT');
      expect(r.error.details.exitCode).toBe(7);
      expect(r.error.details.signal).toBeNull();
      expect((r.error.details.stderrExcerpt as string).length).toBe(STDERR_EXCERPT_CHARS);
    }
  });

  it('reports a signal the invoker did not send as NON_ZERO_EXIT', async () => {
    const runner = new FakeProcessRunner();
    const p = invokeAgent('x', {}, runner);
    runner.last.emitExit(null, 'SIGSEGV');
    const r = await p;
    expect(r.ok === false && r.error.code).toBe('NON_ZERO_EXIT');
    expect(r.ok === false && r.error.details.signal).toBe('SIGSEGV');
  });

  it('redacts KEY=value pairs, bearer tokens, the prompt and env values from the stderr excerpt', async () => {
    const runner = new FakeProcessRunner();
    const p = invokeAgent(
      'the secret prompt text',
      { env: { TOKEN_X: 'envvalue-12345' } },
      runner,
    );
    runner.last.emitStderr(
      'API_KEY=abc123 Authorization: Bearer eyJ.abc.def echo the secret prompt text envvalue-12345 end',
    );
    runner.last.emitExit(1);
    const r = await p;
    const excerpt = (r.ok === false && (r.error.details.stderrExcerpt as string)) || '';
    expect(excerpt).not.toMatch(/abc123|eyJ|secret prompt|envvalue/);
    expect(excerpt).toContain('API_KEY=[REDACTED]');
    expect(excerpt).toContain('Bearer [REDACTED]');
  });

  it('resolves ABORTED without starting when the signal is already aborted', async () => {
    const runner = new FakeProcessRunner();
    const ac = new AbortController();
    ac.abort();
    const r = await invokeAgent('x', { signal: ac.signal }, runner);
    expect(runner.startCount).toBe(0);
    expect(r.ok === false && r.error.code).toBe('ABORTED');
    expect(r.ok === false && r.error.details.phase).toBe('before-start');
  });

  it('terminates and resolves ABORTED when aborted mid-run', async () => {
    vi.useFakeTimers();
    const runner = new FakeProcessRunner();
    const ac = new AbortController();
    const p = invokeAgent('x', { signal: ac.signal, killGraceMs: 100 }, runner);
    ac.abort();
    expect(runner.last.kills.map((k) => k.signal)).toEqual(['SIGTERM']);
    await vi.advanceTimersByTimeAsync(100);
    expect(runner.last.kills.map((k) => k.signal)).toEqual(['SIGTERM', 'SIGKILL']);
    const r = await p;
    expect(r.ok === false && r.error.code).toBe('ABORTED');
  });

  it('does not send SIGKILL when the process exits within the grace period', async () => {
    vi.useFakeTimers();
    const runner = new FakeProcessRunner();
    runner.exitOnKill = { signal: 'SIGTERM' };
    const p = invokeAgent('x', { timeoutMs: 50, killGraceMs: 500 }, runner);
    await vi.advanceTimersByTimeAsync(50);
    const r = await p;
    expect(r.ok === false && r.error.code).toBe('TIMEOUT');
    await vi.advanceTimersByTimeAsync(1000);
    expect(runner.last.kills.map((k) => k.signal)).toEqual(['SIGTERM']);
  });

  it('returns OUTPUT_TOO_LARGE and terminates when stdout exceeds the cap', async () => {
    vi.useFakeTimers();
    const runner = new FakeProcessRunner();
    const p = invokeAgent('x', { maxStdoutBytes: 4 }, runner);
    runner.last.emitStdout('abcd');
    expect(runner.last.kills).toHaveLength(0);
    runner.last.emitStdout('e');
    expect(runner.last.kills[0]?.signal).toBe('SIGTERM');
    await vi.advanceTimersByTimeAsync(2000);
    const r = await p;
    expect(r.ok === false && r.error.code).toBe('OUTPUT_TOO_LARGE');
  });
});

describe('redactStderr', () => {
  it('leaves ordinary text unchanged', () => {
    expect(redactStderr('error: something failed', ['prompt-xyz'])).toBe('error: something failed');
  });
});
