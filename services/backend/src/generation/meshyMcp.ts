// Meshy through the official Meshy MCP server (the same workspace launcher Kiro uses). This
// module is the only code that calls Meshy's paid tools, and only from the guarded steps.
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { type MeshyProvider, type MeshyTaskStatus, ProviderError } from './providers';

type ToolResult = { isError?: boolean; structuredContent?: Record<string, unknown>; content?: Array<{ type: string; text?: string }> };

function payload(r: ToolResult): Record<string, unknown> {
  if (r.structuredContent) return r.structuredContent;
  const text = (r.content ?? []).filter((c) => c.type === 'text').map((c) => c.text ?? '').join('\n');
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    return { text };
  }
}

function errorText(r: ToolResult): string {
  return ((r.content ?? []).find((c) => c.type === 'text')?.text ?? 'Meshy tool error').slice(0, 300);
}

/** The part of the MCP client this module uses (tests pass a fake). */
export interface MeshyToolClient {
  callTool(params: { name: string; arguments: Record<string, unknown> }, resultSchema?: undefined, options?: { timeout?: number }): Promise<unknown>;
  close(): Promise<void>;
}

export async function connectMeshy(root: string): Promise<MeshyProvider> {
  const transport = new StdioClientTransport({ command: process.execPath, args: [join(root, 'scripts/mcp/meshy-mcp.mjs')], stderr: 'ignore' });
  const client = new Client({ name: 'wonderpages-generation', version: '0.1.0' });
  await client.connect(transport);
  return meshyFromClient(client as unknown as MeshyToolClient);
}

export function meshyFromClient(client: MeshyToolClient): MeshyProvider {
  // Paid submissions must not be resent by a client-side retry, so they run with one long timeout.
  const call = async (name: string, args: Record<string, unknown>, paid: boolean): Promise<Record<string, unknown>> => {
    let r: ToolResult;
    try {
      r = (await client.callTool({ name, arguments: name === 'meshy_download_model' ? args : { ...args, response_format: 'json' } }, undefined, { timeout: 330_000 })) as ToolResult;
    } catch (e) {
      // Transport or timeout: for a paid call the request may have been accepted.
      throw new ProviderError('MESHY_TRANSPORT', `${name}: ${(e as Error).message}`.slice(0, 300), !paid);
    }
    // An isError result is the server's own answer: the request was refused or failed definitely.
    if (r.isError) throw new ProviderError('MESHY_ERROR', `${name}: ${errorText(r)}`, true);
    return payload(r);
  };
  const taskId = (p: Record<string, unknown>, name: string): string => {
    const id = p.task_id ?? p.result;
    if (typeof id !== 'string' || id.length === 0) throw new ProviderError('MESHY_NO_TASK_ID', `${name} returned no task id`, false);
    return id;
  };
  return {
    async balance() {
      const p = await call('meshy_check_balance', {}, false);
      const b = p.balance;
      if (typeof b !== 'number') throw new ProviderError('MESHY_BALANCE', 'balance missing from response', true);
      return b;
    },
    async createPreview(prompt, aiModel) {
      return taskId(await call('meshy_text_to_3d', { prompt, ai_model: aiModel, target_formats: ['glb'] }, true), 'meshy_text_to_3d');
    },
    async refine(previewTaskId) {
      return taskId(await call('meshy_text_to_3d_refine', { preview_task_id: previewTaskId, target_formats: ['glb'] }, true), 'meshy_text_to_3d_refine');
    },
    async status(id, waitSeconds): Promise<MeshyTaskStatus> {
      let p: Record<string, unknown>;
      try {
        p = await call('meshy_get_task_status', { task_id: id, task_type: 'text-to-3d', wait: waitSeconds >= 10, timeout_seconds: Math.max(10, Math.min(300, waitSeconds)) }, false);
      } catch (e) {
        // Live-verified: when the wait limit elapses the server answers with an isError result whose
        // text starts "# Still Running". That is a progress report, not a failure.
        if (e instanceof ProviderError && /^meshy_get_task_status: # Still Running/.test(e.message)) return { status: 'IN_PROGRESS' };
        throw e;
      }
      return { status: String(p.status ?? p.outcome ?? 'UNKNOWN'), consumedCredits: typeof p.consumed_credits === 'number' ? p.consumed_credits : undefined };
    },
    async downloadGlb(id, absPath) {
      await call('meshy_download_model', { task_id: id, task_type: 'text-to-3d', format: 'glb', save_to: absPath }, false);
    },
    async close() {
      await client.close();
    },
  };
}
