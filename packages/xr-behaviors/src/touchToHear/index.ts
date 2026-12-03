export { entityDisplayName, pronunciationTargets } from './targets';
export type { PronunciationTarget } from './targets';
export { anyPriorityVoice, createVoiceLock } from './voiceLock';
export type { ActiveVoices, PriorityVoice, VoiceLock } from './voiceLock';
export { createTouchGate, TOUCH_COOLDOWN_MS, TOUCH_REARM_MS } from './touchGate';
export type { TouchGate, TouchGateOptions } from './touchGate';
export { touchToHearAllowed } from './gating';
export type { ActivityViewLike } from './gating';
