// One entry for the whole pipeline. Direct_Mode drives analysis, planning and the generation steps
// from TypeScript; Crew_Mode lets the conductor do the same through Kiro Crew. Both end in the same
// buildPackage over the shared ledger, so the Experience_Package is identical in shape.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ProcessRunner } from '@wonderpages/generation-engine';
import { createContext } from './context';
import { conductorSeed, crewOutcome, type CrewOutcome, runConductor } from './crew';
import { generateDirect, type DirectOptions, type DirectResult } from './direct';
import { buildPackage, type PackageResult } from './packaging';
import { pageFiles, recordStory, writeRunMarker } from './page';
import { bookPaths, GenerationError } from './paths';
import { readRunConfig } from './runConfig';
export interface CrewModeOptions {
  /** Kiro credit limit; defaults to run.json's maxKiroCredits. One of them is required. */
  kiroBudget?: number;
  timeoutSeconds?: number;
  idleGraceSeconds?: number;
  runner?: ProcessRunner;
  executable?: string;
}
export type GenerateExperienceOptions = Omit<DirectOptions, 'context'> & {
  mode: 'direct' | 'crew';
  crew?: CrewModeOptions;
  context?: DirectOptions['context'];
};
export interface ExperienceResult extends Partial<Pick<DirectResult, 'steps'>> {
  mode: 'direct' | 'crew';
  /** Absent only when Crew_Mode ended before any plan existed. */
  package?: PackageResult;
  kiroCredits: number;
  /** Crew_Mode only. */
  crew?: CrewOutcome & { exitCode: number };
}
export async function generateExperience(o: GenerateExperienceOptions): Promise<ExperienceResult> {
  if (o.mode === 'direct') {
    const r = await generateDirect(o);
    return { mode: 'direct', package: r.package, steps: r.steps, kiroCredits: r.kiroCredits };
  }
  const startedAt = new Date().toISOString();
  const paths = bookPaths(o.root, o.bookId);
  if (o.story) recordStory(paths, o.pageId, o.story);
  const c = o.crew ?? {};
  const kiroBudget = c.kiroBudget ?? readRunConfig(paths, o.bookId).budget.maxKiroCredits;
  if (kiroBudget === undefined) throw new GenerationError('USAGE', 'Set a Kiro credit budget first: `budget --kiro-credits N` or pass --kiro-budget N.');
  mkdirSync(paths.book, { recursive: true });
  const seedFile = join(paths.book, `seed-${o.pageId}.txt`);
  writeFileSync(seedFile, conductorSeed(paths, o.bookId, o.pageId));
  writeRunMarker(paths, o.pageId, startedAt); // the conductor's tools count only results newer than this
  const run = await runConductor(
    { root: paths.root, seedFile, timeoutSeconds: c.timeoutSeconds ?? 1800, idleGraceSeconds: c.idleGraceSeconds ?? 60, kiroBudget, ...(c.executable ? { executable: c.executable } : {}) },
    c.runner,
  );
  const outcome = { ...crewOutcome(run), exitCode: run.exitCode };
  const kiroCredits = outcome.credits ?? 0;
  if (!existsSync(pageFiles(paths, o.pageId).plan)) return { mode: 'crew', kiroCredits, crew: outcome };
  const ctx = createContext(paths.root, o.bookId);
  const warnings = outcome.ok ? [] : [`Crew run ended with ${outcome.code}: ${outcome.message}`];
  const pkg = buildPackage(paths, o.pageId, ctx.ledger, {
    mode: 'crew',
    startedAt,
    kiroCredits,
    warnings,
    crew: { status: outcome.code, exitCode: run.exitCode, ...(outcome.slot ? { runId: outcome.slot } : {}), ...(outcome.items ? { items: outcome.items } : {}) },
  });
  await ctx.close();
  return { mode: 'crew', package: pkg, kiroCredits, crew: outcome };
}
