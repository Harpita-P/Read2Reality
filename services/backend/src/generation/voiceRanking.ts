// Deterministic ranking of ElevenLabs voices from their name, description and labels (free GET /v1/voices).
// Characters are ranked against the selected character's profile (identity, age, gender, tone, role) using
// only voice metadata; the narrator should be a warm, expressive, clear, gentle female storybook voice.
// A voice is never used for both roles (see the narrator rules in personas.ts and narrationPage.ts).
import type { AvailableVoice, CharacterVoiceProfile, VoiceAgeBand, VoiceTone } from '@wonderpages/shared';
const text = (v: AvailableVoice): string => [v.name, v.description, ...Object.values(v.labels ?? {})].filter(Boolean).join(' ').toLowerCase();
const has = (t: string, words: readonly string[]): number => words.reduce((n, w) => n + (new RegExp(`\\b${w}`).test(t) ? 1 : 0), 0);
const label = (v: AvailableVoice, key: string): string => (v.labels?.[key] ?? '').toLowerCase().replace(/[\s_-]+/g, ' ').trim();
// Mild, profile-independent tie-breakers: expressive character delivery up, clearly unsuitable styles down.
const EXPRESSIVE = ['animation', 'animated', 'characters?', 'expressive', 'video games?', 'quirky', 'whimsical'];
const UNSUITABLE = ['news', 'corporate', 'meditat', 'asmr', 'robot', 'ivr', 'telephone', 'phone', 'customer', 'commercial'];
const NARRATOR_GOOD = ['narrat', 'storytell', 'story', 'children', 'warm', 'expressive', 'animated', 'friendly', 'clear', 'gentle', 'soft', 'bright', 'playful'];
const NARRATOR_BAD = ['news', 'deep', 'gravelly', 'raspy', 'aggressive', 'intense', 'robot', 'villain', 'corporate'];
/** Voice terms that fit each tone (matched against name, description and labels). */
const TONE_TERMS: Record<VoiceTone, readonly string[]> = {
  gentle: ['soft', 'gentle', 'warm', 'calm', 'kind', 'sweet', 'soothing', 'tender'],
  grumpy: ['gruff', 'raspy', 'grumpy', 'gravelly', 'rough', 'grouchy', 'cranky', 'deep'],
  brave: ['confident', 'strong', 'bold', 'heroic', 'determined', 'adventurous'],
  wise: ['wise', 'mature', 'warm', 'calm', 'deep', 'thoughtful', 'measured', 'storytell'],
  sly: ['sly', 'mischievous', 'sneaky', 'smooth', 'playful', 'cunning', 'quirky', 'raspy'],
  cheerful: ['cheerful', 'bright', 'upbeat', 'energetic', 'happy', 'playful', 'lively', 'fun', 'bubbly', 'excited'],
  shy: ['soft', 'gentle', 'quiet', 'timid', 'shy', 'sweet', 'whisper'],
  mighty: ['deep', 'booming', 'powerful', 'strong', 'resonant', 'commanding', 'bold'],
  sleepy: ['soft', 'slow', 'relaxed', 'calm', 'mellow', 'sleepy', 'gentle', 'low'],
  authoritative: ['authoritative', 'deep', 'commanding', 'mature', 'resonant', 'confident', 'strong', 'wise'],
};
const AGE_TERMS: Record<VoiceAgeBand, readonly string[]> = {
  child: ['child', 'childlike', 'kid', 'young', 'youthful', 'bright', 'cute', 'little', 'high'],
  young: ['young', 'youthful', 'childlike', 'bright', 'cute', 'little', 'high', 'playful'],
  adult: ['mature', 'deep', 'authoritative', 'resonant', 'confident', 'warm'],
  elder: ['old', 'elderly', 'aged', 'mature', 'wise', 'gravelly', 'raspy', 'warm', 'grandfather', 'grandmother'],
};
/** Points for how well a voice's age label and wording fit the character's age band. */
function ageScore(v: AvailableVoice, t: string, band: VoiceAgeBand): number {
  const age = label(v, 'age');
  const group = age.startsWith('young') ? 'young' : age.startsWith('middle') ? 'middle' : age.startsWith('old') ? 'old' : '';
  const table: Record<VoiceAgeBand, Record<string, number>> = {
    child: { young: 5, middle: -3, old: -6 },
    young: { young: 4, middle: -1, old: -4 },
    adult: { young: -3, middle: 4, old: 1 },
    elder: { young: -6, middle: 1, old: 5 },
  };
  return (table[band][group] ?? 0) + Math.min(4, has(t, AGE_TERMS[band]) * 2);
}
/**
 * Higher is a better voice for the character. With a profile: gender (when established), age, tone, kind and
 * role terms from the voice metadata dominate. The expressive/unsuitable terms are small tie-breakers, and
 * deep, mature or authoritative voices are never penalised for a character that fits them.
 */
export function characterVoiceScore(v: AvailableVoice, profile?: CharacterVoiceProfile): number {
  const t = text(v);
  let score = Math.min(3, has(t, EXPRESSIVE)) - Math.min(6, has(t, UNSUITABLE) * 2);
  if (!profile) return score;
  const gender = label(v, 'gender');
  if (profile.gender && (gender === 'male' || gender === 'female')) score += gender === profile.gender ? 6 : -8;
  if (profile.ageBand) score += ageScore(v, t, profile.ageBand);
  for (const tone of profile.tone) score += Math.min(4, has(t, TONE_TERMS[tone]) * 2);
  if (profile.kind === 'creature' || profile.kind === 'object') score += Math.min(2, has(t, ['quirky', 'whimsical', 'characters?', 'animation']));
  if (profile.role === 'authority') score += Math.min(2, has(t, ['authoritative', 'commanding', 'mature', 'deep']));
  else if (profile.role === 'antagonist') score += Math.min(2, has(t, ['gruff', 'raspy', 'sly', 'dramatic', 'mischievous']));
  else if (profile.role === 'helper') score += Math.min(2, has(t, ['warm', 'friendly', 'kind']));
  else if (profile.role === 'protagonist') score += Math.min(2, has(t, ['expressive', 'bright', 'energetic', 'playful']));
  return score;
}
/** Higher is a better warm, expressive, clear, female storybook narrator. */
export function narratorVoiceScore(v: AvailableVoice): number {
  const t = text(v);
  const gender = (v.labels?.gender ?? '').toLowerCase();
  return has(t, NARRATOR_GOOD) * 2 - has(t, NARRATOR_BAD) * 2 + (gender === 'female' ? 4 : gender === 'male' ? -4 : 0);
}

export type VoiceRole = 'character' | 'narrator';

/** Stable sort, best first for the role; `avoid` voices (the other role's) are dropped. */
export function rankVoices<T extends AvailableVoice>(voices: readonly T[], role: VoiceRole, avoid: readonly string[] = [], profile?: CharacterVoiceProfile): T[] {
  const score = role === 'character' ? (v: AvailableVoice) => characterVoiceScore(v, profile) : narratorVoiceScore;
  return voices
    .map((v, i) => ({ v, i, s: score(v) }))
    .filter(({ v }) => !avoid.includes(v.voiceId))
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .map(({ v }) => v);
}
/** Voices handed to the Persona Designer for one character (the full account list is still used for parent overrides). */
export const SHORTLIST_SIZE = 16;
const DIVERSITY_SLOTS = 3;
/**
 * Ranked, de-duplicated shortlist of the best voices for the character, never including the narrator voice.
 * When the character's gender is not established and the top set is all one gender, the last slots go to the
 * best voices of the other gender. Deterministic: ties keep the account's order.
 */
export function shortlistCharacterVoices(voices: readonly AvailableVoice[], profile: CharacterVoiceProfile | undefined, narratorVoiceId?: string, size: number = SHORTLIST_SIZE): AvailableVoice[] {
  const seen = new Set<string>();
  const usable = voices.filter((v) => v.voiceId !== narratorVoiceId && !seen.has(v.voiceId) && !!seen.add(v.voiceId));
  const ranked = rankVoices(usable, 'character', [], profile);
  const top = ranked.slice(0, size);
  if (profile?.gender || top.length < size) return top;
  const g = (v: AvailableVoice): string => label(v, 'gender');
  const genders = new Set(top.map(g).filter((x) => x === 'male' || x === 'female'));
  if (genders.size !== 1) return top;
  const other = ranked.slice(size).filter((v) => ['male', 'female'].includes(g(v)) && g(v) !== [...genders][0]).slice(0, DIVERSITY_SLOTS);
  return [...top.slice(0, size - other.length), ...other];
}
