// Deterministic ranking of ElevenLabs voices from their name, description and labels (free GET /v1/voices).
// Characters should sound like playful, expressive, animated cartoon personalities; the narrator should
// be a warm, expressive, clear, gentle female storybook voice. The two roles use disjoint preferences,
// and a voice is never used for both (see the narrator rules in personas.ts and narrationPage.ts).
import type { AvailableVoice } from '@wonderpages/shared';

const text = (v: AvailableVoice): string => [v.name, v.description, ...Object.values(v.labels ?? {})].filter(Boolean).join(' ').toLowerCase();
const has = (t: string, words: readonly string[]): number => words.reduce((n, w) => n + (new RegExp(`\\b${w}`).test(t) ? 1 : 0), 0);

const CHARACTER_GOOD = ['animation', 'animated', 'characters?', 'playful', 'cartoon', 'childlike', 'child', 'fun', 'expressive', 'video games?', 'quirky', 'whimsical', 'energetic', 'cheerful', 'mischievous', 'silly'];
const CHARACTER_BAD = ['narrat', 'conversational', 'news', 'audiobook', 'professional', 'authoritative', 'corporate', 'meditat', 'calm', 'deep', 'formal', 'documentary'];
const NARRATOR_GOOD = ['narrat', 'storytell', 'story', 'children', 'warm', 'expressive', 'animated', 'friendly', 'clear', 'gentle', 'soft', 'bright', 'playful'];
const NARRATOR_BAD = ['news', 'deep', 'gravelly', 'raspy', 'aggressive', 'intense', 'robot', 'villain', 'corporate'];

/** Higher is a better playful, cartoon-like character voice. */
export function characterVoiceScore(v: AvailableVoice): number {
  const t = text(v);
  return has(t, CHARACTER_GOOD) * 2 - has(t, CHARACTER_BAD) * 2;
}

/** Higher is a better warm, expressive, clear, female storybook narrator. */
export function narratorVoiceScore(v: AvailableVoice): number {
  const t = text(v);
  const gender = (v.labels?.gender ?? '').toLowerCase();
  return has(t, NARRATOR_GOOD) * 2 - has(t, NARRATOR_BAD) * 2 + (gender === 'female' ? 4 : gender === 'male' ? -4 : 0);
}

export type VoiceRole = 'character' | 'narrator';

/** Stable sort, best first for the role; `avoid` voices (the other role's) are dropped. */
export function rankVoices<T extends AvailableVoice>(voices: readonly T[], role: VoiceRole, avoid: readonly string[] = []): T[] {
  const score = role === 'character' ? characterVoiceScore : narratorVoiceScore;
  return voices
    .map((v, i) => ({ v, i, s: score(v) }))
    .filter(({ v }) => !avoid.includes(v.voiceId))
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .map(({ v }) => v);
}
