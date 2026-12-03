// Single-voice arbitration for touch-to-hear. A pronunciation is the lowest priority voice: it plays only
// when no other voice is active, a new one replaces the previous one, and any higher priority voice that
// starts stops it. It never pauses or stops anything else.
export type PriorityVoice = 'narration' | 'conversation' | 'sound' | 'recognition';
export type ActiveVoices = Partial<Record<PriorityVoice, boolean>>;
export const anyPriorityVoice = (active: ActiveVoices): boolean => Boolean(active.narration || active.conversation || active.sound || active.recognition);
export interface VoiceLock {
  /** True when a pronunciation may start now (and a previous pronunciation must be stopped first). */
  canStart(active: ActiveVoices): boolean;
  /** Call every frame: true when a playing pronunciation has to stop because a higher priority voice started. */
  shouldStop(active: ActiveVoices, pronunciationPlaying: boolean): boolean;
}
export function createVoiceLock(): VoiceLock {
  return {
    canStart: (active) => !anyPriorityVoice(active),
    shouldStop: (active, playing) => playing && anyPriorityVoice(active),
  };
}
