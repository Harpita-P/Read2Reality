// Local stdio MCP server that exposes the deterministic generation steps to Kiro Crew agents.
// Each role sees only its own tools; agents never get file, shell or paid-provider access.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { createContext } from './context';
import { readWorkerReply } from './crewSessions';
import { Ledger } from './ledger';
import { buildPackage } from './packaging';
import { acceptAnalysisReply, acceptPlanReply, analysisSeed, pageFiles, planningSeed, requirementSummaries } from './page';
import { bookPaths, GenerationError } from './paths';
import { runAssetStep, runSoundStep } from './steps';
import { existsSync } from 'node:fs';

export type Role = 'conductor' | 'asset' | 'sound';

const text = (data: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }] });
const fail = (e: unknown) => {
  const g = e instanceof GenerationError ? e : new GenerationError('INTERNAL', String((e as Error)?.message ?? e).slice(0, 300));
  return { isError: true, content: [{ type: 'text' as const, text: JSON.stringify({ ok: false, code: g.code, message: g.message, details: g.details }) }] };
};
const ids = { bookId: z.string().describe('Book id (kebab-case).'), pageId: z.string().describe('Page id (kebab-case).') };

export async function startMcpServer(root: string, role: Role): Promise<void> {
  const server = new McpServer({ name: 'wonderpages-generation', version: '0.1.0' });
  const ledgerFor = (bookId: string) => {
    const p = bookPaths(root, bookId);
    return { paths: p, ledger: new Ledger(p.ledger, p.lock, bookId) };
  };

  if (role === 'conductor') {
    server.registerTool('page_overview', { description: 'What is already recorded for a page and which generation requirements remain.', inputSchema: ids }, async ({ bookId, pageId }) => {
      try {
        const { paths, ledger } = ledgerFor(bookId);
        const f = pageFiles(paths, pageId);
        const reqs = existsSync(f.plan) ? requirementSummaries(paths, pageId, ledger) : [];
        return text({ ok: true, story: existsSync(f.story), analysis: existsSync(f.analysis), analysisPath: f.analysis, plan: existsSync(f.plan), planPath: f.plan, requirements: reqs });
      } catch (e) {
        return fail(e);
      }
    });
    server.registerTool('analysis_seed', { description: 'The exact input to send to the storybook-analyst worker for this page.', inputSchema: ids }, async ({ bookId, pageId }) => {
      try {
        const { paths } = ledgerFor(bookId);
        return text({ ok: true, seed: analysisSeed(paths, pageId), acceptancePath: pageFiles(paths, pageId).analysis });
      } catch (e) {
        return fail(e);
      }
    });
    server.registerTool('submit_analysis', { description: "Validate the storybook-analyst worker's reply (read from its Crew session) and record the analysis.", inputSchema: { ...ids, workerSession: z.string().describe('The worker session slot, e.g. chat-12-1796105312.') } }, async ({ bookId, pageId, workerSession }) => {
      try {
        const { paths } = ledgerFor(bookId);
        const w = readWorkerReply(workerSession, 'storybook-analyst', paths.root);
        const a = acceptAnalysisReply(paths, pageId, w.reply);
        return text({ ok: true, sentences: a.sentences.length, entities: a.entities.map((e) => e.slug), vocabulary: a.vocabulary.length, analysisPath: pageFiles(paths, pageId).analysis });
      } catch (e) {
        return fail(e);
      }
    });
    server.registerTool('planning_seed', { description: 'The exact input to send to the scene-architect worker for this page.', inputSchema: ids }, async ({ bookId, pageId }) => {
      try {
        const { paths } = ledgerFor(bookId);
        return text({ ok: true, seed: planningSeed(paths, pageId), acceptancePath: pageFiles(paths, pageId).plan });
      } catch (e) {
        return fail(e);
      }
    });
    server.registerTool('submit_plan', { description: "Validate and compile the scene-architect worker's reply, record the plan, and return the generation requirements.", inputSchema: { ...ids, workerSession: z.string() } }, async ({ bookId, pageId, workerSession }) => {
      try {
        const { paths, ledger } = ledgerFor(bookId);
        const w = readWorkerReply(workerSession, 'scene-architect', paths.root);
        const plan = acceptPlanReply(paths, pageId, w.reply, ledger);
        return text({ ok: true, sentences: plan.sentences.length, activities: plan.sentences.flatMap((s) => s.activities.map((a) => a.category)), requirements: requirementSummaries(paths, pageId, ledger) });
      } catch (e) {
        return fail(e);
      }
    });
    server.registerTool('package_page', { description: 'Assemble the experience package from the ledger and report what is complete or missing.', inputSchema: ids }, async ({ bookId, pageId }) => {
      try {
        const { paths, ledger } = ledgerFor(bookId);
        const r = buildPackage(paths, pageId, ledger, { mode: 'crew', startedAt: new Date().toISOString() });
        return text({ ok: true, complete: r.complete, dir: r.dir, warnings: r.pkg.report.warnings, sceneGraphWarnings: r.sceneGraphWarnings, requirements: r.pkg.report.requirements });
      } catch (e) {
        return fail(e);
      }
    });
  }

  const status = { bookId: z.string(), key: z.string().describe('Requirement key from the work item seed.') };
  server.registerTool('requirement_status', { description: 'Current ledger status of one requirement (free, read-only).', inputSchema: status }, async ({ bookId, key }) => {
    try {
      const e = ledgerFor(bookId).ledger.read().entries[key];
      if (!e) throw new GenerationError('UNKNOWN_REQUIREMENT', `No ledger entry for ${key}.`);
      return text({ ok: true, key, status: e.status, attempts: e.attempts, lastError: e.lastError ?? null, hasFile: !!e.file });
    } catch (e) {
      return fail(e);
    }
  });
  if (role === 'asset') {
    server.registerTool('generate_asset', { description: 'Run (or continue) the guarded generation of one 3D asset requirement. Idempotent: call again while status is in_progress or busy.', inputSchema: status }, async ({ bookId, key }) => {
      const ctx = createContext(root, bookId);
      try {
        return text(await runAssetStep(ctx, key, 90));
      } catch (e) {
        return fail(e);
      } finally {
        await ctx.close();
      }
    });
  }
  if (role === 'sound') {
    server.registerTool('generate_sound', { description: 'Run the guarded generation of one sound requirement. Idempotent.', inputSchema: status }, async ({ bookId, key }) => {
      const ctx = createContext(root, bookId);
      try {
        return text(await runSoundStep(ctx, key));
      } catch (e) {
        return fail(e);
      } finally {
        await ctx.close();
      }
    });
  }
  await server.connect(new StdioServerTransport());
}
