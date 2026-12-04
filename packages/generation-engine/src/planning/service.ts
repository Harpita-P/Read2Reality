import type { PlanError, PlanMetrics, ScenePlan, StageConfig, StorybookAnalysis } from '@wonderpages/shared';
import { invokeAgent, INVOKER_DEFAULTS, type InvokerOptions } from '../analysis/cli/invoker';
import { NodeProcessRunner, type ProcessRunner, type RunRequest, type RunningProcess } from '../analysis/cli/processRunner';
import { makeError } from '../analysis/errors';
import { parseFinalText } from '../analysis/finalText';
import { parseStream } from '../analysis/jsonl';
import { compileScenePlan } from './compiler';
import { buildScenePlanPrompt } from './prompt';
import { DEFAULT_STAGE_CONFIG } from './stageConfig';

export const SCENE_ARCHITECT_AGENT = 'scene-architect';

export interface PlanSceneOptions extends InvokerOptions {
  /** Default false. When true, at most one extra attempt, only after a `TIMEOUT`. */
  retryOnTimeout?: boolean;
  /** Default `new NodeProcessRunner()`. */
  runner?: ProcessRunner;
    stage?: StageConfig;
  /** Sanitized creative direction passed to the architect as a data block. */
  creativeDirection?: string;
}

export type PlanSceneResult =
  | { ok: true; plan: ScenePlan; metrics: PlanMetrics }
  | { ok: false; error: PlanError; metrics: PlanMetrics };

/**
 * Asks the `scene-architect` agent for a scene and interaction intent for a validated
 * analysis, then validates and compiles it. Mirrors `analyzeStory`: one attempt by default,
 * strict `"success"` status, truncation and final-text checks, never rejects for a
 * specified failure. Sentence text and child-facing prompts come from the compiler.
 */
export async function planScene(analysis: StorybookAnalysis, options: PlanSceneOptions = {}): Promise<PlanSceneResult> {
  const t0 = performance.now();
  const metrics: PlanMetrics = {
    durationMs: 0,
    inputChars: 0,
    sentenceCount: analysis.sentences.length,
    entityCount: analysis.entities.length,
    vocabularyCount: analysis.vocabulary.length,
    attempts: 0,
  };
  const fail = (error: PlanError): PlanSceneResult => ({
    ok: false,
    error,
    metrics: { ...metrics, durationMs: Math.max(0, performance.now() - t0) },
  });

  const prompt = buildScenePlanPrompt(analysis, options.creativeDirection);
  metrics.inputChars = prompt.length;

  const inner = options.runner ?? new NodeProcessRunner();
  const counting: ProcessRunner = {
    start(req: RunRequest): RunningProcess {
      metrics.attempts++;
      return inner.start(req);
    },
  };
  const { retryOnTimeout, runner: _runner, stage: _stage, creativeDirection: _cd, ...invokerOptions } = options;

  const attempt = async () => {
    try {
      return await invokeAgent(prompt, invokerOptions, counting, SCENE_ARCHITECT_AGENT);
    } catch (e) {
      return {
        ok: false as const,
        error: makeError('SPAWN_FAILED', 'The process runner failed unexpectedly.', {
          executable: options.executable ?? INVOKER_DEFAULTS.executable,
          reason: e instanceof Error ? e.message.slice(0, 200) : 'unknown',
        }),
      };
    }
  };

  let outcome = await attempt();
  if (!outcome.ok && outcome.error.code === 'TIMEOUT' && retryOnTimeout === true && !options.signal?.aborted) {
    outcome = await attempt();
  }
  if (!outcome.ok) return fail(outcome.error);

  const maxLineBytes = options.maxStdoutBytes ?? INVOKER_DEFAULTS.maxStdoutBytes;
  const parsed = parseStream(outcome.stdout, maxLineBytes);
  const run = parsed.runFinished;
  if (run?.turnDurationMs !== undefined) metrics.turnDurationMs = run.turnDurationMs;
  if (run?.meteringUsage !== undefined) metrics.meteringUsage = run.meteringUsage;
  if (run?.credits !== undefined) metrics.credits = run.credits;

  if (parsed.overflow) {
    return fail(makeError('OUTPUT_TOO_LARGE', 'A stream line was longer than allowed.', { limitBytes: maxLineBytes, stream: 'line' }));
  }
  if (!run) return fail(makeError('NO_RUN_FINISHED', 'The CLI stream contained no runFinished event.', { eventCount: parsed.events.length }));
  if (run.status !== 'success') {
    return fail(makeError('RUN_NOT_SUCCESSFUL', 'The CLI run did not finish with status "success".', { status: run.status ?? null }));
  }
  if (run.finalTextTruncated) {
    return fail(makeError('TEXT_TRUNCATED', 'The CLI reported that the final text was truncated.', {}));
  }

  const text = parseFinalText(run.finalText);
  if (!text.ok) return fail(text.error);

  const compiled = compileScenePlan(text.value, analysis, options.stage ?? DEFAULT_STAGE_CONFIG, { legacySeeAndSpeak: 'reject', enforcePageCaps: true });
  if (!compiled.ok) return fail(compiled.error);
  return { ok: true, plan: compiled.plan, metrics: { ...metrics, durationMs: Math.max(0, performance.now() - t0) } };
}
