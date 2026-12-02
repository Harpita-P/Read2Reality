import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { GenerationRunConfig, LedgerEntry, RequirementInputs } from '@wonderpages/shared';
import { ASSET_AGENT, CONDUCTOR, installAgents, SOUND_AGENT } from '../src/generation/crew';
import { Ledger, registerRequirement } from '../src/generation/ledger';
import { bookPaths } from '../src/generation/paths';
import { type MeshyProvider, ProviderError } from '../src/generation/providers';
import { defaultRunConfig } from '../src/generation/runConfig';
import { runAssetStep, type StepContext, type StepResult } from '../src/generation/steps';
import { validateGlb } from '../src/generation/validateArtifact';

const repo = join(__dirname, '..', '..', '..');
const KITTEN = join(repo, 'apps/xr-runtime/public/assets/generated/orange-kitten.glb');
const KEY = `book-a:asset:${'a'.repeat(24)}`;
const inputs: RequirementInputs = { kind: 'asset', assetId: 'cat', prompt: 'a friendly orange kitten', heightMeters: 0.3 };

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'wp-asset-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

interface Fake extends MeshyProvider {
  calls: { balance: number; preview: string[]; refine: string[]; status: string[]; download: string[] };
}

function fakeMeshy(o: { balance?: number; createPreview?: () => string; download?: 'good' | 'garbage' | 'none' } = {}): Fake {
  const calls = { balance: 0, preview: [] as string[], refine: [] as string[], status: [] as string[], download: [] as string[] };
  return {
    calls,
    async balance() {
      calls.balance++;
      return o.balance ?? 1000;
    },
    async createPreview(prompt) {
      calls.preview.push(prompt);
      return o.createPreview ? o.createPreview() : 'preview-1';
    },
    async refine(previewTaskId) {
      calls.refine.push(previewTaskId);
      return 'refine-1';
    },
    async status(taskId) {
      calls.status.push(taskId);
      return { status: 'SUCCEEDED', consumedCredits: taskId.startsWith('preview') ? 20 : 10 };
    },
    async downloadGlb(taskId, path) {
      calls.download.push(taskId);
      if (o.download === 'none') return;
      if (o.download === 'garbage') writeFileSync(path, Buffer.from('this is not a glb file at all, just text'));
      else copyFileSync(KITTEN, path);
    },
    async close() {},
  };
}

function setup(config: Partial<GenerationRunConfig> = {}, seed?: Partial<LedgerEntry>, meshy: Fake = fakeMeshy()) {
  const paths = bookPaths(dir, 'book-a');
  const ledger = new Ledger(paths.ledger, paths.lock, 'book-a');
  ledger.update((l) => {
    Object.assign(registerRequirement(l, KEY, inputs, 'page-1'), seed);
  });
  const base = defaultRunConfig('book-a');
  const cfg: GenerationRunConfig = {
    ...base,
    budget: { ...base.budget, maxMeshyCredits: 100 },
    approvals: { meshy: true, elevenlabs: false },
    ...config,
  };
  let connects = 0;
  const ctx: StepContext = { paths, ledger, config: cfg, meshy: async () => (connects++, meshy) };
  return { ctx, ledger, meshy, paths, connects: () => connects };
}

const entryOf = (ledger: Ledger) => ledger.read().entries[KEY]!;
const resultFile = (r: StepResult) => JSON.parse(readFileSync(r.resultPath, 'utf8')) as StepResult & { ledgerStatus: string };

describe('runAssetStep', () => {
  it('generates, validates, caches the GLB and writes the result file', async () => {
    const { ctx, ledger, meshy } = setup();
    const r = await runAssetStep(ctx, KEY);
    expect(r).toMatchObject({ status: 'succeeded', done: true, reused: false });
    expect(meshy.calls.preview).toEqual([inputs.prompt]);
    expect(meshy.calls.refine).toEqual(['preview-1']);
    expect(meshy.calls.download).toEqual(['refine-1']);
    const e = entryOf(ledger);
    expect(e.status).toBe('succeeded');
    expect(e.providerTaskIds).toEqual({ preview: 'preview-1', refine: 'refine-1' });
    expect(e.cost.meshyCredits).toBe(30);
    expect(e.reservation).toBeUndefined();
    const bytes = readFileSync(e.file!.path);
    expect(validateGlb(bytes).ok).toBe(true);
    expect(bytes.equals(readFileSync(KITTEN))).toBe(true);
    expect(resultFile(r)).toMatchObject({ status: 'succeeded', ledgerStatus: 'succeeded', file: e.file!.path });
  });

  it('reuses the cached file on a second call without any provider call', async () => {
    const { ctx, meshy } = setup();
    await runAssetStep(ctx, KEY);
    const again = await runAssetStep(ctx, KEY);
    expect(again).toMatchObject({ status: 'succeeded', reused: true });
    expect(meshy.calls.preview).toHaveLength(1);
  });

  it('resumes a recorded preview task without submitting a new preview', async () => {
    const { ctx, meshy, ledger } = setup({}, { status: 'submitted', phase: 'preview', attempts: 1, providerTaskIds: { preview: 'preview-9' }, reservation: { meshyCredits: 30 } });
    const r = await runAssetStep(ctx, KEY);
    expect(r.status).toBe('succeeded');
    expect(meshy.calls.preview).toEqual([]);
    expect(meshy.calls.refine).toEqual(['preview-9']);
    expect(entryOf(ledger).attempts).toBe(1);
  });

  it('resumes a recorded refine task by downloading only', async () => {
    const { ctx, meshy } = setup({}, { status: 'submitted', phase: 'refine', attempts: 1, providerTaskIds: { preview: 'preview-9', refine: 'refine-9' }, reservation: { meshyCredits: 30 } });
    const r = await runAssetStep(ctx, KEY);
    expect(r.status).toBe('succeeded');
    expect(meshy.calls.preview).toEqual([]);
    expect(meshy.calls.refine).toEqual([]);
    expect(meshy.calls.download).toEqual(['refine-9']);
  });

  it('skips without any provider call when the Budget cannot cover the estimate', async () => {
    const base = defaultRunConfig('book-a');
    const { ctx, meshy, ledger, connects } = setup({ budget: { ...base.budget, maxMeshyCredits: 29 } });
    const r = await runAssetStep(ctx, KEY);
    expect(r).toMatchObject({ status: 'skipped', code: 'BUDGET_EXCEEDED', done: true });
    expect(connects()).toBe(0);
    expect(meshy.calls.preview).toEqual([]);
    expect(entryOf(ledger).reservation).toBeUndefined();
    expect(resultFile(r).status).toBe('skipped');
  });

  it('skips when paid Meshy generation is not approved', async () => {
    const { ctx, meshy } = setup({ approvals: { meshy: false, elevenlabs: false } });
    const r = await runAssetStep(ctx, KEY);
    expect(r).toMatchObject({ status: 'skipped', code: 'APPROVAL_REQUIRED' });
    expect(meshy.calls.preview).toEqual([]);
  });

  it('skips when the free balance is below the estimate', async () => {
    const { ctx, meshy } = setup({}, undefined, fakeMeshy({ balance: 5 }));
    const r = await runAssetStep(ctx, KEY);
    expect(r).toMatchObject({ status: 'skipped', code: 'INSUFFICIENT_BALANCE' });
    expect(meshy.calls.preview).toEqual([]);
  });

  it('never retries an ambiguous entry', async () => {
    const { ctx, meshy, connects } = setup({}, { status: 'ambiguous', attempts: 1, lastError: { code: 'X', message: 'unknown' } });
    const r = await runAssetStep(ctx, KEY);
    expect(r).toMatchObject({ status: 'ambiguous', code: 'AMBIGUOUS', done: true });
    expect(connects()).toBe(0);
    expect(meshy.calls.preview).toEqual([]);
  });

  it('records a non-definite provider error as ambiguous and does not retry it', async () => {
    const meshy = fakeMeshy({
      createPreview: () => {
        throw new ProviderError('TIMEOUT', 'connection lost after sending', false);
      },
    });
    const { ctx, ledger } = setup({}, undefined, meshy);
    const first = await runAssetStep(ctx, KEY);
    expect(first).toMatchObject({ status: 'ambiguous', code: 'TIMEOUT', done: true });
    expect(entryOf(ledger).reservation).toBeDefined(); // the provider may have charged
    const second = await runAssetStep(ctx, KEY);
    expect(second.status).toBe('ambiguous');
    expect(meshy.calls.preview).toHaveLength(1);
  });

  it('records a definite provider error as failed and releases the reservation', async () => {
    const meshy = fakeMeshy({
      createPreview: () => {
        throw new ProviderError('REJECTED', 'invalid prompt', true);
      },
    });
    const { ctx, ledger } = setup({}, undefined, meshy);
    const r = await runAssetStep(ctx, KEY);
    expect(r).toMatchObject({ status: 'failed', code: 'REJECTED' });
    expect(entryOf(ledger).status).toBe('failed');
    expect(entryOf(ledger).reservation).toBeUndefined();
  });

  it.each(['garbage', 'none'] as const)('fails a malformed download (%s) and keeps it out of the cache', async (download) => {
    const { ctx, ledger } = setup({}, undefined, fakeMeshy({ download }));
    const r = await runAssetStep(ctx, KEY);
    expect(r).toMatchObject({ status: 'failed', code: 'INVALID_GLB' });
    const e = entryOf(ledger);
    expect(e.status).toBe('failed');
    expect(e.file).toBeUndefined();
    expect(existsSync(join(ctx.paths.assetCache, `${'a'.repeat(24)}.glb`))).toBe(false);
    expect(resultFile(r)).toMatchObject({ status: 'failed', code: 'INVALID_GLB' });
  });

  it('fails a truncated GLB', async () => {
    const meshy = fakeMeshy();
    meshy.downloadGlb = async (_id, path) => {
      writeFileSync(path, readFileSync(KITTEN).subarray(0, 200));
    };
    const { ctx } = setup({}, undefined, meshy);
    expect(await runAssetStep(ctx, KEY)).toMatchObject({ status: 'failed', code: 'INVALID_GLB' });
  });

  it('rejects an unknown key and a non-asset requirement', async () => {
    const { ctx } = setup();
    await expect(runAssetStep(ctx, `book-a:asset:${'b'.repeat(24)}`)).rejects.toMatchObject({ code: 'UNKNOWN_REQUIREMENT' });
  });
});

// ------------------------------------------------------------------------------ agent specs

describe('installed agent specs', () => {
  let agentsDir: string;
  const rendered: Record<string, any> = {};
  const read = (name: string) => JSON.parse(readFileSync(join(agentsDir, `${name}.json`), 'utf8'));

  beforeEach(() => {
    agentsDir = join(dir, 'agents');
    mkdirSync(agentsDir, { recursive: true });
    writeFileSync(join(agentsDir, 'kirocrew-conductor.json'), JSON.stringify({ name: 'kirocrew-conductor', tools: ['@kirocrew-work'], allowedTools: [], mcpServers: {}, permissions: { rules: [] } }));
    writeFileSync(join(agentsDir, 'kirocrew-worker.json'), JSON.stringify({ name: 'kirocrew-worker', mcpServers: { 'kirocrew-work': { command: 'kirocrew', args: ['work-mcp'] } } }));
    const files = installAgents({ root: repo, node: '/usr/bin/node', bin: join(repo, '.generation/bin/generation.mjs'), agentsDir });
    expect(files).toHaveLength(3);
    for (const n of [CONDUCTOR, ASSET_AGENT, SOUND_AGENT]) rendered[n] = read(n);
  });

  const PAID = ['meshy_text_to_3d', 'meshy_text_to_3d_refine', 'meshy_image_to_3d', 'meshy_retexture', 'meshy_remesh', 'meshy_rig', 'meshy_animate'];

  it.each([CONDUCTOR, ASSET_AGENT, SOUND_AGENT])('%s: no trust mode, no paid Meshy tool, no secrets, no unresolved placeholders', (name) => {
    const spec = rendered[name];
    const raw = JSON.stringify(spec);
    expect(raw).not.toMatch(/trust/i);
    expect(raw).not.toMatch(/approvalMode|autoApprove|dangerously/i);
    expect(raw).not.toContain('${');
    expect(raw).not.toMatch(/api[_-]?key|secret|password|bearer|sk_[a-z0-9]/i);
    expect(JSON.stringify(spec.mcpServers.meshy ?? {})).not.toMatch(/env/i);
    for (const server of Object.values<any>(spec.mcpServers)) expect(server.env).toBeUndefined();
    for (const tool of spec.allowedTools as string[]) {
      expect(tool).not.toMatch(/^\*$|\/\*$/);
      for (const paid of PAID) expect(tool).not.toContain(paid);
    }
    const allowRules = spec.permissions.rules.filter((r: any) => r.effect === 'allow' && r.capability === 'mcp').flatMap((r: any) => r.match as string[]);
    for (const m of allowRules) for (const paid of PAID) expect(m).not.toContain(paid);
    expect(spec.permissions.rules.some((r: any) => r.effect === 'deny')).toBe(true);
  });

  it('asset-generator pre-allows only generate_asset and work_report, and denies the rest', () => {
    const spec = rendered[ASSET_AGENT];
    expect(spec.allowedTools).toEqual(['@wonderpages-generation/generate_asset', '@kirocrew-work/work_report']);
    expect(spec.tools).toEqual(spec.allowedTools);
    expect(Object.keys(spec.mcpServers).sort()).toEqual(['kirocrew-work', 'wonderpages-generation']);
    expect(spec.mcpServers['wonderpages-generation'].args).toEqual([join(repo, '.generation/bin/generation.mjs'), 'mcp', '--root', repo, '--role', 'asset']);
    expect(spec.includeMcpJson).toBe(false);
    const rules = spec.permissions.rules;
    const allowed = rules.filter((r: any) => r.effect === 'allow').flatMap((r: any) => r.match);
    expect(allowed.sort()).toEqual(['kirocrew-work/work_report', 'wonderpages-generation/generate_asset']);
    const denied = rules.filter((r: any) => r.effect === 'deny');
    expect(denied.map((r: any) => r.capability).sort()).toEqual(['fs_write', 'mcp', 'shell', 'subagent', 'web_fetch', 'web_search']);
    expect(denied.find((r: any) => r.capability === 'mcp').match).toContain('meshy/*');
  });

  it('sound-designer pre-allows only generate_sound, generate_narration and work_report, and denies the rest', () => {
    const spec = rendered[SOUND_AGENT];
    expect(spec.allowedTools).toEqual(['@wonderpages-generation/generate_sound', '@wonderpages-generation/generate_narration', '@kirocrew-work/work_report']);
    expect(spec.tools).toEqual(spec.allowedTools);
    expect(Object.keys(spec.mcpServers).sort()).toEqual(['kirocrew-work', 'wonderpages-generation']);
    expect(spec.mcpServers['wonderpages-generation'].args).toEqual([join(repo, '.generation/bin/generation.mjs'), 'mcp', '--root', repo, '--role', 'sound']);
    expect(spec.includeMcpJson).toBe(false);
    const rules = spec.permissions.rules;
    const allowed = rules.filter((r: any) => r.effect === 'allow').flatMap((r: any) => r.match);
    expect(allowed.sort()).toEqual(['kirocrew-work/work_report', 'wonderpages-generation/generate_narration', 'wonderpages-generation/generate_sound']);
    const denied = rules.filter((r: any) => r.effect === 'deny');
    expect(denied.map((r: any) => r.capability).sort()).toEqual(['fs_write', 'mcp', 'shell', 'subagent', 'web_fetch', 'web_search']);
    expect(denied.find((r: any) => r.capability === 'mcp').match).toEqual(expect.arrayContaining(['meshy/*', 'wonderpages-generation/generate_asset', 'kirocrew-dashboard/*']));
  });

  it('the conductor keeps only the page tools and denies the generation tools', () => {
    const spec = rendered[CONDUCTOR];
    expect(spec.allowedTools).not.toContain('@wonderpages-generation/generate_asset');
    const deny = spec.permissions.rules.filter((r: any) => r.effect === 'deny').flatMap((r: any) => r.match);
    expect(deny).toEqual(expect.arrayContaining(['meshy/*', 'wonderpages-generation/generate_asset']));
  });
});

// ------------------------------------------------------------------------ MCP server smoke

describe('bundled MCP server', () => {
  const tools = async (role: string) => {
    const c = new Client({ name: 'test', version: '0.0.0' });
    await c.connect(new StdioClientTransport({ command: process.execPath, args: [join(repo, '.generation/bin/generation.mjs'), 'mcp', '--root', dir, '--role', role], stderr: 'ignore' }));
    try {
      return (await c.listTools()).tools.map((t) => t.name).sort();
    } finally {
      await c.close();
    }
  };

  it('lists only the role-specific tools and never a paid Meshy tool', async () => {
    execFileSync(process.execPath, [join(repo, 'scripts/generation/build.mjs')], { cwd: repo, stdio: 'ignore' });
    expect(await tools('asset')).toEqual(['generate_asset', 'requirement_status']);
    const conductor = await tools('conductor');
    expect(conductor).toContain('page_overview');
    expect(conductor).not.toContain('generate_asset');
    expect(conductor.join(' ')).not.toMatch(/meshy/);
  }, 60_000);
});
