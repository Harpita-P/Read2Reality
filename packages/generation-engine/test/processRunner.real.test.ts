import { chmodSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { NodeProcessRunner } from '../src/analysis/cli/processRunner';
import { analyzeStory } from '../src/analysis/service';
import { SAMPLE_STORY } from './support/serviceHarness';
import { waitForNoChildHandles } from './support/childHandles';

// Sanity checks against real subprocesses (node itself; never kiro-cli, no shell, no network).
const posix = process.platform !== 'win32';

function run(args: string[]) {
  const proc = new NodeProcessRunner().start({ executable: process.execPath, args });
  const out: Buffer[] = [];
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
    proc.onExit((code, signal) => resolve({ code, signal }));
  });
  proc.onStdout((c) => out.push(Buffer.from(c)));
  return { proc, out, exited };
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe.skipIf(!posix)('NodeProcessRunner with a real process', () => {
  it('delivers all stdout and the exit code', async () => {
    const { proc, out, exited } = run(['-e', 'process.stdout.write("hello"); process.exit(3)']);
    const r = await exited;
    proc.removeAllListeners();
    expect(Buffer.concat(out).toString()).toBe('hello');
    expect(r).toEqual({ code: 3, signal: null });
  });

  it('reports ENOENT through onError for a missing executable', async () => {
    const proc = new NodeProcessRunner().start({ executable: '/nonexistent/wp-tool', args: [] });
    const err = await new Promise<NodeJS.ErrnoException>((resolve) => proc.onError(resolve));
    proc.removeAllListeners();
    expect(err.code).toBe('ENOENT');
  });

  it('kills the whole process group, leaving no orphan child', async () => {
    const script = `
      const { spawn } = require('node:child_process');
      const c = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore' });
      process.stdout.write(String(c.pid) + '\\n');
      setInterval(()=>{},1000);
    `;
    const { proc, out, exited } = run(['-e', script]);
    let grandchild = NaN;
    for (let i = 0; i < 200 && Number.isNaN(grandchild); i++) {
      await new Promise((r) => setTimeout(r, 25));
      const m = /^(\d+)\n/.exec(Buffer.concat(out).toString());
      if (m) grandchild = Number(m[1]);
    }
    expect(Number.isNaN(grandchild)).toBe(false);
    expect(alive(grandchild)).toBe(true);

    proc.kill('SIGTERM');
    const r = await exited;
    proc.removeAllListeners();
    expect(r.signal).toBe('SIGTERM');

    let dead = false;
    for (let i = 0; i < 100 && !dead; i++) {
      dead = !alive(grandchild);
      if (!dead) await new Promise((res) => setTimeout(res, 25));
    }
    if (!dead) process.kill(grandchild, 'SIGKILL');
    expect(dead).toBe(true);
  }, 15_000);

  it('analyzeStory with the real runner leaves no child handles once polled', async () => {
    const fake = resolve(__dirname, 'support/fake-kiro-cli.mjs');
    chmodSync(fake, 0o755);
    const result = await analyzeStory(SAMPLE_STORY, { executable: fake, timeoutMs: 20_000 });
    if (!result.ok) throw new Error(JSON.stringify(result.error));
    expect(result.ok).toBe(true);
    const settle = await waitForNoChildHandles(1000);
    console.info('[HANDLES] ' + JSON.stringify(settle));
    expect(settle.final).toBe(0);
  }, 30_000);
});
