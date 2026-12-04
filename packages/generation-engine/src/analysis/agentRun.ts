import type { AnalysisError, AnalysisMetrics } from '@wonderpages/shared';
import { invokeAgent, INVOKER_DEFAULTS, type InvokerOptions } from './cli/invoker';
import { NodeProcessRunner, type ProcessRunner, type RunRequest, type RunningProcess } from './cli/processRunner';
import { makeError } from './errors';
import { parseFinalText } from './finalText';
import { parseStream } from './jsonl';

export interface AgentRunOptions extends InvokerOptions {
  /** Default false. When true, at most one extra attempt, only after a `TIMEOUT`. */
  retryOnTimeout?: boolean;
  /** Default `new NodeProcessRunner()`. */
    runner?: ProcessRunner;
  /** Sanitized creative direction; part of the prompt builders' input, never passed to the process invoker. */
  creativeDirection?: string;
}

/**
 * Runs one Kiro CLI agent turn and returns the parsed JSON object of its final text. Applies the
 * same strict checks as `analyzeStory` / `planScene` (success status, no truncation, valid JSON).
 * Updates `metrics` (attempts, turn duration, credits) in place and never rejects.
 */
export async function runAgentForJson(
  prompt: string,
  agentName: string,
  options: AgentRunOptions,
  metrics: AnalysisMetrics,
): Promise<{ ok: true; value: unknown } | { ok: false; error: AnalysisError }> {
  const inner = options.runner ?? new NodeProcessRunner();
  const counting: ProcessRunner = {
    start(req: RunRequest): RunningProcess {
      metrics.attempts++;
      return inner.start(req);
    },
  };
  const { retryOnTimeout, runner: _runner, creativeDirection: _cd, ...invokerOptions } = options;

  const attempt = async () => {
    try {
      return await invokeAgent(prompt, invokerOptions, counting, agentName);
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
  if (!outcome.ok) return { ok: false, error: outcome.error };

  const maxLineBytes = options.maxStdoutBytes ?? INVOKER_DEFAULTS.maxStdoutBytes;
  const parsed = parseStream(outcome.stdout, maxLineBytes);
  const run = parsed.runFinished;
  if (run?.turnDurationMs !== undefined) metrics.turnDurationMs = run.turnDurationMs;
  if (run?.meteringUsage !== undefined) metrics.meteringUsage = run.meteringUsage;
  if (run?.credits !== undefined) metrics.credits = run.credits;

  if (parsed.overflow) {
    return { ok: false, error: makeError('OUTPUT_TOO_LARGE', 'A stream line was longer than allowed.', { limitBytes: maxLineBytes, stream: 'line' }) };
  }
  if (!run) {
    return { ok: false, error: makeError('NO_RUN_FINISHED', 'The CLI stream contained no runFinished event.', { eventCount: parsed.events.length }) };
  }
  if (run.status !== 'success') {
    return { ok: false, error: makeError('RUN_NOT_SUCCESSFUL', 'The CLI run did not finish with status "success".', { status: run.status ?? null }) };
  }
  if (run.finalTextTruncated) {
    return { ok: false, error: makeError('TEXT_TRUNCATED', 'The CLI reported that the final text was truncated.', {}) };
  }
  const text = parseFinalText(run.finalText);
  if (!text.ok) return { ok: false, error: text.error };
  return { ok: true, value: text.value };
}
