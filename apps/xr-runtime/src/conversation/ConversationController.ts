// ConversationController: Talk to Me. One turn at a time, inside Word Discovery.
//
//   idle -> greeting (first press per character) -> listening -> thinking -> speaking -> idle
//   listening may also end in timeout (15 s) or idle (empty question); any active state may end in
//   cancelled or error. cancelled / error / timeout show a short friendly message, then idle.
//
// - The question is captured by its own speech-recognizer session (a new Scribe connection), with no
//   link to the reading tracker. "Ask" commits, waits up to `commitWaitMs` for the committed text and
//   otherwise uses the last partial. The recognizer is stopped on submit, cancel, timeout and error.
// - The turn is a same-origin POST to /api/conversation/turn. Every async continuation compares the
//   epoch it captured, so a response that arrives after a cancel is dropped. cancel() bumps the epoch.
// - The microphone is never open while the character speaks: audio and recognizer are mutually exclusive.
// - History lives in memory for the session only. Events never carry question or answer text.
// - Never throws: failures become the neutral error state.
import {
  CONVERSATION_CONFIG,
  type CharacterPackageEntry,
  type ConversationEvent,
  type ExperiencePackage,
  type NarrationWord,
} from '@wonderpages/shared';
import type { StorageLike } from '@wonderpages/xr-behaviors';
import { DEFAULT_GAIN } from '../audio/SoundPlayer';
import { createScribeRecognizer } from '../speech/ScribeRecognizer';
import type { SpeechRecognizer } from '../speech/SpeechRecognizer';
import { canTransition, FRIENDLY, type ConversationState } from './conversationState';

export const CONVERSATION_TURN_URL = '/api/conversation/turn';
export const CONVERSATION_STORAGE_PREFIX = 'wonderpages.conversation.';
export const MAX_STORED_CONVERSATION_EVENTS = 200;
/** How long a friendly message stays up before the Talk pill comes back. */
export const MESSAGE_MS = 2500;
/** A turn that has not answered after this long is abandoned (the agent itself times out at 20 s). */
const FETCH_TIMEOUT_MS = 40_000;
const MIN_TEXT_ONLY_MS = 3000;
const MS_PER_WORD = 420;

export interface ConversationSnapshot {
  readonly state: ConversationState;
  /** Increments on every visible change; the UI redraws when it differs from the version it drew. */
  readonly version: number;
  readonly characterId: string | undefined;
  /** What the recognizer has heard so far (committed parts plus the current partial). */
  readonly liveText: string;
  /** The submitted question, shown while thinking. */
  readonly question: string;
  /** The line in the speech bubble: greeting or answer. */
  readonly bubbleText: string;
  readonly bubbleWords: readonly NarrationWord[];
  /** Friendly message for error, timeout, cancelled and empty questions. */
  readonly message: string;
}

export interface ConversationController {
  readonly state: ConversationState;
  readonly snapshot: ConversationSnapshot;
  /** True when `characterId` has an enabled entry in the loaded package. */
  canTalk(characterId: string): boolean;
  /** Talk to Me. False when not idle or the character cannot talk. */
  talk(characterId: string): Promise<boolean>;
  /** Ask: finalizes the question and submits it. False when not listening or already submitting. */
  ask(): Promise<boolean>;
  /** Cancels recording, the request and playback. `silent` skips the friendly message (view closing). */
  cancel(reason?: 'user' | 'exit'): void;
  /** Seconds into the current spoken line, or -1 when no audio is playing. */
  playbackTime(): number;
  events(): ConversationEvent[];
  dispose(): void;
}

export interface ConversationControllerOptions {
  bookId: string;
  pageId: string;
  getPackage(): ExperiencePackage | undefined;
  /** Stops Read Aloud, Listen sounds and (as a guard) the reading microphone. */
  suspendOthers(): void;
  createRecognizer?: () => SpeechRecognizer;
  fetch?: typeof fetch;
  createAudio?: (url: string) => HTMLAudioElement;
  storage?: StorageLike;
  endpoint?: string;
  sessionId?: string;
  /** Subscribes to XR `sessionend`; returns the unsubscribe. */
  onSessionEnd?(listener: () => void): () => void;
  now?: () => number;
  warn?: (message: string) => void;
}

type Played = 'ended' | 'failed' | 'cancelled';
interface HistoryTurn {
  role: 'child' | 'character';
  text: string;
}

const defaultCreateAudio = (url: string): HTMLAudioElement => {
  const a = new Audio();
  a.preload = 'auto';
  a.src = url;
  return a;
};
const randomId = (): string => {
  const c = globalThis.crypto as { randomUUID?: () => string } | undefined;
  return (c?.randomUUID?.() ?? `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`).slice(0, 64);
};
const sameOrigin = (url: unknown): url is string => typeof url === 'string' && url.startsWith('/') && !url.startsWith('//');
const cleanText = (s: string): string => s.replace(/\s+/g, ' ').trim().slice(0, CONVERSATION_CONFIG.maxQuestionChars);

function browserStorage(): StorageLike | undefined {
  try {
    return typeof localStorage === 'undefined' ? undefined : localStorage;
  } catch {
    return undefined;
  }
}

export function createConversationController(options: ConversationControllerOptions): ConversationController {
  const C = CONVERSATION_CONFIG;
  const warn = options.warn ?? ((m: string) => console.warn(`[WonderPages] ${m}`));
  const now = options.now ?? (() => performance.now());
  const doFetch = (): typeof fetch => options.fetch ?? globalThis.fetch.bind(globalThis);
  const createAudio = options.createAudio ?? defaultCreateAudio;
  const endpoint = options.endpoint ?? CONVERSATION_TURN_URL;
  const sessionId = options.sessionId ?? randomId();
  const storage = options.storage ?? browserStorage();
  const storageKey = `${CONVERSATION_STORAGE_PREFIX}${options.bookId}.${options.pageId}`;

  const snap = {
    state: 'idle' as ConversationState,
    version: 0,
    characterId: undefined as string | undefined,
    liveText: '',
    question: '',
    bubbleText: '',
    bubbleWords: [] as readonly NarrationWord[],
    message: '',
  };
  const bump = (): void => void snap.version++;

  let disposed = false;
  let epoch = 0;
  let submitting = false;
  let recognizer: SpeechRecognizer | undefined;
  let recognizerOffs: Array<() => void> = [];
  let parts: string[] = [];
  let partial = '';
  let commitWaiter: (() => void) | undefined;
  let listenTimer: ReturnType<typeof setTimeout> | undefined;
  let messageTimer: ReturnType<typeof setTimeout> | undefined;
  let abort: AbortController | undefined;
  let audio: HTMLAudioElement | undefined;
  let audioResolve: ((r: Played) => void) | undefined;
  const waiters = new Set<() => void>();
  const greeted = new Set<string>();
  let history: HistoryTurn[] = [];

  // --- Events ------------------------------------------------------------------------------------
  let eventList: ConversationEvent[] = [];
  try {
    const raw = storage?.getItem(storageKey);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    if (Array.isArray(parsed)) {
      eventList = parsed
        .filter((e): e is ConversationEvent => typeof e === 'object' && e !== null && typeof (e as ConversationEvent).type === 'string' && typeof (e as ConversationEvent).characterId === 'string')
        .slice(-MAX_STORED_CONVERSATION_EVENTS);
    }
  } catch {
    eventList = [];
  }
  const record = (type: ConversationEvent['type'], extra: { latencyMs?: number; cached?: boolean } = {}): void => {
    eventList.push({ type, characterId: snap.characterId ?? '', at: new Date().toISOString(), ...extra });
    if (eventList.length > MAX_STORED_CONVERSATION_EVENTS) eventList = eventList.slice(-MAX_STORED_CONVERSATION_EVENTS);
    try {
      storage?.setItem(storageKey, JSON.stringify(eventList));
    } catch (err) {
      warn(`could not store conversation events: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  // --- Helpers -----------------------------------------------------------------------------------
  const entryFor = (characterId: string): CharacterPackageEntry | undefined => {
    const entry = options.getPackage()?.characters?.find((c) => c.persona.entityRef === characterId);
    return entry && entry.enabled === true ? entry : undefined;
  };

  const setState = (next: ConversationState): boolean => {
    if (!canTransition(snap.state, next)) {
      warn(`conversation: ignored transition ${snap.state} -> ${next}`);
      return false;
    }
    snap.state = next;
    bump();
    return true;
  };

  const clearMessageTimer = (): void => {
    if (messageTimer !== undefined) clearTimeout(messageTimer);
    messageTimer = undefined;
  };
  const resetText = (): void => {
    snap.liveText = '';
    snap.question = '';
    snap.bubbleText = '';
    snap.bubbleWords = [];
    snap.message = '';
    parts = [];
    partial = '';
  };
  /** Forced return to idle (always legal: it is the safe landing). */
  const toIdle = (message = ''): void => {
    clearMessageTimer();
    snap.state = 'idle';
    snap.characterId = undefined;
    resetText();
    snap.message = message;
    bump();
    if (message) {
      messageTimer = setTimeout(() => {
        messageTimer = undefined;
        if (snap.state === 'idle' && snap.message) {
          snap.message = '';
          bump();
        }
      }, MESSAGE_MS);
    }
  };
  /** cancelled / error / timeout: shows the message, then idle. */
  const enter = (next: 'cancelled' | 'error' | 'timeout', message: string): void => {
    clearMessageTimer();
    if (!setState(next)) return toIdle(message);
    snap.message = message;
    snap.bubbleText = '';
    snap.bubbleWords = [];
    bump();
    messageTimer = setTimeout(() => {
      messageTimer = undefined;
      if (snap.state === next) toIdle();
    }, MESSAGE_MS);
  };

  const stopRecognizer = (): void => {
    const r = recognizer;
    recognizer = undefined;
    for (const off of recognizerOffs.splice(0)) off();
    try {
      r?.stop();
    } catch {
      // Already stopped.
    }
  };
  const stopAudio = (result: Played = 'cancelled'): void => {
    const a = audio;
    const resolve = audioResolve;
    audio = undefined;
    audioResolve = undefined;
    if (a) {
      a.onended = null;
      a.onerror = null;
      try {
        a.pause();
        a.removeAttribute('src');
      } catch {
        // Element already torn down.
      }
    }
    resolve?.(result);
  };
  /** Stops everything a turn owns: recognizer, timers, request, audio, pending waits. */
  const cleanup = (): void => {
    if (listenTimer !== undefined) clearTimeout(listenTimer);
    listenTimer = undefined;
    stopRecognizer();
    try {
      abort?.abort();
    } catch {
      // Already aborted.
    }
    abort = undefined;
    stopAudio();
    commitWaiter?.();
    for (const w of [...waiters]) w();
    submitting = false;
  };

  const suspendOthers = (): void => {
    try {
      options.suspendOthers();
    } catch (err) {
      warn(`conversation: could not suspend reading audio: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const playUrl = (url: string, myEpoch: number): Promise<Played> =>
    new Promise<Played>((resolve) => {
      if (!sameOrigin(url) || myEpoch !== epoch) return resolve('failed');
      stopAudio();
      let a: HTMLAudioElement;
      try {
        a = createAudio(url);
      } catch {
        return resolve('failed');
      }
      audio = a;
      audioResolve = resolve;
      a.volume = DEFAULT_GAIN;
      a.onended = () => {
        if (audio === a) stopAudio('ended');
      };
      a.onerror = () => {
        if (audio === a) stopAudio('failed');
      };
      Promise.resolve(a.play()).catch(() => {
        if (audio === a) stopAudio('failed');
      });
    });

  const wait = (ms: number): Promise<void> =>
    new Promise<void>((resolve) => {
      const done = (): void => {
        clearTimeout(t);
        waiters.delete(done);
        resolve();
      };
      const t = setTimeout(done, ms);
      waiters.add(done);
    });

  /** An error or timeout that ends the turn. Ignored when the turn is no longer current. */
  const fail = (myEpoch: number, kind: 'error' | 'timeout', message: string = FRIENDLY.error): void => {
    if (myEpoch !== epoch || disposed) return;
    epoch++;
    cleanup();
    if (kind === 'error') record('turn-error');
    enter(kind, message);
  };

  // --- Listening ---------------------------------------------------------------------------------
  const updateLive = (): void => {
    const text = [...parts, partial].filter((s) => s.trim() !== '').join(' ');
    if (text !== snap.liveText) {
      snap.liveText = text;
      bump();
    }
  };

  async function startListening(myEpoch: number): Promise<void> {
    if (myEpoch !== epoch || !setState('listening')) return;
    stopAudio(); // the microphone and the voice never overlap
    resetText();
    submitting = false;
    const rec = (options.createRecognizer ?? createScribeRecognizer)();
    recognizer = rec;
    const live = (): boolean => recognizer === rec && myEpoch === epoch;
    recognizerOffs = [
      rec.on('partial', (e) => {
        if (!live()) return;
        partial = e.text;
        updateLive();
      }),
      rec.on('committed', (e) => {
        if (!live()) return;
        if (e.text.trim() !== '') parts.push(e.text.trim());
        partial = '';
        updateLive();
        commitWaiter?.();
      }),
      rec.on('error', () => {
        if (live()) fail(myEpoch, 'error');
      }),
    ];
    listenTimer = setTimeout(() => fail(myEpoch, 'timeout', FRIENDLY.timeout), C.timeouts.listenMs);
    try {
      await rec.start();
    } catch {
      return fail(myEpoch, 'error');
    }
    if (!live()) return;
    if (rec.state === 'error') fail(myEpoch, 'error');
  }

  /** Commit, wait for the committed text (up to commitWaitMs), fall back to the last partial. */
  async function finalizeQuestion(rec: SpeechRecognizer): Promise<string> {
    if (partial.trim() !== '') {
      try {
        rec.commit?.();
      } catch {
        // Fall back to the partial text.
      }
      await new Promise<void>((resolve) => {
        const done = (): void => {
          clearTimeout(t);
          if (commitWaiter === done) commitWaiter = undefined;
          resolve();
        };
        const t = setTimeout(done, C.timeouts.commitWaitMs);
        commitWaiter = done;
      });
    }
    return [...parts, partial].join(' ');
  }

  // --- Turn --------------------------------------------------------------------------------------
  async function speak(text: string, words: readonly NarrationWord[], url: string | null, myEpoch: number): Promise<void> {
    if (myEpoch !== epoch || !setState('speaking')) return;
    snap.bubbleText = text;
    snap.bubbleWords = words;
    snap.question = '';
    bump();
    let played: Played = 'failed';
    if (url) played = await playUrl(url, myEpoch);
    if (myEpoch !== epoch) return;
    if (played === 'failed') await wait(Math.max(MIN_TEXT_ONLY_MS, text.split(/\s+/).length * MS_PER_WORD));
    if (myEpoch !== epoch) return;
    toIdle();
  }

  async function submit(question: string, myEpoch: number): Promise<void> {
    if (!setState('thinking')) return fail(myEpoch, 'error');
    snap.question = question;
    snap.liveText = '';
    bump();
    const characterId = snap.characterId ?? '';
    const ctl = new AbortController();
    abort = ctl;
    const timer = setTimeout(() => ctl.abort(), FETCH_TIMEOUT_MS);
    record('turn-started');
    const t0 = now();
    let status = 0;
    let body: Record<string, unknown> | undefined;
    try {
      const res = await doFetch()(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        cache: 'no-store',
        signal: ctl.signal,
        body: JSON.stringify({
          bookId: options.bookId,
          pageId: options.pageId,
          characterId,
          question,
          history: history.slice(-C.historyTurns),
          sessionId,
        }),
      });
      status = res.status;
      body = (await res.json().catch(() => undefined)) as Record<string, unknown> | undefined;
    } catch {
      clearTimeout(timer);
      return fail(myEpoch, 'error'); // network failure, abort by timeout; a stale epoch is ignored inside
    }
    clearTimeout(timer);
    if (myEpoch !== epoch) return; // cancelled while waiting: drop the answer
    abort = undefined;
    const roundTripMs = Math.round(now() - t0);

    if (status < 200 || status >= 300 || !body) {
      const code = (body?.error as { code?: unknown } | undefined)?.code;
      if (code === 'RATE_LIMITED' || code === 'TURN_IN_PROGRESS') return fail(myEpoch, 'error', FRIENDLY.busy);
      if (code === 'CONVERSATION_DISABLED') return fail(myEpoch, 'error', FRIENDLY.disabled);
      if (code === 'UNKNOWN_CHARACTER') return fail(myEpoch, 'error', FRIENDLY.unknownCharacter);
      if (code === 'EMPTY_QUESTION') return fail(myEpoch, 'error', FRIENDLY.emptyQuestion);
      console.info(`[WonderPages] conversation refused status=${status} code=${typeof code === 'string' ? code : 'none'}`);
      return fail(myEpoch, 'error');
    }
    const answer = typeof body.answer === 'string' ? body.answer.trim() : '';
    if (!answer) return fail(myEpoch, 'error');
    const audioUrl = sameOrigin(body.audioUrl) ? body.audioUrl : null;
    const words = (Array.isArray(body.words) ? body.words : []).filter(
      (w): w is NarrationWord =>
        typeof w === 'object' && w !== null && typeof (w as NarrationWord).start === 'number' && typeof (w as NarrationWord).charStart === 'number' && typeof (w as NarrationWord).charEnd === 'number',
    );
    const latencyMs = typeof body.latencyMs === 'number' ? body.latencyMs : roundTripMs;
    const cached = body.cached === true;
    const fallback = body.fallback === true;
    const limit = body.limit === true;
    record(fallback || limit ? 'turn-fallback' : 'turn-completed', { latencyMs, cached });
    console.info(`[WonderPages] conversation latency server=${latencyMs}ms total=${roundTripMs}ms cached=${cached} fallback=${fallback}${limit ? ' limit' : ''}`);
    if (!fallback && !limit) {
      history.push({ role: 'child', text: question }, { role: 'character', text: answer });
      history = history.slice(-2 * C.historyTurns);
    }
    await speak(answer, words, audioUrl, myEpoch);
  }

  // --- Public ------------------------------------------------------------------------------------
  async function talk(characterId: string): Promise<boolean> {
    if (disposed || snap.state !== 'idle') return false;
    const entry = entryFor(characterId);
    if (!entry) return false;
    clearMessageTimer();
    const myEpoch = ++epoch;
    resetText();
    snap.characterId = characterId;
    bump();
    suspendOthers();
    const g = entry.greeting;
    if (!greeted.has(characterId) && g && typeof g.text === 'string' && g.text && sameOrigin(g.audioPath)) {
      greeted.add(characterId);
      if (setState('greeting')) {
        snap.bubbleText = g.text;
        snap.bubbleWords = Array.isArray(g.words) ? g.words : [];
        bump();
        await playUrl(g.audioPath, myEpoch); // a failed greeting still leads on to listening
        if (myEpoch !== epoch) return true;
        snap.bubbleText = '';
        snap.bubbleWords = [];
      }
    }
    await startListening(myEpoch);
    return true;
  }

  async function ask(): Promise<boolean> {
    const rec = recognizer;
    if (disposed || snap.state !== 'listening' || submitting || !rec) return false;
    submitting = true; // no double submit
    const myEpoch = epoch;
    if (listenTimer !== undefined) clearTimeout(listenTimer);
    listenTimer = undefined;
    const text = await finalizeQuestion(rec);
    if (myEpoch !== epoch) return false;
    stopRecognizer();
    const question = cleanText(text);
    if (!question) {
      submitting = false;
      toIdle(FRIENDLY.empty);
      return false;
    }
    await submit(question, myEpoch);
    return true;
  }

  function cancel(reason: 'user' | 'exit' = 'user'): void {
    if (disposed) return;
    const was = snap.state;
    if (was === 'idle') {
      if (snap.message) toIdle();
      return;
    }
    const turnLive = was === 'thinking' || was === 'speaking';
    epoch++;
    cleanup();
    if (turnLive) record('turn-cancelled');
    if (reason === 'user' && canTransition(was, 'cancelled')) enter('cancelled', FRIENDLY.cancelled);
    else toIdle();
  }

  const onHide = (): void => {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') cancel('exit');
  };
  const onPageHide = (): void => cancel('exit');
  const offSession = options.onSessionEnd?.(() => cancel('exit'));
  if (typeof window !== 'undefined') window.addEventListener('pagehide', onPageHide);
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onHide);

  return {
    get state() {
      return snap.state;
    },
    snapshot: snap,
    canTalk: (id) => entryFor(id) !== undefined,
    talk,
    ask,
    cancel,
    playbackTime: () => (audio ? audio.currentTime : -1),
    events: () => [...eventList],
    dispose() {
      if (disposed) return;
      cancel('exit');
      disposed = true;
      clearMessageTimer();
      offSession?.();
      if (typeof window !== 'undefined') window.removeEventListener('pagehide', onPageHide);
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onHide);
    },
  };
}
