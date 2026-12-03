// TouchToHear: a poke on the speaker button of an entity's name panel plays the pronunciation of its name.
// Touching or grabbing the entity itself only shows the panel (ExploreLabel); it never plays anything.
//
// The panel (discovery/ExploreLabel) calls `speak(instanceId)` on the poke-enter edge of its speaker button
// (IWSDK `Pressed` on a PokeInteractable, once per contact); the finger leaving arrives as an
// `onInteractionEnd` 'poke' for NAME_SPEAK_ID.
//
// Rules (pure logic in xr-behaviors): enter edge + 1.2 s cooldown + re-arm after the finger has left
// (with hysteresis); a single pronunciation voice (a new one replaces the old); never while Read Aloud,
// a character conversation, a sound effect or speech recognition is active, and any of them starting
// stops a pronunciation in progress. Nothing of theirs is paused. Off while an assessed activity runs.
import type { ExperiencePackage, SoundManifest } from '@wonderpages/shared';
import { createTouchGate, createVoiceLock, touchToHearAllowed, type ActiveVoices } from '@wonderpages/xr-behaviors';
import type { SoundPlayer } from '../audio/SoundPlayer';
import { onInteractionEnd, type InteractionEvent } from '../systems/InteractionSystem';
/** Entity id of the name panel's speaker button (outside the EntityRegistry, like the Explore pill). */
export const NAME_SPEAK_ID = 'wp-name-speak';
export const pronunciationSoundId = (slug: string): string => `pron:${slug}`;
/** Pronunciations as sound-manifest entries, so a SoundPlayer can fetch and decode them lazily. */
export function pronunciationsAsSounds(pkg: Pick<ExperiencePackage, 'pronunciations'> | undefined): SoundManifest {
  const out: SoundManifest = {};
  for (const [slug, e] of Object.entries(pkg?.pronunciations ?? {})) out[pronunciationSoundId(slug)] = { url: e.url, durationSeconds: e.durationSeconds, sha256: e.sha256 ?? '', bytes: e.bytes ?? 0 };
  return out;
}
export interface TouchToHearOptions {
  /** Its own SoundPlayer (own audio context): the shared one keeps playing effects and narration untouched. */
  player: Pick<SoundPlayer, 'load' | 'play' | 'stop' | 'isPlaying'>;
  getPackage(): ExperiencePackage | undefined;
  /** The story entity slug of a shown instance id (the director's state), or undefined. */
  slugOf(instanceId: string): string | undefined;
  /** Activity view, discovery and director state; false while an assessed activity is the active step. */
  enabled(): boolean;
  /** Which other voices are active right now. */
  activeVoices(): ActiveVoices;
  now?: () => number;
  subscribeEnd?: (listener: (event: InteractionEvent) => void) => () => void;
}
export interface TouchToHear {
  /** True when the entity has a clip and pronunciation is currently allowed (the speaker button shows). */
  canSpeak(instanceId: string): boolean;
  /** True while this entity's clip is playing or decoding (speaker feedback). */
  speaking(instanceId: string): boolean;
  /** The speaker button was poked (enter edge) for this shown entity instance. */
  speak(instanceId: string): void;
  /** Registers the package's clips (call after the package loads). */
  refresh(): void;
  /** Call every frame: stops a pronunciation when a higher priority voice starts or the activities begin. */
  update(): void;
  stop(): void;
  dispose(): void;
}
export { touchToHearAllowed };
export function createTouchToHear(options: TouchToHearOptions): TouchToHear {
  const subscribeEnd = options.subscribeEnd ?? onInteractionEnd;
  const now = options.now ?? (() => performance.now());
  const gate = createTouchGate();
  const lock = createVoiceLock();
  let pending = 0;
  let disposed = false;
  const stopAll = (): void => {
    options.player.stop(); // also cancels a clip that is still decoding
  };
  let playingSlug: string | undefined;
  const clipOf = (instanceId: string): string | undefined => {
    const slug = options.slugOf(instanceId);
    return slug && options.getPackage()?.pronunciations?.[slug] ? slug : undefined;
  };
  const offEnd = subscribeEnd((e) => {
    if (e.type === 'poke' && e.entityId === NAME_SPEAK_ID) gate.touchEnd(NAME_SPEAK_ID, now());
  });
  return {
    canSpeak: (instanceId) => !disposed && options.enabled() && clipOf(instanceId) !== undefined,
    speaking: (instanceId) => (options.player.isPlaying() || pending > 0) && playingSlug !== undefined && options.slugOf(instanceId) === playingSlug,
    speak(instanceId) {
      if (disposed || !options.enabled()) return;
      const slug = clipOf(instanceId);
      if (!slug) return;
      const canPlay = lock.canStart(options.activeVoices());
      if (!gate.touchStart(NAME_SPEAK_ID, now(), canPlay)) return;
      stopAll(); // a new pronunciation replaces the previous one
      playingSlug = slug;
      pending++;
      void options.player
        .play(pronunciationSoundId(slug))
        .catch(() => 'unavailable')
        .finally(() => {
          pending = Math.max(0, pending - 1);
        });
    },
    refresh() {
      options.player.load(pronunciationsAsSounds(options.getPackage()));
    },
    update() {
      if (disposed) return;
      const busy = options.player.isPlaying() || pending > 0;
      if (!busy) return;
      if (!options.enabled() || lock.shouldStop(options.activeVoices(), true)) stopAll();
    },
    stop: stopAll,
    dispose() {
      if (disposed) return;
      disposed = true;
      offEnd();
      gate.reset();
      stopAll();
    },
  };
}
