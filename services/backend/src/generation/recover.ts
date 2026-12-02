// Deterministic completions that need no provider spend and no agent: re-downloading finished Meshy tasks whose GLB
// was rejected (recover) and rebuilding the experience package from the ledger (package). Used by the `recover` and
// `package` CLI commands and by jobs whose only remaining work is packaging.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { RunReport } from '@wonderpages/shared';
import type { PackageResult } from './packaging';
import { buildPackage } from './packaging';
import { type MeshyProvider } from './providers';
import { GenerationError } from './paths';
import { pendingWork } from './resume';
import { runAssetStep, type StepContext, type StepResult } from './steps';

/** A Meshy provider that can only read: any submission attempt is a programming error and is refused. */
export function readOnlyMeshy(real: MeshyProvider): MeshyProvider {
  const refuse = () => {
    throw new GenerationError('RECOVER_NO_SUBMIT', 'Recovery never submits Meshy tasks.');
  };
  return { ...real, createPreview: refuse, refine: refuse, close: () => real.close() };
}

export interface RecoverResult {
  recovered: StepResult[];
  failed: StepResult[];
}

/** Re-downloads every recoverable asset of the page (free). Other requirements are never touched. */
export async function recoverPage(ctx: StepContext, pageId: string): Promise<RecoverResult> {
  const keys = pendingWork(ctx.paths, pageId, ctx.ledger).recover;
  const real = ctx.meshy;
  const safe: StepContext = { ...ctx, ...(real ? { meshy: async () => readOnlyMeshy(await real()) } : {}) };
  const out: RecoverResult = { recovered: [], failed: [] };
  for (const key of keys) {
    const r = await runAssetStep(safe, key);
    (r.status === 'succeeded' ? out.recovered : out.failed).push(r);
  }
  return out;
}

/** Rebuilds the package from the ledger; keeps the mode, Kiro credits, crew data and start time of the previous run. */
export function packageOnly(ctx: StepContext, pageId: string): PackageResult {
  let prev: Partial<RunReport> = {};
  const file = join(ctx.paths.experience(pageId), 'report.json');
  if (existsSync(file)) {
    try {
      prev = JSON.parse(readFileSync(file, 'utf8')) as Partial<RunReport>;
    } catch {
      /* rebuilt from scratch */
    }
  }
  return buildPackage(ctx.paths, pageId, ctx.ledger, {
    mode: prev.mode ?? 'direct',
    startedAt: prev.startedAt ?? new Date().toISOString(),
    ...(prev.kiroCredits !== undefined ? { kiroCredits: prev.kiroCredits } : {}),
    ...(prev.crew ? { crew: prev.crew } : {}),
  });
}
