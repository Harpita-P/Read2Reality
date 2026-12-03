import { describe, expect, it } from 'vitest';
import type { AvailableVoice, CharacterVoiceProfile } from '@wonderpages/shared';
import { characterVoiceScore, rankVoices, SHORTLIST_SIZE, shortlistCharacterVoices } from '../src/generation/voiceRanking';

const v = (voiceId: string, description: string, labels: Record<string, string> = {}): AvailableVoice => ({ voiceId, name: voiceId, description, labels });
const deepKing = v('deep-man', 'Deep, mature and authoritative storyteller', { gender: 'male', age: 'middle_aged', use_case: 'narrative_story' });
const kid = v('kid', 'Bright, childlike and cheerful voice', { gender: 'female', age: 'young', use_case: 'characters_animation' });
const granny = v('granny', 'Warm, gentle and wise old voice', { gender: 'female', age: 'old' });
const news = v('news', 'Professional news anchor', { gender: 'male', age: 'middle_aged', use_case: 'news' });
const toon = v('toon', 'Playful cartoon character', { gender: 'male', age: 'young', use_case: 'characters_animation' });
const list = [news, kid, granny, deepKing, toon];
const first = (p: CharacterVoiceProfile) => rankVoices(list, 'character', [], p)[0]!.voiceId;

describe('character-specific voice ranking', () => {
  it('ranks a mature deep voice first for a king, without penalising it', () => {
    const king: CharacterVoiceProfile = { kind: 'human', gender: 'male', ageBand: 'adult', tone: ['authoritative', 'mighty'], role: 'authority' };
    expect(first(king)).toBe('deep-man');
    expect(characterVoiceScore(deepKing, king)).toBeGreaterThan(0);
    expect(characterVoiceScore(deepKing, king)).toBeGreaterThan(characterVoiceScore(kid, king));
  });
  it('ranks a childlike voice first for a small child and an old voice for an elder', () => {
    expect(first({ kind: 'human', ageBand: 'child', tone: ['cheerful'], role: 'protagonist' })).toBe('kid');
    expect(first({ kind: 'human', gender: 'female', ageBand: 'elder', tone: ['gentle', 'wise'], role: 'side' })).toBe('granny');
  });
  it('penalises gender mismatch only when gender is established', () => {
    const base: CharacterVoiceProfile = { kind: 'animal', tone: [], role: 'side' };
    expect(characterVoiceScore(deepKing, base)).toBe(characterVoiceScore({ ...deepKing, labels: { ...deepKing.labels, gender: 'female' } }, base));
    expect(characterVoiceScore(deepKing, { ...base, gender: 'female' })).toBeLessThan(characterVoiceScore(deepKing, base));
    expect(characterVoiceScore(deepKing, { ...base, gender: 'male' })).toBeGreaterThan(characterVoiceScore(deepKing, base));
  });
  it('keeps expressive and unsuitable styles as small tie-breakers', () => {
    const p: CharacterVoiceProfile = { kind: 'animal', tone: [], role: 'side' };
    expect(characterVoiceScore(toon, p)).toBeGreaterThan(characterVoiceScore(news, p));
    expect(characterVoiceScore(v('x', 'calm conversational deep authoritative'), p)).toBe(0);
    expect(rankVoices(list, 'narrator')[0]!.voiceId).toBe('granny'); // narrator ranking unchanged: warm, gentle female
  });
});

describe('shortlistCharacterVoices', () => {
  const many = Array.from({ length: 40 }, (_, i) => v(`m${i}`, i < 30 ? 'Deep mature authoritative' : 'Soft bright', { gender: i < 30 ? 'male' : 'female', age: 'middle_aged' }));
  it('excludes the narrator, de-duplicates and is deterministic', () => {
    const p: CharacterVoiceProfile = { kind: 'human', gender: 'male', ageBand: 'adult', tone: ['authoritative'], role: 'authority' };
    const a = shortlistCharacterVoices([...many, many[0]!], p, 'm0');
    expect(a).toHaveLength(SHORTLIST_SIZE);
    expect(a.map((x) => x.voiceId)).not.toContain('m0');
    expect(new Set(a.map((x) => x.voiceId)).size).toBe(a.length);
    expect(shortlistCharacterVoices([...many, many[0]!], p, 'm0')).toEqual(a);
  });
  it('adds other-gender voices when gender is unknown and the top set is one gender, but not otherwise', () => {
    const unknown: CharacterVoiceProfile = { kind: 'human', ageBand: 'adult', tone: ['authoritative'], role: 'authority' };
    const genders = (l: AvailableVoice[]) => new Set(l.map((x) => x.labels?.gender));
    expect(genders(shortlistCharacterVoices(many, unknown))).toEqual(new Set(['male', 'female']));
    expect(shortlistCharacterVoices(many, { ...unknown, gender: 'male' }).every((x) => x.labels?.gender === 'male')).toBe(true);
  });
  it('returns everything usable when the list is short and works without a profile', () => {
    expect(shortlistCharacterVoices(list, undefined, 'news').map((x) => x.voiceId)).not.toContain('news');
    expect(shortlistCharacterVoices(list, undefined)).toHaveLength(list.length);
  });
});
