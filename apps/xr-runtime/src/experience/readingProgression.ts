// readingProgression: live reading aloud (Spec 6). Feeds transcripts from a SpeechRecognizer into a
// per-sentence ReadingTracker, paints the result on the sentence panel (green/red words), and
// advances the director shortly after a sentence is read completely. Matching decisions live in
// `@wonderpages/xr-behaviors`; this file only wires. Nothing here depends on a particular book.
//
// Privacy: the microphone is opened only by `start()` (the mic button or the debug hook) and is
// released by `stop()`, `dispose()`, XR `sessionend`, `visibilitychange` to hidden and `pagehide`.
import { createReadingTracker, type ReadingTracker } from '@wonderpages/xr-behaviors';
import type { SceneDirector } from '../director/SceneDirector';
import type { SoundPlayer } from '../audio/SoundPlayer';
import type { SpeechRecognizer, SpeechState, TranscriptEvent } from '../speech/SpeechRecognizer';
import type { ReadingMark, SentencePanel } from '../ui/SentencePanel';

export const COMPLETION_DELAY_MS = 1200;
/** Ignore transcripts for this long after a Listen sound ends (its tail can still reach the mic). */
export const SOUND_ECHO_TAIL_MS = 600;
export const LISTENING_STATUS = 'Listening…';
export const UNAVAILABLE_STATUS = "Let's keep exploring!";
export const COMPLETE_STATUS = 'Great reading! 🎉';

export interface ReadingProgressionOptions {
  director: Pick<SceneDirector, 'on' | 'next' | 'getState'>;
  panel: Pick<SentencePanel, 'setReadingMarks' | 'setStatus'>;
  recognizer: SpeechRecognizer;
  soundPlayer?: Pick<SoundPlayer, 'isPlaying' | 'on'>;
  /** Mirrors the recognizer state onto the mic button. */
  onSpeechState?(state: SpeechState): void;
  /** Subscribes to XR `sessionend`; returns the unsubscribe. */
  onSessionEnd?(listener: () => void): () => void;
  /** Called (after the completion delay) when the last sentence has been read completely. */
  onPageRead?(): void;
  completionDelayMs?: number;
  now?: () => number;
}

export interface ReadingProgression {
  start(): Promise<void>;
  stop(): void;
  /**
   * Stops the microphone and parks the current sentence's progress: when the director shows the same
   * sentence again (after a Word Discovery) the tracker and its marks come back instead of resetting.
   */
  holdProgress(): void;
  toggle(): Promise<void>;
  readonly state: SpeechState;
  dispose(): void;
}

const wordCount = (text: string): number => text.split(/\s+/).filter(Boolean).length;
const dropWords = (text: string, n: number): string => text.split(/\s+/).filter(Boolean).slice(n).join(' ');

export function createReadingProgression(options: ReadingProgressionOptions): ReadingProgression {
  const { director, panel, recognizer } = options;
  const delay = options.completionDelayMs ?? COMPLETION_DELAY_MS;
  const now = options.now ?? (() => Date.now());

  let tracker: ReadingTracker | undefined;
  /** Bumped on every sentence change; late work from an older sentence compares against it. */
  let epoch = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let finished = false;
  let unavailable = false;
  let disposed = false;
  /** Segments that started before the current sentence (or were echo): words already spoken to skip. */
  const skip = new Map<string, number>();
  let lastSeen: { segmentId: string; words: number } | undefined;
  let soundEndedAt = -Infinity;

  const clearTimer = (): void => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };

  const idleStatus = (): string | undefined =>
    unavailable ? UNAVAILABLE_STATUS : recognizer.state === 'listening' ? LISTENING_STATUS : undefined;

  const showMarks = (): void => {
    if (!tracker) return;
    const snap = tracker.snapshot();
    const marks: ReadingMark[] = snap.words.flatMap((w) =>
      w.status === 'pending' ? [] : [{ start: w.start, end: w.end, status: w.status }],
    );
    // Violet current word: only while listening, sentence not complete, and not already red.
    const cur = snap.words[snap.currentIndex];
    if (recognizer.state === 'listening' && !snap.complete && cur && cur.status !== 'incorrect') {
      marks.push({ start: cur.start, end: cur.end, status: 'current' });
    }
    panel.setReadingMarks(marks);
  };

  /** Progress parked by `holdProgress()` (Word Discovery) for the sentence that was on screen. */
  let held: { sentenceId: string | undefined; tracker: ReadingTracker | undefined; finished: boolean } | undefined;

  const offReady = director.on('sentence-ready', (state) => {
    epoch++;
    clearTimer();
    finished = false;
    // Whatever the child was still saying belongs to the sentence that just left.
    if (lastSeen) skip.set(lastSeen.segmentId, lastSeen.words);
    if (held && held.sentenceId === state.sentenceId && held.tracker && state.text) {
      // Back from a Discovery: the same sentence returns with its green/red words intact.
      tracker = held.tracker;
      finished = held.finished;
    } else {
      tracker = state.text ? createReadingTracker(state.text) : undefined;
    }
    held = undefined;
    panel.setReadingMarks([]);
    showMarks();
    panel.setStatus(idleStatus());
  });
  const offWill = director.on('sentence-will-change', () => {
    epoch++;
    clearTimer();
  });

  const soundPlaying = (): boolean =>
    (options.soundPlayer?.isPlaying() ?? false) || now() - soundEndedAt < SOUND_ECHO_TAIL_MS;
  const offEnded = options.soundPlayer?.on('ended', () => {
    soundEndedAt = now();
  });

  const handle = (e: TranscriptEvent, atEpoch: number): void => {
    if (atEpoch !== epoch || disposed) return; // a result for a sentence that is no longer shown
    console.log(`[WonderPages] speech ${e.committed ? 'committed' : 'partial'}:`, e.text);
    lastSeen = { segmentId: e.segmentId, words: wordCount(e.text) };
    if (soundPlaying()) {
      skip.set(e.segmentId, lastSeen.words); // our own Listen sound, not the child
      return;
    }
    if (!tracker || finished) return;
    const skipped = skip.get(e.segmentId) ?? 0;
    const text = skipped > 0 ? dropWords(e.text, skipped) : e.text;
    if (!text) return;
    const { events } = tracker.feed({ text, segmentId: e.segmentId, final: e.committed });
    showMarks();
    if (!events.some((ev) => ev.type === 'complete')) return;

    finished = true;
    const st = director.getState();
    if (st.index >= st.count - 1) {
      panel.setStatus(COMPLETE_STATUS); // last sentence: celebrate, stay put
      if (options.onPageRead) {
        const lastEpoch = epoch;
        clearTimer();
        timer = setTimeout(() => {
          timer = undefined;
          if (disposed || lastEpoch !== epoch) return;
          options.onPageRead?.();
        }, delay);
      }
      return;
    }
    const scheduledEpoch = epoch;
    clearTimer();
    timer = setTimeout(() => {
      timer = undefined;
      if (disposed || scheduledEpoch !== epoch) return;
      void director.next(); // the mic stays on; sentence-ready resets the tracker
    }, delay);
  };

  const offPartial = recognizer.on('partial', (e) => handle(e, epoch));
  const offCommitted = recognizer.on('committed', (e) => handle(e, epoch));
  const offError = recognizer.on('error', (e) => {
    console.warn(`[WonderPages] speech unavailable (${e.code})`);
    unavailable = true;
    panel.setStatus(UNAVAILABLE_STATUS);
  });
  const offState = recognizer.on('state', (s) => {
    options.onSpeechState?.(s);
    showMarks(); // violet appears on listening, disappears on off/error/connecting
    if (s === 'listening') {
      unavailable = false;
      panel.setStatus(LISTENING_STATUS);
    } else if (s === 'off') {
      // Mic off (by the user, or the page hiding): drop any pending auto-advance.
      clearTimer();
      if (!finished) panel.setStatus(idleStatus());
    }
  });

  const stop = (): void => {
    recognizer.stop();
  };
  const onVisibility = (): void => {
    if (document.visibilityState === 'hidden') stop();
  };
  document.addEventListener('visibilitychange', onVisibility);
  window.addEventListener('pagehide', stop);
  const offSessionEnd = options.onSessionEnd?.(stop);

  return {
    async start() {
      unavailable = false;
      await recognizer.start();
    },
    stop,
    holdProgress() {
      held = { sentenceId: director.getState().sentenceId, tracker, finished };
      stop();
    },
    async toggle() {
      if (recognizer.state === 'off' || recognizer.state === 'error') {
        unavailable = false;
        await recognizer.start();
      } else {
        stop();
      }
    },
    get state() {
      return recognizer.state;
    },
    dispose() {
      if (disposed) return;
      stop();
      disposed = true;
      clearTimer();
      offReady();
      offWill();
      offEnded?.();
      offPartial();
      offCommitted();
      offError();
      offState();
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', stop);
      offSessionEnd?.();
    },
  };
}
