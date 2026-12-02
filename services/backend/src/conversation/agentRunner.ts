// Runs the restricted character-conversation agent headless through the existing Kiro CLI invoker.
import { NodeProcessRunner, runAgentForJson, type ProcessRunner } from '@wonderpages/generation-engine';
import { CONVERSATION_CONFIG as C, type AnalysisMetrics } from '@wonderpages/shared';

export const CONVERSATION_AGENT = 'character-conversation';

/** Resolves with the parsed JSON object of the agent's final text, or a neutral failure code. */
export type AgentTurnRunner = (message: string) => Promise<{ ok: true; value: unknown } | { ok: false; code: string }>;

export interface AgentRunnerOptions {
  /** Repository root, used as the CLI's working directory. */
  root: string;
  runner?: ProcessRunner;
  timeoutMs?: number;
  executable?: string;
}

export function createAgentRunner(opts: AgentRunnerOptions): AgentTurnRunner {
  const runner = opts.runner ?? new NodeProcessRunner();
  return async (message) => {
    const metrics: AnalysisMetrics = { durationMs: 0, inputChars: message.length, sentenceCount: 0, entityCount: 0, vocabularyCount: 0, attempts: 0 };
    const r = await runAgentForJson(
      message,
      CONVERSATION_AGENT,
      {
        cwd: opts.root,
        timeoutMs: opts.timeoutMs ?? C.timeouts.agentMs,
        maxStdoutBytes: 256 * 1024,
        maxStderrBytes: 16 * 1024,
        runner,
        ...(opts.executable ? { executable: opts.executable } : {}),
      },
      metrics,
    );
    return r.ok ? r : { ok: false, code: r.error.code };
  };
}
