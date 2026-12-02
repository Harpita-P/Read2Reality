// ScribeRecognizer: ElevenLabs Scribe realtime (`scribe_v3_live`) straight from the browser, using a
// single-use token minted by POST /api/speech/token (the API key never reaches the browser).
// Privacy: audio goes only to ElevenLabs while a start() is active; nothing is stored here. No
// keyterms or prompts are sent. Never throws: failures set state 'error' and emit 'error'.
import { CommitStrategy, RealtimeEvents, Scribe, type RealtimeConnection } from '@elevenlabs/client';
import { createSpeechEmitter, type SpeechRecognizer, type SpeechState } from './SpeechRecognizer';

export const SPEECH_TOKEN_URL = '/api/speech/token';
export const SCRIBE_MODEL_ID = 'scribe_v3_live';
/** Silence that closes an utterance. Children read slowly, so this is longer than the default feel. */
const VAD_SILENCE_SECONDS = 1.2;

export interface ScribeRecognizerOptions {
  tokenUrl?: string;
  fetch?: typeof fetch;
}

export function createScribeRecognizer(options: ScribeRecognizerOptions = {}): SpeechRecognizer {
  const tokenUrl = options.tokenUrl ?? SPEECH_TOKEN_URL;
  const emitter = createSpeechEmitter();
  let state: SpeechState = 'off';
  let connection: RealtimeConnection | undefined;
  /** Bumped by every start/stop so late callbacks of an older run are ignored. */
  let run = 0;
  let segment = 0;

  const setState = (next: SpeechState): void => {
    if (next === state) return;
    state = next;
    emitter.emit('state', next);
  };

  const closeConnection = (): void => {
    const c = connection;
    connection = undefined;
    try {
      c?.close(); // also stops the microphone stream
    } catch {
      // Already closed.
    }
  };

  const fail = (code: string): void => {
    run++;
    closeConnection();
    emitter.emit('error', { code });
    setState('error');
  };

  async function fetchToken(): Promise<string> {
    const doFetch = options.fetch ?? globalThis.fetch.bind(globalThis);
    const res = await doFetch(tokenUrl, { method: 'POST', cache: 'no-store' });
    const body = (await res.json().catch(() => undefined)) as { token?: unknown; error?: { code?: string } } | undefined;
    if (!res.ok || typeof body?.token !== 'string' || body.token.length === 0) {
      throw new Error(body?.error?.code ?? `TOKEN_HTTP_${res.status}`);
    }
    return body.token;
  }

  return {
    get state() {
      return state;
    },
    on: emitter.on,

    async start() {
      if (state === 'connecting' || state === 'listening') return;
      const myRun = ++run;
      segment = 0;
      setState('connecting');
      try {
        const token = await fetchToken(); // fresh token per start: they are single-use
        if (myRun !== run) return; // stopped while fetching
        const conn = Scribe.connect({
          token,
          modelId: SCRIBE_MODEL_ID,
          commitStrategy: CommitStrategy.VAD,
          vadSilenceThresholdSecs: VAD_SILENCE_SECONDS,
          microphone: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        });
        connection = conn;
        const current = (): boolean => myRun === run && connection === conn;

        conn.on(RealtimeEvents.SESSION_STARTED, () => {
          if (current()) setState('listening');
        });
        conn.on(RealtimeEvents.PARTIAL_TRANSCRIPT, (m) => {
          if (current()) emitter.emit('partial', { segmentId: `s${segment}`, text: m.text, committed: false });
        });
        conn.on(RealtimeEvents.COMMITTED_TRANSCRIPT, (m) => {
          if (!current()) return;
          const segmentId = `s${segment}`;
          segment++; // the next utterance starts a new segment
          emitter.emit('committed', { segmentId, text: m.text, committed: true });
        });
        conn.on(RealtimeEvents.ERROR, () => {
          if (current()) fail('SCRIBE_ERROR');
        });
        conn.on(RealtimeEvents.CLOSE, () => {
          if (!current()) return;
          // Unexpected close (we clear `connection` before closing on purpose).
          run++;
          connection = undefined;
          setState('off');
        });
      } catch (err) {
        if (myRun !== run) return;
        console.warn('[WonderPages] speech start failed:', err instanceof Error ? err.message : String(err));
        fail('SPEECH_UNAVAILABLE');
      }
    },

    commit() {
      try {
        connection?.commit();
      } catch {
        // Not connected or throttled: the caller falls back to the last partial.
      }
    },

    stop() {
      run++;
      closeConnection();
      setState('off');
    },
  };
}
