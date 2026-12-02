import { describe, expect, it } from 'vitest';
import { canTransition, CONVERSATION_TRANSITIONS, type ConversationState } from './conversationState';

describe('conversation state table', () => {
  it('allows the main path idle -> greeting -> listening -> thinking -> speaking -> idle', () => {
    const path: ConversationState[] = ['idle', 'greeting', 'listening', 'thinking', 'speaking', 'idle'];
    for (let i = 0; i < path.length - 1; i++) expect(canTransition(path[i]!, path[i + 1]!)).toBe(true);
  });

  it('skips the greeting on later presses and always lands on idle from the transient states', () => {
    expect(canTransition('idle', 'listening')).toBe(true);
    for (const s of ['cancelled', 'error', 'timeout'] as const) expect(CONVERSATION_TRANSITIONS[s]).toEqual(['idle']);
  });

  it('never listens while speaking and cannot skip thinking', () => {
    expect(canTransition('speaking', 'listening')).toBe(false);
    expect(canTransition('greeting', 'thinking')).toBe(false);
    expect(canTransition('listening', 'speaking')).toBe(false);
  });
});
