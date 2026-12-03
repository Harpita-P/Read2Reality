// Direct_Mode: the same steps, ledger and packaging as Crew_Mode, driven from TypeScript.
import { existsSync, readFileSync } from 'node:fs';
import { analyzeStory, planScene, type ProcessRunner } from '@wonderpages/generation-engine';
import type { ScenePlan, StorybookAnalysis } from '@wonderpages/shared';
import { createContext } from './context';
import { buildPackage, type PackageResult } from './packaging';
import { pageFiles, readAnalysis, readStory, readVisualContext, recordAnalysis, recordPlan, recordStory } from './page';
import { GenerationError } from './paths';
import { pageRequirements } from './narration';
import { pronunciationsQuietly } from './pronunciation';
import { runAssetStep, runNarrationStep, runSoundStep, type StepContext, type StepResult } from './steps';

export interface DirectOptions {
  root: string;
  bookId: string;
  pageId: string;
  story?: string;
  analysis?: StorybookAnalysis;
  plan?: ScenePlan;
  /** Called after every step result (progress). */
  onProgress?: (r: StepResult) => void;
  context?: StepContext & { close?(): Promise<void> };
  maxStepCalls?: number;
  /** Process runner for the analysis and planning agents (tests inject a fake). */
  agentRunner?: ProcessRunner;
}

export interface DirectResult {
  package: PackageResult;
  steps: StepResult[];
  kiroCredits: number;
}

/** Runs analysis and planning if needed, then every requirement, then packaging. */
export async function generateDirect(o: DirectOptions): Promise<DirectResult> {
  const startedAt = new Date().toISOString();
  const ctx = o.context ?? createContext(o.root, o.bookId);
  const { paths, ledger } = ctx;
  let kiroCredits = 0;
  try {
    const f = pageFiles(paths, o.pageId);
    if (o.story) recordStory(paths, o.pageId, o.story);
    if (o.analysis) recordAnalysis(paths, o.pageId, o.analysis);
    if (!existsSync(f.analysis) && !o.plan) {
      const ctx = readVisualContext(paths, o.pageId);
      const r = await analyzeStory(readStory(paths, o.pageId), { cwd: paths.root, ...(o.agentRunner ? { runner: o.agentRunner } : {}), ...(ctx ? { illustrationContext: ctx } : {}) });
      if (!r.ok) throw new GenerationError(r.error.code, r.error.message, { ...r.error.details });
      kiroCredits += r.metrics.credits ?? 0;
      recordAnalysis(paths, o.pageId, r.analysis);
    }
    let plan = o.plan;
    if (!plan && !existsSync(f.plan)) {
      const r = await planScene(readAnalysis(paths, o.pageId), { cwd: paths.root, ...(o.agentRunner ? { runner: o.agentRunner } : {}), ...(ctx ? { illustrationContext: ctx } : {}) });
      if (!r.ok) throw new GenerationError(r.error.code, r.error.message, { ...r.error.details });
      kiroCredits += r.metrics.credits ?? 0;
      plan = r.plan;
    }
    if (plan) recordPlan(paths, o.pageId, plan, ledger);
    else recordPlan(paths, o.pageId, JSON.parse(readFileSync(f.plan, 'utf8')) as ScenePlan, ledger);

    const reqs = pageRequirements(paths, o.bookId, o.pageId, plan ?? (JSON.parse(readFileSync(f.plan, 'utf8')) as ScenePlan));
    const steps: StepResult[] = [];
    const queue = [...reqs];
    const maxCalls = o.maxStepCalls ?? 40;
    const worker = async () => {
      for (let r = queue.shift(); r; r = queue.shift()) {
        for (let calls = 0; calls < maxCalls; calls++) {
          const res = r.inputs.kind === 'asset' ? await runAssetStep(ctx, r.key) : r.inputs.kind === 'narration' ? await runNarrationStep(ctx, r.key) : await runSoundStep(ctx, r.key);
          o.onProgress?.(res);
          if (res.status === 'in_progress' || res.status === 'busy') {
            if (res.status === 'busy') await new Promise((ok) => setTimeout(ok, 2000));
            continue;
          }
          steps.push(res);
          break;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(ctx.config.budget.maxConcurrency, Math.max(1, queue.length)) }, worker));
    await pronunciationsQuietly(ctx, o.pageId); // touch-to-hear names: after narration, optional and non-fatal
    const pkg = buildPackage(paths, o.pageId, ledger, { mode: 'direct', startedAt, kiroCredits });
    return { package: pkg, steps, kiroCredits };
  } finally {
    if (!o.context) await ctx.close?.();
  }
}
