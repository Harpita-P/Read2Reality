import { afterAll, describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { AGENT_ARGS, invokeAgent } from '../src/analysis/cli/invoker';
import { FakeProcessRunner } from './support/fakeProcessRunner';

const NUM_RUNS = 150;
/** Actual property-body invocations, incremented inside the property. */
const runCounts: Record<string, number> = { P28: 0 };
afterAll(() => {
  console.log(`[InvokerAgent PBT runs] ${JSON.stringify(runCounts)}`);
});

const shellish = fc.constantFrom('`id`', '$(rm -rf /)', '; ls', '&& echo hi', '| cat', '\n', '--v3', '--agent evil', '');
const promptArb = fc
  .array(fc.oneof(fc.string({ maxLength: 30 }), shellish), { maxLength: 6 })
  .map((parts) => parts.join(' '));
const agentNameArb = fc.stringMatching(/^[a-z0-9][a-z0-9-]{0,63}$/);

describe('Invoker agent-name generalization properties', () => {
  // Feature: scene-interaction-planner, Property 28: Invoker argument-array integrity is preserved under agent-name generalization
  it('Property 28: Invoker argument-array integrity is preserved under agent-name generalization', async () => {
    // **Validates: Requirements 11.1**
    const agentIndex = AGENT_ARGS.indexOf('--agent') + 1;
    await fc.assert(
      fc.asyncProperty(promptArb, fc.option(agentNameArb, { nil: undefined }), async (prompt, agentName) => {
        runCounts.P28!++;
        const runner = new FakeProcessRunner();
        const p =
          agentName === undefined
            ? invokeAgent(prompt, {}, runner)
            : invokeAgent(prompt, {}, runner, agentName);
        expect(runner.requests).toHaveLength(1);
        const args = runner.requests[0]!.args;
        expect(args).toHaveLength(AGENT_ARGS.length + 1);
        expect(args[args.length - 1]).toBe(prompt);
        if (agentName === undefined) {
          expect(args).toEqual([...AGENT_ARGS, prompt]);
        } else {
          args.slice(0, -1).forEach((a, i) => {
            expect(a).toBe(i === agentIndex ? agentName : AGENT_ARGS[i]);
          });
        }
        runner.last.emitExit(0);
        await p;
      }),
      { numRuns: NUM_RUNS },
    );
    expect(runCounts.P28).toBeGreaterThanOrEqual(100);
  });
});
