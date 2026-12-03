import { describe, expect, it } from 'vitest';
import type { AnalysisEntity, StorybookAnalysis } from '@wonderpages/shared';
import { buildPersonaPrompt, characterVoiceProfile, selectedVoiceProfile } from '../src/conversation';

const entity = (slug: string, label: string, over: Partial<AnalysisEntity> = {}): AnalysisEntity => ({
  slug, label, kind: 'character', visualDescription: `a ${label}`, descriptionSource: 'analyst', firstSentenceId: 's1', sentenceIds: ['s1'], ...over,
} as AnalysisEntity);
const analysis = (entities: AnalysisEntity[], sentences: string[], slugsPer: string[][] = sentences.map(() => entities.map((e) => e.slug))): StorybookAnalysis => ({
  schemaVersion: 'storybook-analysis.v1',
  sentences: sentences.map((text, i) => ({ id: `s${i + 1}`, index: i, text, entitySlugs: slugsPer[i]!, actions: [], sourceRange: { start: 0, end: text.length } })),
  entities, vocabulary: [], warnings: [],
} as unknown as StorybookAnalysis);
const solo = (e: AnalysisEntity, ...sentences: string[]) => analysis([{ ...e, sentenceIds: sentences.map((_, i) => `s${i + 1}`) }], sentences, sentences.map(() => [e.slug]));

describe('characterVoiceProfile', () => {
  it('a king is a mature, male, authoritative human', () => {
    const e = entity('king', 'king', { visualDescription: 'a king in a gold crown' });
    const p = characterVoiceProfile(solo(e, 'The king looked over the hill.', 'The mighty king gave a command.'), e);
    expect(p).toMatchObject({ kind: 'human', gender: 'male', ageBand: 'adult', role: 'authority' });
    expect(p.tone).toEqual(expect.arrayContaining(['authoritative', 'mighty']));
  });
  it('a baby chick is young; gender stays unknown', () => {
    const e = entity('chick', 'baby chick', { visualDescription: 'a fluffy yellow chick with a tiny beak' });
    const p = characterVoiceProfile(solo(e, 'The shy chick peeped.'), e);
    expect(p).toMatchObject({ kind: 'animal', ageBand: 'young' });
    expect(p.gender).toBeUndefined();
    expect(p.tone).toContain('shy');
  });
  it('a grandmother is an elder female', () => {
    const e = entity('grandmother', 'grandmother', { visualDescription: 'a kind grandmother with glasses' });
    expect(characterVoiceProfile(solo(e, 'Grandmother smiled.'), e)).toMatchObject({ kind: 'human', gender: 'female', ageBand: 'elder' });
    expect(characterVoiceProfile(solo(e, 'Grandmother smiled.'), e).tone).toContain('gentle');
  });
  it('takes gender from pronouns only where the sentence has no other character', () => {
    const fox = entity('fox', 'fox', { sentenceIds: ['s1', 's2'] });
    const hen = entity('hen2', 'bird', { sentenceIds: ['s1'] });
    const a = analysis([fox, hen], ['The fox and the bird met.', 'The fox ate her lunch.'], [['fox', 'hen2'], ['fox']]);
    expect(characterVoiceProfile(a, fox).gender).toBe('female');
    const b = analysis([fox, hen], ['The fox met the bird, and she waved.', 'The fox sat down.'], [['fox', 'hen2'], ['fox']]);
    expect(characterVoiceProfile(b, fox).gender).toBeUndefined();
    const c = analysis([fox], ['He jumped. She waved.'], [['fox']]);
    expect(characterVoiceProfile(c, fox).gender).toBeUndefined(); // conflicting evidence is not guessed
  });
  it('an object portrayed as a character keeps kind object', () => {
    const e = entity('teapot', 'teapot', { kind: 'object', characterEligibility: { eligible: true, reason: 'talks' }, visualDescription: 'a round blue teapot' });
    expect(characterVoiceProfile(solo(e, 'The teapot sang.'), e)).toMatchObject({ kind: 'object' });
  });
  it('is deterministic and absent without an eligible candidate', () => {
    const e = entity('king', 'king');
    const a = solo(e, 'The king waved.');
    expect(characterVoiceProfile(a, e)).toEqual(characterVoiceProfile(a, e));
    const o = entity('rock', 'rock', { kind: 'object' });
    expect(selectedVoiceProfile(solo(o, 'A rock.'))).toBeUndefined();
  });
});

describe('persona prompt voice profile', () => {
  it('adds the profile as a data block only when a character is selected', () => {
    const e = entity('king', 'king');
    const a = solo(e, 'The king waved.');
    const prompt = buildPersonaPrompt(a, [{ voiceId: 'v1' }]);
    expect(prompt).toMatch(/<character_voice_profile>\n\{"kind":"human","ageBand":"adult","gender":"male"[^\n]*\n<\/character_voice_profile>/);
    expect(prompt.indexOf('<character_voice_profile>')).toBeLessThan(prompt.indexOf('<available_voices>'));
    expect(buildPersonaPrompt(a, [{ voiceId: 'v1' }])).toBe(prompt);
  });
});

describe('character-persona-designer voice rule', () => {
  it('asks for a profile-based choice, not a cartoon default, and keeps the speed and narrator rules', async () => {
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const prompt = (JSON.parse(readFileSync(join(__dirname, '../../../.kiro/agents/character-persona-designer.json'), 'utf8')) as { prompt: string }).prompt;
    expect(prompt).toContain('<character_voice_profile>');
    expect(prompt).toMatch(/best matches this character's identity.*apparent age.*established gender.*personality.*emotional tone.*narrative role/);
    expect(prompt).toMatch(/do not default to a cartoon or playful voice/);
    expect(prompt).not.toMatch(/sounds most like a playful/);
    expect(prompt).toContain('differ from the narrator (narratorVoiceId)');
    expect(prompt).toContain('defaultSpeed from persona_config (0.75)');
  });
});
