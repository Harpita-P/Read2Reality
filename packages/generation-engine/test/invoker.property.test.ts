import { afterAll, afterEach, describe, it, expect, vi } from 'vitest';
import fc from 'fast-check';
import { AGENT_ARGS, STDERR_EXCERPT_CHARS, invokeAgent } from '../src/analysis/cli/invoker';
import { FakeProcessRunner, errnoError } from './support/fakeProcessRunner';

const NUM_RUNS = 150;
/** Actual predicate invocations per property, incremented inside each property body. */
const runCounts: Record<string, number> = {};
function counter(name: string): () => void {
  runCounts[name] = 0;
  return () => {
    runCounts[name]++;
  };
}
afterAll(() => {
  console.log(`[Invoker PBT runs] ${JSON.stringify(runCounts)}`);
});
afterEach(() => {
  vi.useRealTimers();
});

/** Runs `body` under fake timers and always restores real timers. */
async function withFakeTimers(body: () => Promise<void>): Promise<void> {
  vi.useFakeTimers();
  try {
    await body();
  } finally {
    vi.clearAllTimers();
    vi.useRealTimers();
  }
}

/** Tracks whether (and how many times) a promise resolved. */
function track<T>(p: Promise<T>): { count: () => number; value: () => T | undefined } {
  let n = 0;
  let v: T | undefined;
  void p.then((x) => {
    n++;
    v = x;
  });
  return { count: () => n, value: () => v };
}

const shellish = fc.constantFrom(
  '`id`',
  '$(rm -rf /)',
  '; ls',
  '&& echo hi',
  '| cat',
  "'",
  '"',
  '</story_text>',
  '\n',
  '--v3',
  '--agent evil',
  '',
);
const promptArb = fc
  .array(fc.oneof(fc.string({ maxLength: 30 }), shellish, fc.string({ unit: 'binary', maxLength: 10 })), {
    maxLength: 8,
  })
  .map((parts) => parts.join(' '));

describe('Invoker properties', () => {
  // Feature: storybook-intelligence, Property 5: Subprocess arguments are never shell-interpreted or concatenated
  it('Property 5: Subprocess arguments are never shell-interpreted or concatenated', async () => {
    const tick = counter('P5');
    await fc.assert(
      fc.asyncProperty(promptArb, async (prompt) => {
        tick();
        const runner = new FakeProcessRunner();
        const p = invokeAgent(prompt, {}, runner);
        expect(runner.requests).toHaveLength(1);
        const args = runner.requests[0]!.args;
        expect(args).toEqual([...AGENT_ARGS, prompt]);
        expect(args).toHaveLength(AGENT_ARGS.length + 1);
        expect(args[args.length - 1]).toBe(prompt);
        runner.last.emitExit(0);
        await p;
      }),
      { numRuns: NUM_RUNS },
    );
  });

  // Feature: storybook-intelligence, Property 7: Non-zero exit and signal are faithfully reported
  it('Property 7: Non-zero exit and signal are faithfully reported', async () => {
    const tick = counter('P7');
    const exitArb = fc.oneof(
      fc.record({ code: fc.integer({ min: 1, max: 255 }), sig: fc.constant<NodeJS.Signals | null>(null) }),
      fc.record({
        code: fc.integer({ min: 1, max: 255 }),
        sig: fc.constantFrom<NodeJS.Signals | null>('SIGSEGV', 'SIGABRT', 'SIGHUP'),
      }),
      fc.record({
        code: fc.constant<number | null>(null),
        sig: fc.constantFrom<NodeJS.Signals | null>('SIGSEGV', 'SIGABRT', 'SIGBUS'),
      }),
    );
    // No '=' (KEY=value redaction) and no env/prompt echoes, so the excerpt is a plain prefix.
    const stderrArb = fc.string({
      unit: fc.constantFrom(...'abcdefghij KLMNOP.:-_\n0123'.split('')),
      maxLength: 3000,
    });
    await fc.assert(
      fc.asyncProperty(
        exitArb,
        stderrArb,
        fc.integer({ min: 1, max: 2000 }),
        fc.integer({ min: 1, max: 6 }),
        async ({ code, sig }, stderr, maxStderrBytes, pieces) => {
          tick();
          const runner = new FakeProcessRunner();
          const p = invokeAgent('prompt-for-p7', { env: {}, maxStderrBytes }, runner);
          const step = Math.max(1, Math.ceil(stderr.length / pieces));
          for (let i = 0; i < stderr.length; i += step) runner.last.emitStderr(stderr.slice(i, i + step));
          runner.last.emitExit(code, sig);
          const r = await p;
          expect(r.ok).toBe(false);
          if (r.ok) return;
          expect(r.error.code).toBe('NON_ZERO_EXIT');
          expect(r.error.details.exitCode).toBe(code);
          expect(r.error.details.signal).toBe(sig);
          expect(r.error.details.stderrExcerpt).toBe(
            stderr.slice(0, Math.min(STDERR_EXCERPT_CHARS, maxStderrBytes)),
          );
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  // Feature: storybook-intelligence, Property 16: Timeout always escalates from SIGTERM to SIGKILL and settles once
  it('Property 16: Timeout always escalates from SIGTERM to SIGKILL and settles once', async () => {
    const tick = counter('P16');
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 1, max: 5000 }),
        fc.integer({ min: 0, max: 5000 }),
        async (timeoutMs, killGraceMs) => {
          tick();
          await withFakeTimers(async () => {
            const runner = new FakeProcessRunner();
            const t = track(invokeAgent('x', { timeoutMs, killGraceMs }, runner));
            const kills = () => runner.last.kills.map((k) => k.signal);

            await vi.advanceTimersByTimeAsync(timeoutMs - 1);
            expect(kills()).toEqual([]);
            await vi.advanceTimersByTimeAsync(1);
            if (killGraceMs === 0) {
              expect(kills()).toEqual(['SIGTERM', 'SIGKILL']);
            } else {
              expect(kills()).toEqual(['SIGTERM']);
              expect(t.count()).toBe(0);
              await vi.advanceTimersByTimeAsync(killGraceMs - 1);
              expect(kills()).toEqual(['SIGTERM']);
              await vi.advanceTimersByTimeAsync(1);
              expect(kills()).toEqual(['SIGTERM', 'SIGKILL']);
            }
            await vi.advanceTimersByTimeAsync(100_000);
            expect(t.count()).toBe(1);
            const r = t.value()!;
            expect(r.ok === false && r.error.code).toBe('TIMEOUT');
            expect(kills()).toEqual(['SIGTERM', 'SIGKILL']);
          });
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  // Feature: storybook-intelligence, Property 17: Abort at any point terminates the process and resolves ABORTED
  it('Property 17: Abort at any point terminates the process and resolves ABORTED', async () => {
    const tick = counter('P17');
    await fc.assert(
      fc.asyncProperty(
        fc.option(fc.integer({ min: 0, max: 30_000 }), { nil: undefined }),
        fc.integer({ min: 1, max: 3000 }),
        async (delay, killGraceMs) => {
          tick();
          await withFakeTimers(async () => {
            const runner = new FakeProcessRunner();
            const ac = new AbortController();
            if (delay === undefined) {
              ac.abort();
              const r = await invokeAgent('x', { signal: ac.signal, killGraceMs }, runner);
              expect(runner.startCount).toBe(0);
              expect(r.ok === false && r.error.code).toBe('ABORTED');
              return;
            }
            const t = track(invokeAgent('x', { signal: ac.signal, killGraceMs }, runner));
            await vi.advanceTimersByTimeAsync(delay);
            expect(t.count()).toBe(0);
            ac.abort();
            ac.abort(); // repeated aborts must be harmless
            const kills = () => runner.last.kills.map((k) => k.signal);
            expect(kills()).toEqual(['SIGTERM']);
            await vi.advanceTimersByTimeAsync(killGraceMs);
            expect(kills()).toEqual(['SIGTERM', 'SIGKILL']);
            await vi.advanceTimersByTimeAsync(100_000);
            expect(t.count()).toBe(1);
            const r = t.value()!;
            expect(r.ok === false && r.error.code).toBe('ABORTED');
          });
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  // Feature: storybook-intelligence, Property 18: Every run settles with full listener and timer cleanup
  it('Property 18: Every run settles with full listener and timer cleanup', async () => {
    const tick = counter('P18');
    const outcomes = [
      'success',
      'timeout',
      'abort',
      'nonzero',
      'spawn-error',
      'overflow',
    ] as const;
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...outcomes),
        fc.boolean(),
        fc.boolean(),
        async (outcome, exitsOnTerm, withSignal) => {
          tick();
          await withFakeTimers(async () => {
            const runner = new FakeProcessRunner();
            if (exitsOnTerm) runner.exitOnKill = { signal: 'SIGTERM' };
            const ac = new AbortController();
            const t = track(
              invokeAgent(
                'x',
                {
                  timeoutMs: 1000,
                  killGraceMs: 500,
                  maxStdoutBytes: 8,
                  signal: withSignal || outcome === 'abort' ? ac.signal : undefined,
                },
                runner,
              ),
            );
            const proc = runner.last;
            switch (outcome) {
              case 'success':
                proc.emitStdout('ok');
                proc.emitExit(0);
                break;
              case 'timeout':
                await vi.advanceTimersByTimeAsync(1000);
                break;
              case 'abort':
                ac.abort();
                break;
              case 'nonzero':
                proc.emitStderr('boom');
                proc.emitExit(2);
                break;
              case 'spawn-error':
                proc.emitError(errnoError('ENOENT'));
                break;
              case 'overflow':
                proc.emitStdout('123456789');
                break;
            }
            await vi.advanceTimersByTimeAsync(10_000);
            expect(t.count()).toBe(1);
            expect(vi.getTimerCount()).toBe(0);
            expect(proc.removeAllListenersCalls).toBeGreaterThanOrEqual(1);
            expect(proc.activeListenerCount).toBe(0);

            // Nothing may act after settlement: late abort, late timers, late events.
            const killsAtSettle = proc.kills.length;
            ac.abort();
            proc.emitStdout('late');
            proc.emitExit(1);
            await vi.advanceTimersByTimeAsync(1_000_000);
            expect(proc.kills.length).toBe(killsAtSettle);
            expect(proc.killsAfterRemoval).toBe(0);
            expect(t.count()).toBe(1);
          });
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  // Feature: storybook-intelligence, Property 19: Output byte caps are enforced at the configured boundary
  it('Property 19: Output byte caps are enforced at the configured boundary', async () => {
    const tick = counter('P19');
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 0, max: 300 }),
        fc.array(fc.integer({ min: 0, max: 100 }), { maxLength: 12 }),
        fc.integer({ min: 0, max: 3 }),
        async (maxStdoutBytes, chunkSizes, delta) => {
          tick();
          // Bias totals toward the boundary so exact-cap and cap+1 cases occur often.
          const sizes = delta === 0 ? chunkSizes : [...chunkSizes];
          if (delta > 0) {
            const total = sizes.reduce((a, b) => a + b, 0);
            sizes.push(Math.max(0, maxStdoutBytes + (delta - 2) - total));
          }
          const total = sizes.reduce((a, b) => a + b, 0);
          await withFakeTimers(async () => {
            const runner = new FakeProcessRunner();
            runner.exitOnKill = { signal: 'SIGTERM' };
            const p = invokeAgent('x', { maxStdoutBytes }, runner);
            for (const n of sizes) runner.last.emitStdout(new Uint8Array(n).fill(65));
            runner.last.emitExit(0);
            await vi.advanceTimersByTimeAsync(5000);
            const r = await p;
            if (total > maxStdoutBytes) {
              expect(r.ok === false && r.error.code).toBe('OUTPUT_TOO_LARGE');
              expect(runner.last.kills[0]?.signal).toBe('SIGTERM');
            } else {
              expect(r.ok).toBe(true);
              expect(runner.last.kills).toHaveLength(0);
              if (r.ok) expect(r.stdout.reduce((a, c) => a + c.length, 0)).toBe(total);
            }
          });
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  // Feature: storybook-intelligence, Property 20: Error details never leak secrets or the full prompt
  it('Property 20: Error details never leak secrets or the full prompt', async () => {
    const tick = counter('P20');
    const secretArb = fc
      .stringMatching(/^[A-Za-z0-9_]{8,40}$/)
      .map((s) => `sk_${s}`);
    const promptArb20 = fc.string({ minLength: 12, maxLength: 80 });
    const failures = ['nonzero', 'enoent', 'spawn', 'timeout', 'abort', 'overflow'] as const;

    const strings = (v: unknown, out: string[] = []): string[] => {
      if (typeof v === 'string') out.push(v);
      else if (Array.isArray(v)) v.forEach((x) => strings(x, out));
      else if (v && typeof v === 'object') Object.values(v).forEach((x) => strings(x, out));
      return out;
    };

    await fc.assert(
      fc.asyncProperty(
        promptArb20,
        fc.array(secretArb, { minLength: 1, maxLength: 4 }),
        fc.constantFrom(...failures),
        fc.array(fc.string({ maxLength: 20 }), { maxLength: 4 }),
        async (prompt, secrets, failure, noise) => {
          tick();
          const env: Record<string, string> = {};
          secrets.forEach((s, i) => (env[`WP_SECRET_${i}`] = s));
          await withFakeTimers(async () => {
            const runner = new FakeProcessRunner();
            const ac = new AbortController();
            const p = invokeAgent(
              prompt,
              { env, signal: ac.signal, timeoutMs: 100, killGraceMs: 10, maxStdoutBytes: 4 },
              runner,
            );
            const echo = [...noise, prompt, ...secrets, ...noise].join(' ');
            const proc = runner.last;
            proc.emitStderr(`${echo} ${echo}`);
            switch (failure) {
              case 'nonzero':
                proc.emitExit(1);
                break;
              case 'enoent':
                proc.emitError(errnoError('ENOENT', `spawn ${secrets[0]} ${prompt} ENOENT`));
                break;
              case 'spawn':
                proc.emitError(errnoError('EACCES', `spawn ${secrets[0]} ${prompt} EACCES`));
                break;
              case 'timeout':
                break;
              case 'abort':
                ac.abort();
                break;
              case 'overflow':
                proc.emitStdout('overflow!');
                break;
            }
            await vi.advanceTimersByTimeAsync(1000);
            const r = await p;
            expect(r.ok).toBe(false);
            if (r.ok) return;
            const all = [...strings(r.error.details), JSON.stringify(r.error.details), r.error.message];
            for (const s of all) {
              expect(s.includes(prompt)).toBe(false);
              for (const sec of secrets) expect(s.includes(sec)).toBe(false);
            }
          });
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });
});
