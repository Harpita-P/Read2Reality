// Plays sounds from a Resolved_Package sound manifest with Web Audio.
// One voice at a time, a 50 ms fade-out when a new sound replaces the old one, lazy decode with a
// per-sound buffer cache. Quest Browser blocks audio without a user gesture, so nothing here starts
// on its own: `unlock()` must be called from the XR session-start handler (and from later user
// interactions), and `play()` only ever reports `blocked` when the context is not running.
import type { SoundManifest } from '@wonderpages/shared';

export type PlayResult = 'playing' | 'blocked' | 'unavailable';
export type SoundPlayerEvent = 'ended' | 'blocked';

export const DEFAULT_GAIN = 0.6;
export const FADE_SECONDS = 0.05;

// Minimal structural slices of the Web Audio API, so tests can inject fakes.
export interface AudioParamLike {
  value: number;
  cancelScheduledValues(startTime: number): unknown;
  setValueAtTime(value: number, startTime: number): unknown;
  linearRampToValueAtTime(value: number, endTime: number): unknown;
}
export interface AudioNodeLike {
  connect(destination: unknown): unknown;
  disconnect(): void;
}
export interface GainNodeLike extends AudioNodeLike {
  gain: AudioParamLike;
}
export interface AudioBufferSourceLike extends AudioNodeLike {
  buffer: unknown;
  onended: (() => void) | null;
  start(when?: number, offset?: number): void;
  stop(when?: number): void;
}
export interface AudioContextLike {
  readonly state: string;
  readonly currentTime: number;
  readonly destination: unknown;
  resume(): Promise<void>;
  close(): Promise<void>;
  createGain(): GainNodeLike;
  createBufferSource(): AudioBufferSourceLike;
  decodeAudioData(data: ArrayBuffer): Promise<unknown>;
}
export type SoundFetch = (url: string) => Promise<{ ok: boolean; status: number; arrayBuffer(): Promise<ArrayBuffer> }>;

export interface SoundPlayerOptions {
  /** Creates the context. Defaults to `new AudioContext()` (or the webkit-prefixed one). */
  createContext?: () => AudioContextLike;
  /** Defaults to the global `fetch`. */
  fetch?: SoundFetch;
}

export interface SoundPlayer {
  /** Create and resume the audio context. Call from a user-gesture handler. Never throws. */
  unlock(): Promise<void>;
  /** Record the manifest URLs. Decoding happens lazily on first `play`. */
  load(manifest: SoundManifest): void;
  /**
   * `playing` when a voice started, `blocked` when the context is not running, `unavailable` when the
   * id is unknown, the sound failed to load or decode, the player is disposed, or `stop`/`dispose`
   * was called while this request was still loading.
   */
  play(soundId: string): Promise<PlayResult>;
  stop(): void;
  /** True while a voice is audible (used to ignore the microphone hearing our own sound). */
  isPlaying(): boolean;
  /** Id of the voice that is currently audible, or null. */
  currentId(): string | null;
  /** Seconds since the current voice started (audio-clock time), or null when none is playing. */
  position(): number | null;
  /** Clamps to [0, 1]. NaN is ignored. */
  setGain(gain: number): void;
  on(event: SoundPlayerEvent, handler: (soundId: string) => void): () => void;
  dispose(): void;
}

export function clampGain(gain: number): number {
  if (Number.isNaN(gain)) return DEFAULT_GAIN;
  return Math.min(1, Math.max(0, gain));
}

interface Voice {
  soundId: string;
  source: AudioBufferSourceLike;
  gain: GainNodeLike;
  fading: boolean;
  /** `AudioContext.currentTime` when the voice started. */
  startedAt: number;
}

function defaultCreateContext(): AudioContextLike | null {
  const g = globalThis as unknown as {
    AudioContext?: new () => AudioContextLike;
    webkitAudioContext?: new () => AudioContextLike;
  };
  const Ctor = g.AudioContext ?? g.webkitAudioContext;
  return Ctor ? new Ctor() : null;
}

export function createSoundPlayer(options: SoundPlayerOptions = {}): SoundPlayer {
  const createContext = options.createContext ?? defaultCreateContext;
  const doFetch: SoundFetch =
    options.fetch ?? ((url) => (globalThis.fetch as unknown as SoundFetch)(url));

  let ctx: AudioContextLike | null = null;
  let master: GainNodeLike | null = null;
  let gain = DEFAULT_GAIN;
  let disposed = false;
  let cancelEpoch = 0;
  let current: Voice | null = null;
  const voices = new Set<Voice>();

  let urls = new Map<string, string>();
  const buffers = new Map<string, unknown>();
  const pending = new Map<string, Promise<unknown | null>>();
  const unavailable = new Set<string>();
  const listeners: Record<SoundPlayerEvent, Set<(id: string) => void>> = {
    ended: new Set(),
    blocked: new Set(),
  };

  function emit(event: SoundPlayerEvent, soundId: string): void {
    for (const h of [...listeners[event]]) {
      try {
        h(soundId);
      } catch {
        // A listener error must not break playback.
      }
    }
  }

  function ensureContext(): AudioContextLike | null {
    if (ctx || disposed) return ctx;
    try {
      ctx = createContext();
      if (ctx) {
        master = ctx.createGain();
        master.gain.value = gain;
        master.connect(ctx.destination);
      }
    } catch {
      ctx = null;
      master = null;
    }
    return ctx;
  }

  async function resume(): Promise<void> {
    if (!ctx || ctx.state === 'running') return;
    try {
      await ctx.resume();
    } catch {
      // Still blocked; callers check `ctx.state`.
    }
  }

  function fadeOut(voice: Voice): void {
    if (voice.fading) return;
    voice.fading = true;
    if (current === voice) current = null;
    try {
      const now = ctx?.currentTime ?? 0;
      const p = voice.gain.gain;
      p.cancelScheduledValues(now);
      p.setValueAtTime(p.value, now);
      p.linearRampToValueAtTime(0, now + FADE_SECONDS);
      voice.source.stop(now + FADE_SECONDS);
    } catch {
      // Source may already have ended.
    }
  }

  function releaseVoice(voice: Voice): void {
    voices.delete(voice);
    try {
      voice.source.disconnect();
      voice.gain.disconnect();
    } catch {
      // Already disconnected.
    }
  }

  async function decode(soundId: string, url: string): Promise<unknown | null> {
    const cached = buffers.get(soundId);
    if (cached) return cached;
    const inFlight = pending.get(soundId);
    if (inFlight) return inFlight;
    const task = (async () => {
      try {
        const res = await doFetch(url);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.arrayBuffer();
        const buffer = await ctx!.decodeAudioData(data);
        if (urls.get(soundId) === url) buffers.set(soundId, buffer);
        return buffer;
      } catch {
        if (urls.get(soundId) === url) unavailable.add(soundId);
        return null;
      } finally {
        pending.delete(soundId);
      }
    })();
    pending.set(soundId, task);
    return task;
  }

  return {
    async unlock() {
      if (disposed) return;
      try {
        ensureContext();
        await resume();
      } catch {
        // Never throws.
      }
    },

    load(manifest) {
      const next = new Map<string, string>();
      for (const [id, entry] of Object.entries(manifest)) next.set(id, entry.url);
      for (const [id, url] of urls) {
        if (next.get(id) !== url) {
          buffers.delete(id);
          unavailable.delete(id);
        }
      }
      urls = next;
    },

    async play(soundId) {
      if (disposed) return 'unavailable';
      const url = urls.get(soundId);
      if (url === undefined || unavailable.has(soundId)) return 'unavailable';

      if (!ensureContext() || !ctx) {
        emit('blocked', soundId);
        return 'blocked';
      }
      if (ctx.state !== 'running') {
        await resume();
        if (disposed) return 'unavailable';
        if (ctx.state !== 'running') {
          emit('blocked', soundId);
          return 'blocked';
        }
      }

      const epoch = cancelEpoch;
      const buffer = await decode(soundId, url);
      if (buffer === null) return 'unavailable';
      if (disposed || epoch !== cancelEpoch || !ctx || !master) return 'unavailable';

      if (current) fadeOut(current);

      try {
        const source = ctx.createBufferSource();
        const voiceGain = ctx.createGain();
        voiceGain.gain.value = 1;
        source.buffer = buffer;
        source.connect(voiceGain);
        voiceGain.connect(master);
        const voice: Voice = { soundId, source, gain: voiceGain, fading: false, startedAt: ctx.currentTime };
        source.onended = () => {
          const wasCurrent = current === voice;
          if (wasCurrent) current = null;
          releaseVoice(voice);
          if (wasCurrent) emit('ended', soundId);
        };
        voices.add(voice);
        current = voice;
        source.start(0, 0);
        return 'playing';
      } catch {
        return 'unavailable';
      }
    },

    stop() {
      cancelEpoch++;
      if (current) fadeOut(current);
    },

    isPlaying() {
      return current !== null;
    },
    currentId() {
      return current?.soundId ?? null;
    },
    position() {
      return current && ctx ? Math.max(0, ctx.currentTime - current.startedAt) : null;
    },

    setGain(g) {
      if (Number.isNaN(g)) return;
      gain = clampGain(g);
      if (master) master.gain.value = gain;
    },

    on(event, handler) {
      listeners[event].add(handler);
      return () => {
        listeners[event].delete(handler);
      };
    },

    dispose() {
      if (disposed) return;
      disposed = true;
      cancelEpoch++;
      current = null;
      for (const voice of [...voices]) {
        voice.source.onended = null;
        try {
          voice.source.stop();
        } catch {
          // Not started or already stopped.
        }
        releaseVoice(voice);
      }
      buffers.clear();
      pending.clear();
      unavailable.clear();
      urls = new Map();
      listeners.ended.clear();
      listeners.blocked.clear();
      const closing = ctx;
      ctx = null;
      master = null;
      closing?.close().catch(() => undefined);
    },
  };
}
