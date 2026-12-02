// Provider-agnostic live speech recognition. Reading aloud (Spec 6) and See & Speak (Spec 7) both
// consume this interface; the provider behind it (ElevenLabs Scribe today) is an implementation detail.

export type SpeechState = 'off' | 'connecting' | 'listening' | 'error';

export interface TranscriptEvent {
  /** Groups the partials of one utterance; a new id starts after each commit. */
  segmentId: string;
  text: string;
  committed: boolean;
}

export interface SpeechErrorEvent {
  /** Neutral code for logs, never shown to the child. */
  code: string;
}

export interface SpeechEventMap {
  partial: TranscriptEvent;
  committed: TranscriptEvent;
  error: SpeechErrorEvent;
  state: SpeechState;
}

export interface SpeechRecognizer {
  readonly state: SpeechState;
  /** Opens the microphone and the transcription stream. Resolves when listening or failed; never throws. */
  start(): Promise<void>;
  /** Releases the microphone and the socket. Idempotent. */
  stop(): void;
  /** Asks the provider to finalize the utterance now (conversation Ask). Optional; a no-op when unsupported. */
  commit?(): void;
  on<E extends keyof SpeechEventMap>(event: E, listener: (payload: SpeechEventMap[E]) => void): () => void;
}

/** Small typed emitter shared by recognizer implementations. */
export function createSpeechEmitter(): {
  emit<E extends keyof SpeechEventMap>(event: E, payload: SpeechEventMap[E]): void;
  on: SpeechRecognizer['on'];
} {
  const listeners = new Map<string, Set<(payload: never) => void>>();
  return {
    emit(event, payload) {
      for (const l of [...(listeners.get(event) ?? [])]) {
        try {
          (l as (p: typeof payload) => void)(payload);
        } catch (err) {
          console.warn('[WonderPages] speech listener failed:', err instanceof Error ? err.message : String(err));
        }
      }
    },
    on(event, listener) {
      let set = listeners.get(event);
      if (!set) listeners.set(event, (set = new Set()));
      set.add(listener as (payload: never) => void);
      return () => void set.delete(listener as (payload: never) => void);
    },
  };
}
