// meshyMcp.ts against a fake MCP client: no process, no network, no credits.
import { describe, expect, it } from 'vitest';
import { meshyFromClient, type MeshyToolClient } from '../src/generation/meshyMcp';

type Call = { name: string; arguments: Record<string, unknown> };
type Reply = { isError?: boolean; structuredContent?: Record<string, unknown>; content?: Array<{ type: string; text?: string }> };

function fakeClient(reply: (c: Call) => Reply | Promise<Reply>) {
  const calls: Call[] = [];
  const client: MeshyToolClient = {
    async callTool(params) {
      calls.push(params);
      return reply(params);
    },
    async close() {},
  };
  return { calls, provider: meshyFromClient(client) };
}

describe('meshy_get_task_status results', () => {
  it('maps an isError result that starts "# Still Running" to IN_PROGRESS, not a failure', async () => {
    const { provider, calls } = fakeClient(() => ({ isError: true, content: [{ type: 'text', text: '# Still Running\n\nTask 01a2 is IN_PROGRESS after 80s. Call again.' }] }));
    await expect(provider.status('task-1', 90)).resolves.toEqual({ status: 'IN_PROGRESS' });
    expect(calls[0]).toMatchObject({ name: 'meshy_get_task_status', arguments: { task_id: 'task-1', task_type: 'text-to-3d', wait: true, response_format: 'json' } });
  });

  it('still reports any other isError result as a definite provider error', async () => {
    const { provider } = fakeClient(() => ({ isError: true, content: [{ type: 'text', text: 'Task not found' }] }));
    await expect(provider.status('task-1', 90)).rejects.toMatchObject({ code: 'MESHY_ERROR', definite: true });
  });

  it('reads a normal status payload with consumed credits', async () => {
    const { provider } = fakeClient(() => ({ structuredContent: { status: 'SUCCEEDED', consumed_credits: 20 } }));
    await expect(provider.status('task-1', 0)).resolves.toEqual({ status: 'SUCCEEDED', consumedCredits: 20 });
  });
});

describe('meshy_download_model call', () => {
  it('omits response_format (the tool rejects it)', async () => {
    const { provider, calls } = fakeClient(() => ({ structuredContent: { ok: true } }));
    await provider.downloadGlb('task-2', '/tmp/x.glb');
    expect(calls).toHaveLength(1);
    expect(calls[0]!.name).toBe('meshy_download_model');
    expect(calls[0]!.arguments).toEqual({ task_id: 'task-2', task_type: 'text-to-3d', format: 'glb', save_to: '/tmp/x.glb' });
    expect('response_format' in calls[0]!.arguments).toBe(false);
  });

  it('keeps response_format json on the other tools', async () => {
    const { provider, calls } = fakeClient(() => ({ structuredContent: { balance: 5 } }));
    await provider.balance();
    expect(calls[0]!.arguments).toMatchObject({ response_format: 'json' });
  });
});
