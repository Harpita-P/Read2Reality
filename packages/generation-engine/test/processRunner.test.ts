import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const spawnMock = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', () => ({ spawn: spawnMock }));

import { NodeProcessRunner } from '../src/analysis/cli/processRunner';

class FakeChild extends EventEmitter {
  pid: number | undefined = 4321;
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  stdin = null;
  kill = vi.fn();
}

describe('NodeProcessRunner spawn configuration', () => {
  let child: FakeChild;
  beforeEach(() => {
    child = new FakeChild();
    spawnMock.mockReset();
    spawnMock.mockReturnValue(child);
  });
  afterEach(() => {
  vi.restoreAllMocks();
});

  it('spawns without a shell and passes executable, args, cwd and env through exactly', () => {
    const args = ['--a', 'prompt with $(rm -rf /) ; && `x`'];
    const env = { FOO: 'bar' };
    new NodeProcessRunner().start({ executable: '/bin/tool', args, cwd: '/work', env });
    expect(spawnMock).toHaveBeenCalledTimes(1);
    const [exe, passedArgs, opts] = spawnMock.mock.calls[0]!;
    expect(exe).toBe('/bin/tool');
    expect(passedArgs).toEqual(args);
    expect(opts.shell).toBe(false);
    expect(opts.cwd).toBe('/work');
    expect(opts.env).toBe(env);
    expect(opts.detached).toBe(process.platform !== 'win32');
  });

  it.skipIf(process.platform === 'win32')('signals the process group with a negative pid on POSIX', () => {
    const killSpy = vi.spyOn(process, 'kill').mockImplementation(() => true);
    const p = new NodeProcessRunner().start({ executable: 'x', args: [] });
    p.kill('SIGTERM');
    p.kill('SIGKILL');
    expect(killSpy).toHaveBeenNthCalledWith(1, -4321, 'SIGTERM');
    expect(killSpy).toHaveBeenNthCalledWith(2, -4321, 'SIGKILL');
    expect(child.kill).not.toHaveBeenCalled();
  });

  it('swallows an already-gone process when killing', () => {
    vi.spyOn(process, 'kill').mockImplementation(() => {
      throw Object.assign(new Error('gone'), { code: 'ESRCH' });
    });
    child.kill.mockImplementation(() => {
      throw new Error('gone');
    });
    const p = new NodeProcessRunner().start({ executable: 'x', args: [] });
    expect(() => p.kill('SIGTERM')).not.toThrow();
  });

  it('delivers events and detaches every listener on removeAllListeners', () => {
    const p = new NodeProcessRunner().start({ executable: 'x', args: [] });
    const out = vi.fn();
    const err = vi.fn();
    const exit = vi.fn();
    const error = vi.fn();
    p.onStdout(out);
    p.onStderr(err);
    p.onExit(exit);
    p.onError(error);
    child.stdout.emit('data', Buffer.from('a'));
    child.stderr.emit('data', Buffer.from('b'));
    child.emit('close', 3, null);
    child.emit('error', new Error('e'));
    expect(out).toHaveBeenCalledTimes(1);
    expect(err).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledWith(3, null);
    expect(error).toHaveBeenCalledTimes(1);

    p.removeAllListeners();
    child.stdout.emit('data', Buffer.from('a'));
    child.stderr.emit('data', Buffer.from('b'));
    child.emit('close', 0, null);
    expect(out).toHaveBeenCalledTimes(1);
    expect(err).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledTimes(1);
    // A late error must not throw as an unhandled 'error' event.
    expect(() => child.emit('error', new Error('late'))).not.toThrow();
    expect(error).toHaveBeenCalledTimes(1);
  });
});
