import { describe, expect, it } from 'vitest';
import type { JobEvent } from '../api/types';
import { agentState, itemCounts, progressOf, reduceEvents } from './viewModel';

const b = (id: number) => ({ id, ts: '2025-01-01T00:00:00Z', source: 'crew-ledger' as const });
const seq: JobEvent[] = [
  { ...b(1), type: 'job-state', status: 'planning', phase: 'plan', mode: 'crew' },
  { ...b(2), type: 'stage-changed', stage: 'analysis' },
  { ...b(3), type: 'item-created', itemId: 'i1', title: 'analysis', agent: 'storybook-analyst' },
  { ...b(4), type: 'agent-started', agent: 'storybook-analyst', itemId: 'i1' },
  { ...b(5), type: 'agent-finished', agent: 'storybook-analyst', itemId: 'i1', outcome: 'done' },
  { ...b(6), type: 'item-status', itemId: 'i1', status: 'closed', outcome: 'done' },
];
const gen: JobEvent[] = [
  { ...b(7), type: 'stage-changed', stage: 'generation' },
  { ...b(8), type: 'requirement-status', key: 'a', kind: 'asset', label: 'cat', status: 'succeeded', cached: false, reused: false },
  { ...b(9), type: 'requirement-status', key: 'b', kind: 'sound', label: 'meow', status: 'ambiguous', cached: false, reused: false },
  { ...b(10), type: 'artifact-ready', kind: 'model', label: 'cat', previewPath: 'x/cat.glb' },
  { ...b(11), type: 'agent-finished', agent: 'asset-generator', outcome: 'failed' },
];

describe('job view model', () => {
  it('maps events to agents, items, stage and mode', () => {
    const vm = reduceEvents(seq);
    expect(vm.mode).toBe('crew');
    expect(vm.stage).toBe('analysis');
    expect(agentState(vm.agents['storybook-analyst'])).toBe('done');
    expect(itemCounts(vm, 'storybook-analyst')).toEqual({ total: 1, closed: 1 });
    expect(agentState(vm.agents['scene-architect'])).toBe('idle');
  });
  it('shows running between start and finish', () => {
    expect(agentState(reduceEvents(seq.slice(0, 4)).agents['storybook-analyst'])).toBe('running');
  });
  it('dedups replayed events and resumes without double counting', () => {
    const once = reduceEvents(seq);
    const replay = reduceEvents([...seq.slice(0, 3), ...seq, ...gen.slice(0, 2)], reduceEvents([]));
    expect(replay.agents['storybook-analyst'].finished).toBe(1);
    expect(reduceEvents(seq, once)).toBe(once);
    expect(reduceEvents(gen, once).lastId).toBe(11);
  });
  it('tracks requirements, artifacts, failure and real-count progress', () => {
    const vm = reduceEvents([...seq, ...gen]);
    expect(vm.requirements.b!.status).toBe('ambiguous');
    expect(vm.artifacts).toHaveLength(1);
    expect(vm.agents['asset-generator'].lastArtifact).toBe('cat');
    expect(agentState(vm.agents['asset-generator'])).toBe('failed');
    expect(progressOf(vm)).toBeCloseTo((4 + 0.5) / 6);
  });
  it('has no progress without events', () => {
    expect(progressOf(reduceEvents([]))).toBe(0);
  });
});
