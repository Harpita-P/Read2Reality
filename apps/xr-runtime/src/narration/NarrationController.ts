// NarrationController: Read Aloud. A pill button beside the sentence panel plays the narration of the
// current sentence (never automatically) and lights each word in lavender as it is spoken.
//
// - Narration plays through an HTMLAudioElement (one per URL, reused) at NARRATION_PLAYBACK_RATE with
//   pitch preserved. Listen sounds stay on the SoundPlayer at normal rate; starting either stops the other.
// - Playing suspends live reading (mic and streaming) and restarts it afterwards only if it was on.
//   Narration never feeds the reading tracker, so it can never advance the story.
// - The highlight follows `audio.currentTime` (source-media seconds, so word timings map at any rate).
// - Stops on sentence change, Discovery/activities, restart, teardown and XR session end.
import type { ExperiencePackage, NarrationEntry, SoundManifest } from '@wonderpages/shared';
import { DEFAULT_GAIN, type SoundPlayer } from '../audio/SoundPlayer';
import type { SceneDirector } from '../director/SceneDirector';
import type { ReadingProgression } from '../experience/readingProgression';
import type { StageRoot, StageWorld } from '../stage/StageRoot';
import { onInteraction } from '../systems/InteractionSystem';
import type { CanvasFactory } from '../ui/canvasLabel';
import type { PillOptions } from '../ui/glyphs';
import { PLATE_CENTER_Y, PLATE_WIDTH, type SentencePanel } from '../ui/SentencePanel';
import { NAV_BUTTON_HEIGHT } from '../ui/NavControls';
import { createPillButton, type PillButton } from '../ui/PillButton';
import { currentWordIndex, highlightTime, narrationRateFromSearch } from './timeline';
export { NARRATION_PLAYBACK_RATE } from './timeline';
export const NARRATION_BUTTON_ID = 'wp-narration';
export const NARRATION_BUTTON_WIDTH = 0.24;
const SIDE_GAP = 0.012;
/**
 * Tuning knob: how many milliseconds the highlight runs ahead of the audio clock, to cover output
 * latency (Quest speakers, Bluetooth). Raise it if the lavender trails the voice; lower it if it leads.
 */
export const NARRATION_HIGHLIGHT_LEAD_MS = 60;
const currentRate = (): number => narrationRateFromSearch(typeof location === 'undefined' ? '' : location.search);
const defaultCreateAudio = (url: string): HTMLAudioElement => {
  const a = new Audio(); // same-origin URL: no crossOrigin attribute needed
  a.preload = 'auto';
  a.src = url;
  return a;
};
const FILL_IDLE = '#8a63d2';
const FILL_PLAYING = '#6a45b8';
const INK = '#ffffff';
const PULSE_HZ = 1.6;
const PULSE_AMPLITUDE = 0.028;
export type NarrationState = 'idle' | 'loading' | 'playing';
export const narrationSoundId = (sentenceId: string): string => `narration:${sentenceId}`;
/** The package's narration as sound-manifest entries, so the SoundPlayer can fetch and decode them. */
export function narrationAsSounds(pkg: Pick<ExperiencePackage, 'narration'>): SoundManifest {
  const out: SoundManifest = {};
  for (const [id, e] of Object.entries(pkg.narration ?? {})) out[narrationSoundId(id)] = { url: e.url, durationSeconds: e.durationSeconds, sha256: '', bytes: 0 };
  return out;
}
const faceFor = (playing: boolean): PillOptions =>
  playing
    ? { text: 'Stop', glyph: 'stop', glyphSide: 'left', fill: FILL_PLAYING, ink: INK }
    : { text: 'Read Aloud', glyph: 'speaker', glyphSide: 'left', fill: FILL_IDLE, ink: INK };
export interface NarrationControllerOptions {
  world: StageWorld;
  mount: Pick<StageRoot, 'childOptions' | 'attachChild'>;
  director: Pick<SceneDirector, 'on' | 'getState'>;
  panel: Pick<SentencePanel, 'setNarrationWord' | 'setNarrationActive'>;
  soundPlayer: Pick<SoundPlayer, 'stop' | 'isPlaying'>;
  /** Creates the audio element for a narration URL. Defaults to `new Audio(url)`. */
  createAudio?: (url: string) => HTMLAudioElement;
  reading: Pick<ReadingProgression, 'state' | 'stop' | 'start'>;
  getPackage(): ExperiencePackage | undefined;
  /** Subscribes to XR `sessionend`; returns the unsubscribe. */
  onSessionEnd?(listener: () => void): () => void;
  reducedMotion?: boolean;
  createCanvas?: CanvasFactory;
  /** Defaults to the InteractionSystem poke stream. */
  subscribe?: (listener: (e: { type: string; entityId: string }) => void) => () => void;
  now?: () => number;
}
export interface NarrationController {
  readonly state: NarrationState;
  readonly button: PillButton;
  /** True while narration holds the microphone closed (it will be restarted afterwards). */
  readonly micSuspended: boolean;
  /** Plays the current sentence's narration. False when there is none or it could not start. */
  play(): Promise<boolean>;
  /** Stops playback. `restoreMic: false` leaves the microphone closed (Discovery/activities take over). */
  stop(options?: { restoreMic?: boolean }): void;
  update(deltaSeconds: number): void;
  dispose(): void;
}
/** Horizontal centre of the button: just right of the sentence plate. */
export const NARRATION_BUTTON_X = PLATE_WIDTH / 2 + SIDE_GAP + NARRATION_BUTTON_WIDTH / 2;
export function createNarrationController(options: NarrationControllerOptions): NarrationController {
  const { director, panel, soundPlayer, reading } = options;
  const subscribe = options.subscribe ?? onInteraction;
  const now = options.now ?? (() => performance.now());
  const button = createPillButton({
    world: options.world,
    mount: options.mount,
    id: NARRATION_BUTTON_ID,
    widthMeters: NARRATION_BUTTON_WIDTH,
    heightMeters: NAV_BUTTON_HEIGHT,
    face: faceFor(false),
    createCanvas: options.createCanvas,
  });
  button.mesh.position.set(NARRATION_BUTTON_X, PLATE_CENTER_Y, 0.004);
  button.setVisible(false); // shown only for a sentence that has narration
  let state: NarrationState = 'idle';
  let epoch = 0;
  let activeId: string | undefined;
  let entry: NarrationEntry | undefined;
  let shown = -2;
  let micWasOn = false;
  let suspended = false;
  let disposed = false;
  let pulseStart = 0;
  let audio: HTMLAudioElement | undefined;
  let rate = currentRate();
  const createAudio = options.createAudio ?? defaultCreateAudio;
  const elements = new Map<string, HTMLAudioElement>();
  const elementFor = (url: string): HTMLAudioElement => {
    let a = elements.get(url);
    if (!a) {
      a = createAudio(url);
      elements.set(url, a);
    }
    return a;
  };
  const pauseAudio = (): void => {
    const a = audio;
    audio = undefined;
    if (!a) return;
    a.onended = null;
    try {
      a.pause();
      a.currentTime = 0;
    } catch {
      // Element already torn down.
    }
  };
  const warn = (m: string): void => console.warn(`[WonderPages] ${m}`);
  const entryFor = (sentenceId: string | undefined): NarrationEntry | undefined => {
    const e = sentenceId ? options.getPackage()?.narration?.[sentenceId] : undefined;
    return e && e.words.length > 0 && e.durationSeconds > 0 ? e : undefined;
  };
  const refreshVisibility = (): void => {
    button.setVisible(!disposed && !suspended && entryFor(director.getState().sentenceId) !== undefined);
  };
  function cleanup(restoreMic: boolean): void {
    state = 'idle';
    activeId = undefined;
    entry = undefined;
    pauseAudio();
    shown = -2;
    panel.setNarrationWord(undefined);
    panel.setNarrationActive(false); // the reading marks come back exactly as they were
    button.setFace(faceFor(false));
    button.mesh.scale.setScalar(1);
    const restart = restoreMic && micWasOn && !disposed;
    micWasOn = false;
    if (restart) reading.start().catch((err: unknown) => warn(`microphone did not restart: ${err instanceof Error ? err.message : String(err)}`));
  }
  function stop(o: { restoreMic?: boolean } = {}): void {
    if (state === 'idle') return;
    epoch++; // a play() still loading must not start
    cleanup(o.restoreMic !== false);
  }
  async function play(): Promise<boolean> {
    if (disposed || suspended || state !== 'idle') return false;
    const st = director.getState();
    const e = entryFor(st.sentenceId);
    if (!st.sentenceId || !e) return false;
    const id = narrationSoundId(st.sentenceId);
    const token = ++epoch;
    state = 'loading';
    entry = e;
    button.setFace(faceFor(true));
    micWasOn = reading.state === 'listening' || reading.state === 'connecting';
    if (micWasOn) reading.stop();
    soundPlayer.stop(); // narration replaces any Listen sound
    const a = elementFor(e.url);
    rate = currentRate();
    audio = a;
    a.onended = () => {
      if (audio === a && token === epoch) cleanup(true);
    };
    try {
      a.pause();
      a.currentTime = 0;
      a.volume = DEFAULT_GAIN;
      a.playbackRate = rate; // set again here: some browsers reset it on load
      a.preservesPitch = true;
      (a as unknown as { webkitPreservesPitch?: boolean }).webkitPreservesPitch = true;
      (a as unknown as { mozPreservesPitch?: boolean }).mozPreservesPitch = true;
      await a.play(); // inside the poke, a user gesture
    } catch (err) {
      if (token === epoch && !disposed) {
        warn(`narration did not play: ${err instanceof Error ? err.message : String(err)}`);
        cleanup(true);
      }
      return false;
    }
    if (token !== epoch || disposed) return false; // stopped while loading; stop() already cleaned up
    state = 'playing';
    activeId = id;
    shown = -2;
    pulseStart = now();
    panel.setNarrationActive(true);
    return true;
  }
  const offPoke = subscribe((ev) => {
    if (ev.type !== 'poke' || ev.entityId !== NARRATION_BUTTON_ID || !button.visible) return;
    if (state === 'idle') void play();
    else stop();
  });
  const offReady = director.on('sentence-ready', () => {
    suspended = false;
    refreshVisibility();
  });
  const offWill = director.on('sentence-will-change', () => stop());
  const offSuspended = director.on('suspended', () => {
    suspended = true;
    stop({ restoreMic: false });
    refreshVisibility();
  });
  const offSession = options.onSessionEnd?.(() => stop({ restoreMic: false }));
  return {
    get state() {
      return state;
    },
    button,
    get micSuspended() {
      return state !== 'idle' && micWasOn;
    },
    play,
    stop,
    update() {
      if (state !== 'playing' || !entry) return;
      if (soundPlayer.isPlaying() || !audio) {
        stop(); // a Listen sound took the voice
        return;
      }
      const idx = currentWordIndex(entry.words, highlightTime(audio.currentTime, NARRATION_HIGHLIGHT_LEAD_MS, rate));
      if (idx !== shown) {
        shown = idx;
        const w = entry.words[idx];
        panel.setNarrationWord(w ? { start: w.charStart, end: w.charEnd } : undefined);
      }
      if (!options.reducedMotion) button.mesh.scale.setScalar(1 + PULSE_AMPLITUDE * Math.sin(((now() - pulseStart) / 1000) * Math.PI * 2 * PULSE_HZ));
    },
    dispose() {
      if (disposed) return;
      stop({ restoreMic: false });
      disposed = true;
      offPoke();
      offReady();
      offWill();
      offSuspended();
      offSession?.();
      for (const a of elements.values()) {
        a.removeAttribute('src');
        a.load();
      }
      elements.clear();
      button.dispose();
    },
  };
}
