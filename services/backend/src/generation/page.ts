// Page workflow state: story text, validated analysis and compiled plan, built only with the
// existing storybook-intelligence and scene-planning code (no duplicated intelligence).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  assembleAnalysis,
  buildPrompt,
  buildScenePlanPrompt,
  compileScenePlan,
  issuesToError,
  parseFinalText,
  segmentStory,
  validateAgentOutput,
} from '@wonderpages/generation-engine';
import type { ScenePlan, StorybookAnalysis } from '@wonderpages/shared';
import { type Ledger, registerRequirement } from './ledger';
import { GenerationError, type Paths } from './paths';
import { requirementsFromPlan } from './requirements';
import { cachedFileOk, resultPathFor } from './steps';

const write = (file: string, data: unknown) => {
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, typeof data === 'string' ? data : JSON.stringify(data, null, 2) + '\n');
};
const readJson = <T>(file: string, what: string): T => {
  if (!existsSync(file)) throw new GenerationError('MISSING_' + what.toUpperCase(), `No ${what} recorded for this page yet.`);
  return JSON.parse(readFileSync(file, 'utf8')) as T;
};

export const pageFiles = (paths: Paths, pageId: string) => {
  const dir = paths.page(pageId);
  return { dir, story: join(dir, 'story.txt'), analysis: join(dir, 'analysis.json'), intent: join(dir, 'intent.json'), plan: join(dir, 'plan.json') };
};

/**
 * The start of the current Crew run for a page. Crew keeps an MCP server process alive across runs,
 * so the process start time is not the run start; the CLI writes this marker before launching Crew.
 */
export const runMarkerFile = (paths: Paths, pageId: string): string => join(paths.book, `run-${pageId}.json`);

export function writeRunMarker(paths: Paths, pageId: string, startedAt: string): void {
  write(runMarkerFile(paths, pageId), { pageId, startedAt });
}

/** Run start in ms: the marker when present and valid, else `fallbackMs`. */
export function readRunStartMs(paths: Paths, pageId: string, fallbackMs: number): number {
  try {
    const t = Date.parse((JSON.parse(readFileSync(runMarkerFile(paths, pageId), 'utf8')) as { startedAt?: string }).startedAt ?? '');
    return Number.isFinite(t) ? t : fallbackMs;
  } catch {
    return fallbackMs;
  }
}

export function recordStory(paths: Paths, pageId: string, text: string): void {
  if (text.trim().length === 0) throw new GenerationError('EMPTY_STORY', 'The story text is empty.');
  write(pageFiles(paths, pageId).story, text);
}

export function readStory(paths: Paths, pageId: string): string {
  const f = pageFiles(paths, pageId).story;
  if (!existsSync(f)) throw new GenerationError('MISSING_STORY', 'No story text recorded for this page.');
  return readFileSync(f, 'utf8');
}

/** The exact storybook-analyst input, built by the existing deterministic segmenter. */
export function analysisSeed(paths: Paths, pageId: string): string {
  return buildPrompt(segmentStory(readStory(paths, pageId)));
}

/** Validates the analyst's raw reply against the deterministic segmentation and stores it. */
export function acceptAnalysisReply(paths: Paths, pageId: string, reply: string): StorybookAnalysis {
  const sentences = segmentStory(readStory(paths, pageId));
  const text = parseFinalText(reply);
  if (!text.ok) throw new GenerationError(text.error.code, text.error.message, { ...text.error.details });
  const v = validateAgentOutput(text.value, sentences);
  if (!v.ok) {
    const err = issuesToError(v.issues);
    throw new GenerationError(err.code, err.message, { ...err.details });
  }
  const analysis = assembleAnalysis(sentences, v.output);
  write(pageFiles(paths, pageId).analysis, analysis);
  return analysis;
}

export function recordAnalysis(paths: Paths, pageId: string, analysis: StorybookAnalysis): void {
  write(pageFiles(paths, pageId).analysis, analysis);
}

export function readAnalysis(paths: Paths, pageId: string): StorybookAnalysis {
  return readJson(pageFiles(paths, pageId).analysis, 'analysis');
}

export function planningSeed(paths: Paths, pageId: string): string {
  return buildScenePlanPrompt(readAnalysis(paths, pageId));
}

/** Validates and compiles the architect's raw reply with the existing compiler, then records the plan. */
export function acceptPlanReply(paths: Paths, pageId: string, reply: string, ledger: Ledger): ScenePlan {
  const analysis = readAnalysis(paths, pageId);
  const text = parseFinalText(reply);
  if (!text.ok) throw new GenerationError(text.error.code, text.error.message, { ...text.error.details });
  const compiled = compileScenePlan(text.value, analysis, undefined, { legacySeeAndSpeak: 'reject' });
  if (!compiled.ok) throw new GenerationError(compiled.error.code, compiled.error.message, { ...compiled.error.details });
  write(pageFiles(paths, pageId).intent, text.value);
  recordPlan(paths, pageId, compiled.plan, ledger);
  return compiled.plan;
}

export interface RecompileResult {
  plan: ScenePlan;
  keys: string[];
  newKeys: string[];
  written: boolean;
}

/**
 * Replaces a page's plan from a new intent (compiled against the stored analysis) or a ready plan,
 * then records it. Unless `allowNew`, every Requirement_Key must already be `succeeded` in the
 * ledger; otherwise nothing is written and the offending keys are reported.
 */
export function recompilePlan(
  paths: Paths,
  pageId: string,
  ledger: Ledger,
  source: { intentFile: string } | { planFile: string },
  allowNew: boolean,
): RecompileResult {
  let plan: ScenePlan;
  let intent: unknown;
  if ('intentFile' in source) {
    intent = JSON.parse(readFileSync(source.intentFile, 'utf8'));
    const compiled = compileScenePlan(intent, readAnalysis(paths, pageId), undefined, { legacySeeAndSpeak: 'reject' });
    if (!compiled.ok) throw new GenerationError(compiled.error.code, compiled.error.message, { ...compiled.error.details });
    plan = compiled.plan;
  } else {
    plan = JSON.parse(readFileSync(source.planFile, 'utf8')) as ScenePlan;
  }
  const keys = requirementsFromPlan(ledger.bookId, plan).generated.map((r) => r.key);
  const entries = ledger.read().entries;
  const newKeys = keys.filter((k) => entries[k]?.status !== 'succeeded');
  if (newKeys.length > 0 && !allowNew) {
    throw new GenerationError('NEW_REQUIREMENT_KEYS', 'The new plan needs requirements that are not succeeded in the ledger; nothing was written (pass --allow-new to record them).', { newKeys });
  }
  if (intent !== undefined) write(pageFiles(paths, pageId).intent, intent);
  recordPlan(paths, pageId, plan, ledger);
  return { plan, keys, newKeys, written: true };
}

export interface RequirementSummary {
  key: string;
  kind: 'asset' | 'sound';
  id: string;
  status: string;
  cached: boolean;
  resultPath: string;
}

/** Stores the plan and registers every generated requirement in the ledger (idempotent). */
export function recordPlan(paths: Paths, pageId: string, plan: ScenePlan, ledger: Ledger): RequirementSummary[] {
  write(pageFiles(paths, pageId).plan, plan);
  const reqs = requirementsFromPlan(ledger.bookId, plan);
  return ledger.update((l) =>
    reqs.generated.map((r) => {
      const e = registerRequirement(l, r.key, r.inputs, pageId);
      return {
        key: r.key,
        kind: r.inputs.kind,
        id: r.inputs.kind === 'asset' ? r.inputs.assetId : r.inputs.soundId,
        status: e.status,
        cached: e.status === 'succeeded' && cachedFileOk(e),
        resultPath: resultPathFor(paths, r.key),
      };
    }),
  );
}

export function readPlan(paths: Paths, pageId: string): ScenePlan {
  return readJson(pageFiles(paths, pageId).plan, 'plan');
}

export function requirementSummaries(paths: Paths, pageId: string, ledger: Ledger): RequirementSummary[] {
  const reqs = requirementsFromPlan(ledger.bookId, readPlan(paths, pageId));
  const l = ledger.read();
  return reqs.generated.map((r) => {
    const e = l.entries[r.key];
    return {
      key: r.key,
      kind: r.inputs.kind,
      id: r.inputs.kind === 'asset' ? r.inputs.assetId : r.inputs.soundId,
      status: e?.status ?? 'unregistered',
      cached: e ? e.status === 'succeeded' && cachedFileOk(e) : false,
      resultPath: resultPathFor(paths, r.key),
    };
  });
}
