import { describe, expect, it } from 'vitest';
import type { JobEvent } from '../api/types';
import { deriveAgentCards } from './agentStatus';
import { initialViewModel, reduceEvents } from './viewModel';
const b = (id: number) => ({ id, ts: '2025-01-01T00:00:00Z', source: 'crew-ledger' as const });
describe('deriveAgentCards', () => {
  it('shows every specialist as queued with no events', () => {
    const c = deriveAgentCards(initialViewModel(), 'crew', 'awaiting-approval');
    expect(Object.values(c).filter((x) => x.id !== 'wonderpages-conductor').every((x) => x.state === 'queued')).toBe(true);
    expect(c['wonderpages-conductor'].status).toBe('Waiting for your approval');
  });
  it('maps crew events and requirements to agents', () => {
    const ev: JobEvent[] = [
      { ...b(1), type: 'agent-started', agent: 'storybook-analyst' },
      { ...b(2), type: 'requirement-status', key: 'a', kind: 'asset', label: 'cat', status: 'submitted', cached: false, reused: false },
      { ...b(3), type: 'requirement-status', key: 's', kind: 'sound', label: 'meow', status: 'failed', cached: false, reused: false },
    ];
    const c = deriveAgentCards(reduceEvents(ev), 'crew', 'generating', 'generation');
    expect(c['storybook-analyst'].state).toBe('active');
    expect(c['asset-generator'].task).toBe('Making cat');
    expect(c['sound-designer'].state).toBe('failed');
    expect(c['scene-architect'].state).toBe('queued');
    expect(c['wonderpages-conductor'].state).toBe('active');
  });
  it('does not count the persona stage as work when conversations are off', () => {
    const c = deriveAgentCards(initialViewModel(), 'direct', 'generating', 'generation', false);
    expect(c['character-persona-designer'].state).toBe('queued');
    expect(c['character-persona-designer'].status).toBe('Not needed');
  });
  it('drives Direct mode from the real stage', () => {
    const c = deriveAgentCards(initialViewModel(), 'direct', 'planning', 'planning');
    expect(c['storybook-analyst'].state).toBe('done');
    expect(c['scene-architect'].state).toBe('active');
    expect(c['character-persona-designer'].state).toBe('queued');
  });
});
