import { describe, expect, it } from 'vitest';
import { conversationAllowance } from '../src/generation/conversationBudget';
import { rankVoices } from '../src/generation/voiceRanking';

describe('combined conversation allowance', () => {
  it('counts pregenerated and runtime characters against one maximum', () => {
    const a = conversationAllowance(2161, 161 + 88, 0);
    expect(a).toMatchObject({ used: 249, remaining: 1912 });
    expect(conversationAllowance(2161, 249, 1912).remaining).toBe(0);
    expect(conversationAllowance(100, 90, 40).remaining).toBe(0);
  });
});

describe('voice ranking', () => {
  const v = (voiceId: string, description: string, labels: Record<string, string> = {}) => ({ voiceId, description, labels });
  const list = [v('news', 'Professional news anchor', { use_case: 'conversational', gender: 'male' }), v('toon', 'Playful cartoon character', { use_case: 'animation', gender: 'male' }), v('story', 'Warm, expressive storybook narration', { gender: 'female' })];
  it('ranks expressive voices above news voices for characters and warm female voices for the narrator', () => {
    expect(rankVoices(list, 'character')[0]!.voiceId).toBe('toon');
    expect(rankVoices(list, 'narrator')[0]!.voiceId).toBe('story');
    expect(rankVoices(list, 'character', ['toon']).map((x) => x.voiceId)).not.toContain('toon');
  });
});
