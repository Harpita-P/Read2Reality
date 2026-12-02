// Local stdio MCP server that exposes the deterministic generation steps to Kiro Crew agents.
// Each role sees only its own tools; agents never get file, shell or paid-provider access.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { createContext } from './context';
import { PlanAttempts } from './attempts';
import { assertQueueComplete, requirementQueue } from './completion';
import { Ledger } from './ledger';
import { buildPackage } from './packaging';
import { pageFiles, readPlan, readRunPhase, readRunStartMs, requirementSummaries } from './page';
import { discoveryAnalysisDispatchSeed, discoveryAnalysisDone, discoveryPlanDispatchSeed, submitDiscoveryAnalysis, submitDiscoveryPlan } from './discoveryCrew';
import { readPageFeatures } from './features';
import { analysisDispatchSeed, planningDispatchSeed, submitAnalysis, submitPlan } from './submit';
import { bookPaths, GenerationError } from './paths';
import { runAssetStep, runNarrationStep, runSoundStep } from './steps';
import { existsSync } from 'node:fs';
import { eligibleSlugs, personaDispatchSeed, submitPersonas } from './personas';
import { personasFile } from './conversationRequirements';
import { readConversationConfig } from './runConfig';
import { readAnalysis } from './page';

export type Role = 'conductor' | 'asset' | 'sound';

const text = (data: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }] });
const fail = (e: unknown) => {
  const g = e instanceof GenerationError ? e : new GenerationError('INTERNAL', String((e as Error)?.message ?? e).slice(0, 300));
  return { isError: true, content: [{ type: 'text' as const, text: JSON.stringify({ ok: false, code: g.code, message: g.message, details: g.details }) }] };
};
/** The Plan_Phase never dispatches generation workers: the paid queue and packaging tools refuse during a plan run. */
function assertNotPlanPhase(paths: ReturnType<typeof bookPaths>, pageId: string): void {
  if (readRunPhase(paths, pageId) === 'plan') throw new GenerationError('PLAN_PHASE', 'This is the plan phase: no generation requirement is dispatched and nothing is packaged. Finish the plan rounds and stop.');
}
const ids = { bookId: z.string().describe('Book id (kebab-case).'), pageId: z.string().describe('Page id (kebab-case).') };

export async function startMcpServer(root: string, role: Role): Promise<void> {
  const server = new McpServer({ name: 'wonderpages-generation', version: '0.1.0' });
  // Crew reuses this process across runs, so the run start comes from the marker the CLI writes
  // before each run (process start only as a fallback for manual use).
  const processStartedMs = Date.now();
  const planAttempts = new PlanAttempts();
  const runStart = (paths: ReturnType<typeof bookPaths>, pageId: string): number => {
    const t = readRunStartMs(paths, pageId, processStartedMs);
    planAttempts.useRun(t);
    return t;
  };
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
        const eligible = existsSync(f.analysis) ? eligibleSlugs(readAnalysis(paths, pageId)) : [];
        const personas = existsSync(personasFile(paths, pageId));
        // The page's parent toggles (features.json) gate the optional rounds; without the file nothing new is wanted.
        const features = readPageFeatures(paths, pageId);
        const personasWanted = eligible.length > 0 && !personas && (readConversationConfig(paths, bookId).approved || features?.conversations === true);
        const planned = existsSync(f.plan);
        const discoveriesInPlan = planned && (readPlan(paths, pageId).discoveries?.length ?? 0) > 0;
        const discoveriesAnalysed = discoveryAnalysisDone(paths, pageId);
        const discoveriesWanted = features?.discoveries === true && existsSync(f.analysis) && planned && !discoveriesInPlan && !discoveriesAnalysed;
        return text({ ok: true, story: existsSync(f.story), analysis: existsSync(f.analysis), analysisPath: f.analysis, plan: planned, planPath: f.plan, personas, personasWanted, eligibleCharacters: eligible, discoveriesWanted, discoveriesAnalysed, discoveries: discoveriesInPlan, phase: readRunPhase(paths, pageId) ?? null, requirements: reqs });
      } catch (e) {
        return fail(e);
      }
    });
    server.registerTool('analysis_seed', { description: 'The exact seed to dispatch to the storybook-analyst worker, budget line included. Pass it unchanged: submit_analysis rejects any other input.', inputSchema: ids }, async ({ bookId, pageId }) => {
      try {
        const { paths } = ledgerFor(bookId);
        return text({ ok: true, seed: analysisDispatchSeed(paths, pageId), acceptancePath: pageFiles(paths, pageId).analysis });
      } catch (e) {
        return fail(e);
      }
    });
    server.registerTool('submit_analysis', { description: "Validate the storybook-analyst worker's reply (read from its Crew session) and record the analysis.", inputSchema: { ...ids, workerSession: z.string().describe('The worker session slot, e.g. chat-12-1796105312.') } }, async ({ bookId, pageId, workerSession }) => {
      try {
        const { paths } = ledgerFor(bookId);
        const { analysis: a, seedSha256 } = submitAnalysis(paths, pageId, workerSession);
        return text({ ok: true, seedSha256, sentences: a.sentences.length, entities: a.entities.map((e) => e.slug), vocabulary: a.vocabulary.length, analysisPath: pageFiles(paths, pageId).analysis });
      } catch (e) {
        return fail(e);
      }
    });
    server.registerTool('planning_seed', { description: 'The exact seed to dispatch to the scene-architect worker, budget line included (after a rejection it carries the validation issues). Pass it unchanged: submit_plan rejects any other input. Fails with PLAN_ATTEMPTS_EXHAUSTED when no further attempt is allowed.', inputSchema: ids }, async ({ bookId, pageId }) => {
      try {
        const { paths } = ledgerFor(bookId);
        runStart(paths, pageId);
        return text({ ok: true, seed: planningDispatchSeed(paths, pageId, planAttempts), attempt: planAttempts.rejections(pageId) + 1, acceptancePath: pageFiles(paths, pageId).plan });
      } catch (e) {
        return fail(e);
      }
    });
    server.registerTool('submit_plan', { description: "Validate and compile the scene-architect worker's reply, record the plan, and return the generation requirements.", inputSchema: { ...ids, workerSession: z.string() } }, async ({ bookId, pageId, workerSession }) => {
      try {
        const { paths, ledger } = ledgerFor(bookId);
        runStart(paths, pageId);
        const { plan, seedSha256, attempt } = submitPlan(paths, pageId, ledger, workerSession, planAttempts);
        return text({ ok: true, seedSha256, attempt, sentences: plan.sentences.length, activities: plan.sentences.flatMap((s) => s.activities.map((a) => a.category)), requirements: requirementSummaries(paths, pageId, ledger) });
      } catch (e) {
        return fail(e);
      }
    });
    server.registerTool('discovery_analysis_seed', { description: 'The exact seed to dispatch to the storybook-analyst worker for the Word Discovery round (discovery mode), budget line included. Pass it unchanged: submit_discovery_analysis rejects any other input.', inputSchema: ids }, async ({ bookId, pageId }) => {
      try {
        const { paths } = ledgerFor(bookId);
        return text({ ok: true, seed: discoveryAnalysisDispatchSeed(paths, pageId), acceptancePath: pageFiles(paths, pageId).dir + '/discoveries.analysis.json' });
      } catch (e) {
        return fail(e);
      }
    });
    server.registerTool('submit_discovery_analysis', { description: "Validate the storybook-analyst worker's discovery reply (read from its Crew session) and record it. The analysis itself is not changed until the discovery plan is submitted.", inputSchema: { ...ids, workerSession: z.string() } }, async ({ bookId, pageId, workerSession }) => {
      try {
        const { paths } = ledgerFor(bookId);
        const { discoveries, seedSha256 } = submitDiscoveryAnalysis(paths, pageId, workerSession);
        return text({ ok: true, seedSha256, discoveries: discoveries.length, words: discoveries.map((d) => d.word) });
      } catch (e) {
        return fail(e);
      }
    });
    server.registerTool('discovery_plan_seed', { description: 'The exact seed to dispatch to the scene-architect worker for the Word Discovery round (discovery mode), budget line included. Fails with NO_DISCOVERIES when the analyst found none (skip the round).', inputSchema: ids }, async ({ bookId, pageId }) => {
      try {
        const { paths } = ledgerFor(bookId);
        return text({ ok: true, seed: discoveryPlanDispatchSeed(paths, pageId), acceptancePath: pageFiles(paths, pageId).plan });
      } catch (e) {
        return fail(e);
      }
    });
    server.registerTool('submit_discovery_plan', { description: "Validate and compile the scene-architect worker's discovery reply, merge it into the plan (story part must stay identical) and register the new requirements as pending. Nothing paid runs.", inputSchema: { ...ids, workerSession: z.string() } }, async ({ bookId, pageId, workerSession }) => {
      try {
        const { paths, ledger } = ledgerFor(bookId);
        const { report, seedSha256 } = submitDiscoveryPlan(paths, pageId, ledger, workerSession);
        return text({ ok: true, seedSha256, counts: report.counts, estimate: report.estimate });
      } catch (e) {
        return fail(e);
      }
    });
    server.registerTool(
      'persona_seed',
      { description: 'The exact seed to dispatch to the character-persona-designer worker, budget line included (it embeds the account voice list). Pass it unchanged: submit_personas rejects any other input. Fails with NO_ELIGIBLE_CHARACTERS when the analysis has no eligible character.', inputSchema: { ...ids, only: z.string().optional().describe('Optional entity slug to plan a single character.') } },
      async ({ bookId, pageId, only }) => {
        try {
          const { paths } = ledgerFor(bookId);
          return text({ ok: true, seed: await personaDispatchSeed(paths, pageId, only ? { only: [only] } : {}), acceptancePath: personasFile(paths, pageId) });
        } catch (e) {
          return fail(e);
        }
      },
    );
    server.registerTool(
      'submit_personas',
      { description: "Validate the character-persona-designer worker's reply (read from its Crew session), record the personas and return the cost report. Nothing paid runs.", inputSchema: { ...ids, workerSession: z.string() } },
      async ({ bookId, pageId, workerSession }) => {
        try {
          const { paths, ledger } = ledgerFor(bookId);
          const { report, seedSha256 } = submitPersonas(paths, pageId, ledger, workerSession);
          return text({ ok: true, seedSha256, characters: report.characters.map((c) => c.entityRef), charactersToGenerate: report.charactersToGenerate, estimatedCredits: report.estimatedCredits, personasPath: personasFile(paths, pageId) });
        } catch (e) {
          return fail(e);
        }
      },
    );
    server.registerTool(
      'requirement_queue',
      { description: 'Every generation requirement of the page plan with its agent (asset-generator, or sound-designer for sounds, narration and character greetings and fallbacks), work item title, resultPath and whether it has a terminal result from this run (succeeded, reused, skipped, failed or ambiguous). Dispatch one item for each entry with terminal false.', inputSchema: ids },
      async ({ bookId, pageId }) => {
        try {
          const { paths, ledger } = ledgerFor(bookId);
          assertNotPlanPhase(paths, pageId);
          const q = requirementQueue(paths, pageId, ledger, runStart(paths, pageId));
          return text({ ok: true, total: q.items.length, pendingCount: q.pending.length, complete: q.complete, requirements: q.items });
        } catch (e) {
          return fail(e);
        }
      },
    );
    server.registerTool('package_page', { description: 'Assemble the experience package from the ledger. Refused with REQUIREMENTS_PENDING until every requirement has a terminal result from this run.', inputSchema: ids }, async ({ bookId, pageId }) => {
      try {
        const { paths, ledger } = ledgerFor(bookId);
        assertNotPlanPhase(paths, pageId);
        const since = runStart(paths, pageId);
        assertQueueComplete(requirementQueue(paths, pageId, ledger, since));
        const r = buildPackage(paths, pageId, ledger, { mode: 'crew', startedAt: new Date(since).toISOString() });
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
  if (role === 'sound') {
    server.registerTool('generate_narration', { description: 'Run the guarded generation of one Read Aloud narration requirement (kind narration: one sentence of text to speech). Idempotent.', inputSchema: status }, async ({ bookId, key }) => {
      const ctx = createContext(root, bookId);
      try {
        return text(await runNarrationStep(ctx, key));
      } catch (e) {
        return fail(e);
      } finally {
        await ctx.close();
      }
    });
  }
  await server.connect(new StdioServerTransport());
}
