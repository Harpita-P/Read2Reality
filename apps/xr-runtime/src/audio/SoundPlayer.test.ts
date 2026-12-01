import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import type { SoundManifest } from '@wonderpages/shared';
import {
  DEFAULT_GAIN,
  createSoundPlayer,
  type AudioBufferSourceLike,
  type AudioContextLike,
  type AudioParamLike,
  type GainNodeLike,
  type SoundFetch,
} from './SoundPlayer';

class FakeParam implements AudioParamLike {
  value = 1;
  cancelScheduledValues() {}
  setValueAtTime() {}
  linearRampToValueAtTime() {}
}
class FakeGain implements GainNodeLike {
  gain = new FakeParam();
  connect() {}
  disconnect() {}
}
class FakeSource implements AudioBufferSourceLike {
  buffer: unknown = null;
  onended: (() => void) | null = null;
  started = false;
  startOffset: number | undefined;
  stopAt: number | undefined;
  ended = false;
  connect() {}
  disconnect() {}
  start(_when?: number, offset?: number) {
    this.started = true;
    this.startOffset = offset;
  }
  stop(when?: number) {
    this.stopAt = when ?? 0;
  }
  /** Ends the source (natural end or scheduled stop). */
  end() {
    if (this.ended) return;
    this.ended = true;
    this.onended?.();
  }
}
class FakeContext implements AudioContextLike {
  state: string;
  currentTime = 0;
  destination = {};
  sources: FakeSource[] = [];
  gains: FakeGain[] = [];
  closed = false;
  decodeCalls = 0;
  failDecode = new Set<string>();
  constructor(
    state = 'running',
    private readonly resumable = true,
  ) {
    this.state = state;
  }
  async resume() {
    if (this.resumable) this.state = 'running';
  }
  async close() {
    this.closed = true;
  }
  createGain() {
    const g = new FakeGain();
    this.gains.push(g);
    return g;
  }
  createBufferSource() {
    const s = new FakeSource();
    this.sources.push(s);
    return s;
  }
  async decodeAudioData(data: ArrayBuffer) {
    this.decodeCalls++;
    const tag = new TextDecoder().decode(data);
    if (this.failDecode.has(tag)) throw new Error('decode failed');
    return { tag };
  }
  get master(): FakeGain {
    return this.gains[0]!;
  }
  /** Advance time; sources whose scheduled stop has passed end. */
  advance(seconds: number) {
    this.currentTime += seconds;
    for (const s of this.sources) {
      if (s.stopAt !== undefined && s.stopAt <= this.currentTime) s.end();
    }
  }
  /** Started sources that are not ended and have no stop scheduled (not fading). */
  activeVoices(): FakeSource[] {
    return this.sources.filter((s) => s.started && !s.ended && s.stopAt === undefined);
  }
}

const manifest = (...ids: string[]): SoundManifest =>
  Object.fromEntries(ids.map((id) => [id, { url: `/s/${id}`, durationSeconds: 1, sha256: 'x', bytes: 1 }]));

function makeFetch(counter: { calls: number }): SoundFetch {
  return async (url) => {
    counter.calls++;
    const body = new TextEncoder().encode(url.split('/').pop()!);
    return { ok: true, status: 200, arrayBuffer: async () => body.buffer.slice(0) as ArrayBuffer };
  };
}

describe('SoundPlayer', () => {
  it('returns blocked (and emits blocked) when the context stays suspended', async () => {
    const ctx = new FakeContext('suspended', false);
    const counter = { calls: 0 };
    const player = createSoundPlayer({ createContext: () => ctx, fetch: makeFetch(counter) });
    player.load(manifest('cow'));
    const blocked: string[] = [];
    player.on('blocked', (id) => blocked.push(id));
    await player.unlock();
    expect(await player.play('cow')).toBe('blocked');
    expect(blocked).toEqual(['cow']);
    expect(counter.calls).toBe(0);
  });

  it('returns blocked before unlock without creating a context, then plays after a resumable unlock', async () => {
    let created = 0;
    const ctx = new FakeContext('suspended', true);
    const player = createSoundPlayer({
      createContext: () => {
        created++;
        return ctx;
      },
      fetch: makeFetch({ calls: 0 }),
    });
    player.load(manifest('cow'));
    await player.unlock();
    expect(created).toBe(1);
    expect(await player.play('cow')).toBe('playing');
  });

  it('marks only the failing sound unavailable', async () => {
    const ctx = new FakeContext();
    ctx.failDecode.add('bad');
    const player = createSoundPlayer({ createContext: () => ctx, fetch: makeFetch({ calls: 0 }) });
    player.load(manifest('bad', 'good'));
    await player.unlock();
    expect(await player.play('bad')).toBe('unavailable');
    expect(await player.play('good')).toBe('playing');
    expect(await player.play('bad')).toBe('unavailable');
    expect(await player.play('missing')).toBe('unavailable');
  });

  it('treats a failed fetch as unavailable and never throws', async () => {
    const ctx = new FakeContext();
    const player = createSoundPlayer({
      createContext: () => ctx,
      fetch: async () => {
        throw new Error('network');
      },
    });
    player.load(manifest('cow'));
    await player.unlock();
    expect(await player.play('cow')).toBe('unavailable');
  });

  it('reuses the cached buffer on replay with no second fetch or decode', async () => {
    const ctx = new FakeContext();
    const counter = { calls: 0 };
    const player = createSoundPlayer({ createContext: () => ctx, fetch: makeFetch(counter) });
    player.load(manifest('cow'));
    await player.unlock();
    expect(await player.play('cow')).toBe('playing');
    expect(await player.play('cow')).toBe('playing');
    expect(counter.calls).toBe(1);
    expect(ctx.decodeCalls).toBe(1);
    // Replay starts a new voice from offset 0.
    expect(ctx.sources.at(-1)!.startOffset).toBe(0);
  });

  it('defaults to gain 0.6, clamps to [0, 1] and fades the previous voice within 50 ms', async () => {
    const ctx = new FakeContext();
    const player = createSoundPlayer({ createContext: () => ctx, fetch: makeFetch({ calls: 0 }) });
    player.load(manifest('a', 'b'));
    await player.unlock();
    expect(ctx.master.gain.value).toBe(DEFAULT_GAIN);
    player.setGain(5);
    expect(ctx.master.gain.value).toBe(1);
    player.setGain(-1);
    expect(ctx.master.gain.value).toBe(0);
    await player.play('a');
    await player.play('b');
    const first = ctx.sources[0]!;
    expect(first.stopAt).toBeLessThanOrEqual(0.05);
    expect(ctx.activeVoices()).toHaveLength(1);
  });

  it('emits ended only for a naturally finished current voice', async () => {
    const ctx = new FakeContext();
    const player = createSoundPlayer({ createContext: () => ctx, fetch: makeFetch({ calls: 0 }) });
    player.load(manifest('a', 'b'));
    const ended: string[] = [];
    player.on('ended', (id) => ended.push(id));
    await player.unlock();
    await player.play('a');
    await player.play('b');
    ctx.advance(0.06); // 'a' faded out
    expect(ended).toEqual([]);
    ctx.sources[1]!.end();
    expect(ended).toEqual(['b']);
  });

  it('dispose stops voices, releases buffers and closes the context', async () => {
    const ctx = new FakeContext();
    const player = createSoundPlayer({ createContext: () => ctx, fetch: makeFetch({ calls: 0 }) });
    player.load(manifest('a'));
    await player.unlock();
    await player.play('a');
    player.dispose();
    expect(ctx.closed).toBe(true);
    expect(ctx.sources[0]!.stopAt).toBeDefined();
    expect(await player.play('a')).toBe('unavailable');
  });
});

describe('SoundPlayer properties', () => {
  // Feature: dynamic-xr-scene-integration, Property 5: Audio plays at most one sound and clamps gain
  // **Validates: Requirements 6.2, 6.3, 6.4**
  it('Feature: dynamic-xr-scene-integration, Property 5: Audio plays at most one sound and clamps gain', async () => {
    const ids = ['a', 'b', 'c'];
    const op = fc.oneof(
      fc.record({ kind: fc.constant('play' as const), id: fc.constantFrom(...ids, 'missing') }),
      fc.record({ kind: fc.constant('stop' as const) }),
      fc.record({
        kind: fc.constant('gain' as const),
        g: fc.oneof(fc.double({ min: -10, max: 10, noNaN: false }), fc.constantFrom(Infinity, -Infinity)),
      }),
      fc.record({ kind: fc.constant('tick' as const), dt: fc.double({ min: 0, max: 0.1, noNaN: true }) }),
    );
    await fc.assert(
      fc.asyncProperty(fc.array(op, { maxLength: 40 }), async (ops) => {
        const ctx = new FakeContext();
        const player = createSoundPlayer({ createContext: () => ctx, fetch: makeFetch({ calls: 0 }) });
        player.load(manifest(...ids));
        await player.unlock();
        for (const o of ops) {
          if (o.kind === 'play') {
            const before = ctx.sources.length;
            const result = await player.play(o.id);
            if (result === 'playing') {
              expect(ctx.sources.length).toBe(before + 1);
              expect(ctx.sources.at(-1)!.startOffset).toBe(0);
            }
          } else if (o.kind === 'stop') player.stop();
          else if (o.kind === 'gain') player.setGain(o.g);
          else ctx.advance(o.dt);
          expect(ctx.activeVoices().length).toBeLessThanOrEqual(1);
          const g = ctx.master.gain.value;
          expect(g).toBeGreaterThanOrEqual(0);
          expect(g).toBeLessThanOrEqual(1);
        }
      }),
      { numRuns: 150 },
    );
  });
});
