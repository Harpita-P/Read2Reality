import {
  ANALYSIS_LIMITS,
  STORYBOOK_ANALYSIS_SCHEMA_VERSION,
  type AnalysisError,
  type AnalysisMetrics,
  type StorybookAnalysis,
  type VisualContext,
} from '@wonderpages/shared';
import { assembleAnalysis } from './assemble';
import { invokeAgent, INVOKER_DEFAULTS, type InvokerOptions } from './cli/invoker';
import { NodeProcessRunner, type ProcessRunner, type RunRequest, type RunningProcess } from './cli/processRunner';
import { issuesToError, makeError } from './errors';
import { parseFinalText } from './finalText';
import { parseStream, type RunFinishedInfo } from './jsonl';
import { buildPrompt } from './prompt';
import { segmentStory } from './segmenter';
import { validateAgentOutput } from './validator';

export interface AnalyzeOptions extends InvokerOptions {
  /** Default false. When true, at most one extra attempt, only after a `TIMEOUT`. */
    retryOnTimeout?: boolean;
  /** Sanitized creative direction passed to the analyst as a data block. */
  creativeDirection?: string;
  /** Default `new NodeProcessRunner()`. */
  runner?: ProcessRunner;
  /** Per-line byte limit for the stream parser. Defaults to `maxStdoutBytes`. */
  maxLineBytes?: number;
  /**
   * Default false. When true the prompt carries the discovery config and the agent may also return
   * optional `discoveries` (validated deterministically). Use `analyzeDiscoveries` to enrich a stored analysis.
   */
  includeDiscoveries?: boolean;
  /** Optional illustration notes; sent only inside `<illustration_context>` and validated against the story text. */
  illustrationContext?: VisualContext;
}

export type AnalyzeResult =
  | { ok: true; analysis: StorybookAnalysis; metrics: AnalysisMetrics }
  | { ok: false; error: AnalysisError; metrics: AnalysisMetrics };

export const EMPTY_INPUT_WARNING = 'No analyzable story text.';

export function emptyAnalysis(): StorybookAnalysis {
  return {
    schemaVersion: STORYBOOK_ANALYSIS_SCHEMA_VERSION,
    sentences: [],
    entities: [],
    vocabulary: [],
    warnings: [EMPTY_INPUT_WARNING],
  };
}

const SUCCESS_STATUS = 'success';

/**
 * Segments `source`, asks the `storybook-analyst` agent for semantic analysis, validates it, and
 * returns an analysis whose sentence text always comes from the Segmenter.
 *
 * Resolves for every specified failure; it does not reject. Programming errors in the pure
 * pipeline stages are not mapped to an error code, but anything thrown by the runner is.
 */
export async function analyzeStory(source: string, options: AnalyzeOptions = {}): Promise<AnalyzeResult> {
  const t0 = performance.now();
  const duration = (): number => Math.max(0, performance.now() - t0);
  const inputChars = source.length;
  const base: AnalysisMetrics = {
    durationMs: 0,
    inputChars,
    sentenceCount: 0,
    entityCount: 0,
    vocabularyCount: 0,
    attempts: 0,
  };
  const fail = (error: AnalysisError, extra: Partial<AnalysisMetrics> = {}): AnalyzeResult => ({
    ok: false,
    error,
    metrics: { ...base, ...extra, durationMs: duration() },
  });

  if (inputChars > ANALYSIS_LIMITS.maxSourceChars) {
    return fail(
      makeError('INPUT_TOO_LARGE', 'Source text is longer than the allowed maximum.', {
        chars: inputChars,
        limit: ANALYSIS_LIMITS.maxSourceChars,
      }),
    );
  }

  const sentences = segmentStory(source);
  if (sentences.length === 0) {
    return { ok: true, analysis: emptyAnalysis(), metrics: { ...base, durationMs: duration() } };
  }
  const known = { sentenceCount: sentences.length };
  const prompt = buildPrompt(sentences, {
    discoveries: options.includeDiscoveries === true,
        ...(options.illustrationContext ? { illustrationContext: options.illustrationContext } : {}),
    ...(options.creativeDirection ? { creativeDirection: options.creativeDirection } : {}),
  });

  const inner = options.runner ?? new NodeProcessRunner();
  let attempts = 0;
  const counting: ProcessRunner = {
    start(req: RunRequest): RunningProcess {
      attempts++;
      return inner.start(req);
    },
  };
  const maxStdout = options.maxStdoutBytes ?? INVOKER_DEFAULTS.maxStdoutBytes;
  const maxLineBytes = options.maxLineBytes ?? maxStdout;
  const { retryOnTimeout: _r, runner: _n, maxLineBytes: _m, includeDiscoveries: _d, illustrationContext: _c, creativeDirection: _cd, ...invokerOptions } = options;

  let stream: RunFinishedInfo | undefined;
  let streamMetrics: Partial<AnalysisMetrics> = {};
  const withAttempts = (): Partial<AnalysisMetrics> => ({ ...known, attempts, ...streamMetrics });

  const attempt = async (): Promise<
    { ok: true; stdout: Uint8Array[] } | { ok: false; error: AnalysisError }
  > => {
    try {
      const r = await invokeAgent(prompt, invokerOptions, counting);
      return r.ok ? { ok: true, stdout: r.stdout } : { ok: false, error: r.error };
    } catch (e) {
      // A misbehaving runner (for example a process object missing methods).
      return {
        ok: false,
        error: makeError('SPAWN_FAILED', 'The process runner failed unexpectedly.', {
          executable: options.executable ?? INVOKER_DEFAULTS.executable,
          reason: e instanceof Error ? e.message.slice(0, 200) : 'unknown',
        }),
      };
    }
  };

  let outcome = await attempt();
  if (!outcome.ok && outcome.error.code === 'TIMEOUT' && options.retryOnTimeout === true) {
    outcome = options.signal?.aborted
      ? {
          ok: false,
          error: makeError('ABORTED', 'Analysis was aborted before the retry started.', {
            phase: 'before-start',
          }),
        }
      : await attempt();
  }
  if (!outcome.ok) return fail(outcome.error, withAttempts());

  const parsed = parseStream(outcome.stdout, maxLineBytes);
  stream = parsed.runFinished;
  if (stream) {
    if (stream.turnDurationMs !== undefined) streamMetrics.turnDurationMs = stream.turnDurationMs;
    if (stream.meteringUsage !== undefined) streamMetrics.meteringUsage = stream.meteringUsage;
    if (stream.credits !== undefined) streamMetrics.credits = stream.credits;
  }

  if (parsed.overflow) {
    return fail(
      makeError('OUTPUT_TOO_LARGE', 'A stream line was longer than allowed.', {
        limitBytes: maxLineBytes,
        stream: 'line',
      }),
      withAttempts(),
    );
  }
  if (!stream) {
    return fail(
      makeError('NO_RUN_FINISHED', 'The CLI stream contained no runFinished event.', {
        eventCount: parsed.events.length,
      }),
      withAttempts(),
    );
  }
  if (stream.status !== SUCCESS_STATUS) {
    return fail(
      makeError('RUN_NOT_SUCCESSFUL', 'The CLI run did not finish with status "success".', {
        status: stream.status ?? null,
      }),
      withAttempts(),
    );
  }
  if (stream.finalTextTruncated) {
    return fail(
      makeError('TEXT_TRUNCATED', 'The CLI reported that the final text was truncated.', {
        finalTextLength: typeof stream.finalText === 'string' ? stream.finalText.length : 0,
      }),
      withAttempts(),
    );
  }

  const text = parseFinalText(stream.finalText);
  if (!text.ok) return fail(text.error, withAttempts());

  const validated = validateAgentOutput(text.value, sentences, { illustrationContext: options.illustrationContext });
  if (!validated.ok) return fail(issuesToError(validated.issues), withAttempts());

  const analysis = assembleAnalysis(sentences, validated.output);
  return {
    ok: true,
    analysis,
    metrics: {
      ...base,
      ...streamMetrics,
      attempts,
      sentenceCount: analysis.sentences.length,
      entityCount: analysis.entities.length,
      vocabularyCount: analysis.vocabulary.length,
      durationMs: duration(),
    },
  };
}
