import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ANALYSIS_LIMITS, type AnalysisErrorCode } from '@wonderpages/shared';
import { analyzeStory, type AnalyzeOptions, type AnalyzeResult } from '../src/analysis/service';
import { assembleAnalysis } from '../src/analysis/assemble';
import { segmentStory } from '../src/analysis/segmenter';
import { buildPrompt } from '../src/analysis/prompt';
import { AGENT_ARGS } from '../src/analysis/cli/invoker';
import { errnoError } from './support/fakeProcessRunner';
import {
  SAMPLE_STORY,
  ScriptedRunner,
  buildStream,
  settleWithTimers,
  streamScript,
  type Script,
} from './support/serviceHarness';
import { makeSentence } from './support/agentOutputArbitrary';

const sentences = segmentStory(SAMPLE_STORY);

const goodOutput = {
  schemaVersion: 'storybook-analysis.agent.v1',
  sentences: [
    { id: 's1', index: 0, entitySlugs: ['lily', 'box'], actions: [{ id: 's1-a1', verb: 'open', actorSlug: 'lily', targetSlug: 'box', description: 'Lily opens the box.' }] },
    { id: 's2', index: 1, entitySlugs: ['cat', 'box'], actions: [] },
    { id: 's3', index: 2, entitySlugs: ['lily', 'cat'], actions: [] },
  ],
  entities: [
    { slug: 'lily', label: 'Lily', kind: 'character', visualDescription: 'a girl', descriptionSource: 'generic', firstSentenceId: 's1', sentenceIds: ['s1', 's3'] },
    { slug: 'box', label: 'Box', kind: 'object', visualDescription: 'a bright red box', descriptionSource: 'text', firstSentenceId: 's1', sentenceIds: ['s1', 's2'] },
    { slug: 'cat', label: 'Cat', kind: 'character', visualDescription: 'a small orange cat', descriptionSource: 'text', firstSentenceId: 's2', sentenceIds: ['s2', 's3'] },
  ],
  vocabulary: [{ word: 'cat', sentenceIds: ['s2', 's3'], entitySlugs: ['cat'] }],
  warnings: [],
};

const good = (extra: Parameters<typeof buildStream>[0] = {}): Script =>
  streamScript(buildStream({ finalText: JSON.stringify(goodOutput), turnDurationMs: 1500, credits: 0.25, ...extra }));

function expectFailure(r: AnalyzeResult, code: AnalysisErrorCode) {
  expect(r.ok).toBe(false);
  if (r.ok) throw new Error('unreachable');
  expect(r.error.code).toBe(code);
  expect('analysis' in r).toBe(false);
  return r;
}

describe('analyzeStory', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    expect(vi.getTimerCount()).toBe(0);
    vi.useRealTimers();
  });

  /** Runs the service and asserts the cleanup invariants for every outcome. */
  async function run(source: string, scripts: Script[], options: AnalyzeOptions = {}) {
    const runner = new ScriptedRunner(scripts);
    const result = await settleWithTimers(analyzeStory(source, { runner, ...options }));
    expect(runner.allCleaned).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    return { result, runner };
  }

  it('returns a validated analysis with Segmenter text and metrics', async () => {
    const { result, runner } = await run(SAMPLE_STORY, [good()]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.analysis.sentences.map((s) => s.text)).toEqual(sentences.map((s) => s.text));
    expect(result.analysis.sentences.map((s) => s.sourceRange)).toEqual(sentences.map((s) => s.sourceRange));
    expect(result.metrics).toMatchObject({
      inputChars: SAMPLE_STORY.length,
      sentenceCount: 3,
      entityCount: 3,
      vocabularyCount: 1,
      attempts: 1,
      turnDurationMs: 1500,
      credits: 0.25,
      meteringUsage: [{ value: 0.25, unit: 'credit', unitPlural: 'credits' }],
    });
    expect(result.metrics.durationMs).toBeGreaterThanOrEqual(0);
    expect(runner.requests[0]!.args).toEqual([...AGENT_ARGS, buildPrompt(sentences)]);
  });

  it('calls the invoker with the default agent: args are exactly [...AGENT_ARGS, prompt] (scene-interaction-planner 13.3)', async () => {
    const { runner } = await run(SAMPLE_STORY, [good()]);
    const prompt = buildPrompt(sentences);
    expect(runner.requests[0]!.args).toEqual([...AGENT_ARGS, prompt]);
    expect(runner.requests[0]!.args[AGENT_ARGS.indexOf('--agent') + 1]).toBe('storybook-analyst');
  });

  it('passes cwd to the runner', async () => {
    const { runner } = await run(SAMPLE_STORY, [good()], { cwd: '/some/workspace' });
    expect(runner.requests[0]!.cwd).toBe('/some/workspace');
  });

  it.each([['failed'], ['Success'], ['ok'], ['']])('rejects status %j', async (status) => {
    const { result } = await run(SAMPLE_STORY, [good({ status })]);
    const r = expectFailure(result, 'RUN_NOT_SUCCESSFUL');
    expect(r.error.details.status).toBe(status);
    expect(r.metrics).toMatchObject({ attempts: 1, sentenceCount: 3, turnDurationMs: 1500, credits: 0.25 });
  });

  it('rejects a missing status', async () => {
    const { result } = await run(SAMPLE_STORY, [good({ status: null })]);
    expect(expectFailure(result, 'RUN_NOT_SUCCESSFUL').error.details.status).toBeNull();
  });

  it('reports truncated final text before parsing it', async () => {
    const { result } = await run(SAMPLE_STORY, [good({ truncated: true })]);
    expectFailure(result, 'TEXT_TRUNCATED');
  });

  it('reports a stream without runFinished', async () => {
    const { result } = await run(SAMPLE_STORY, [good({ omitRunFinished: true })]);
    const r = expectFailure(result, 'NO_RUN_FINISHED');
    expect(r.metrics.attempts).toBe(1);
  });

  it.each([
    ['fenced', '```json\n{}\n```'],
    ['array', '[]'],
    ['absent', undefined],
    ['non-string', 5],
  ])('maps %s final text to MALFORMED_JSON', async (_n, finalText) => {
    const { result } = await run(SAMPLE_STORY, [streamScript(buildStream({ finalText }))]);
    expectFailure(result, 'MALFORMED_JSON');
  });

  it('rejects an agent-supplied sentence text field (no partial analysis)', async () => {
    const bad = structuredClone(goodOutput) as Record<string, any>;
    bad.sentences[1].text = 'A small orange cat jumps out ofthe box.';
    const { result } = await run(SAMPLE_STORY, [streamScript(buildStream({ finalText: JSON.stringify(bad) }))]);
    const r = expectFailure(result, 'SCHEMA_INVALID');
    expect((r.error.details.issues as Array<{ code: string }>).some((i) => i.code === 'UNKNOWN_FIELD')).toBe(true);
  });

  it('maps a sentence-list mismatch to SEGMENTATION_MISMATCH', async () => {
    const bad = structuredClone(goodOutput);
    bad.sentences.pop();
    const { result } = await run(SAMPLE_STORY, [streamScript(buildStream({ finalText: JSON.stringify(bad) }))]);
    expectFailure(result, 'SEGMENTATION_MISMATCH');
  });

  it('maps a vocabulary word absent from the text to INTEGRITY_VIOLATION', async () => {
    const bad = structuredClone(goodOutput);
    bad.vocabulary[0]!.word = 'ofthe';
    const { result } = await run(SAMPLE_STORY, [streamScript(buildStream({ finalText: JSON.stringify(bad) }))]);
    expectFailure(result, 'INTEGRITY_VIOLATION');
  });

  it('reports non-zero exit with attempts and no stream metrics', async () => {
    const { result } = await run(SAMPLE_STORY, [{ kind: 'stream', chunks: [], code: 2, stderr: 'boom' }]);
    const r = expectFailure(result, 'NON_ZERO_EXIT');
    expect(r.metrics).toMatchObject({ attempts: 1, sentenceCount: 3, entityCount: 0 });
    expect(r.metrics.turnDurationMs).toBeUndefined();
  });

  it('maps a synchronous spawn throw to CLI_NOT_FOUND / SPAWN_FAILED and counts the attempt', async () => {
    const a = await run(SAMPLE_STORY, [{ kind: 'throw', error: errnoError('ENOENT') }]);
    expect(expectFailure(a.result, 'CLI_NOT_FOUND').metrics.attempts).toBe(1);
    const b = await run(SAMPLE_STORY, [{ kind: 'throw', error: errnoError('EACCES') }]);
    expectFailure(b.result, 'SPAWN_FAILED');
  });

  it('maps a runner that returns a broken process object to SPAWN_FAILED instead of throwing', async () => {
    const { result } = await run(SAMPLE_STORY, [{ kind: 'broken' }]);
    expectFailure(result, 'SPAWN_FAILED');
  });

  it('reports a stdout cap overflow and a per-line overflow', async () => {
    const big = await run(SAMPLE_STORY, [good()], { maxStdoutBytes: 100, killGraceMs: 10 });
    expectFailure(big.result, 'OUTPUT_TOO_LARGE');
    const line = await run(SAMPLE_STORY, [good()], { maxLineBytes: 100 });
    const r = expectFailure(line.result, 'OUTPUT_TOO_LARGE');
    expect(r.error.details).toMatchObject({ limitBytes: 100, stream: 'line' });
  });

  it('does not spawn for a pre-aborted signal', async () => {
    const ctrl = new AbortController();
    ctrl.abort();
    const { result, runner } = await run(SAMPLE_STORY, [good()], { signal: ctrl.signal });
    const r = expectFailure(result, 'ABORTED');
    expect(runner.startCount).toBe(0);
    expect(r.metrics.attempts).toBe(0);
  });

  it('terminates the process when aborted while running', async () => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 500);
    const { result, runner } = await run(SAMPLE_STORY, [{ kind: 'hang' }], { signal: ctrl.signal, killGraceMs: 100 });
    clearTimeout(timer);
    expectFailure(result, 'ABORTED');
    expect(runner.last.kills.map((k) => k.signal)).toEqual(['SIGTERM', 'SIGKILL']);
  });

  describe('retry policy', () => {
    const hang: Script = { kind: 'hang' };
    const opts = { timeoutMs: 100, killGraceMs: 10 };

    it('makes exactly one attempt on timeout by default', async () => {
      const { result, runner } = await run(SAMPLE_STORY, [hang, good()], opts);
      expect(expectFailure(result, 'TIMEOUT').metrics.attempts).toBe(1);
      expect(runner.startCount).toBe(1);
    });

    it('retries once after TIMEOUT when enabled, and can then succeed', async () => {
      const { result, runner } = await run(SAMPLE_STORY, [hang, good()], { ...opts, retryOnTimeout: true });
      expect(result.ok).toBe(true);
      expect(result.metrics.attempts).toBe(2);
      expect(runner.startCount).toBe(2);
    });

    it('stops after one retry when both attempts time out', async () => {
      const { result, runner } = await run(SAMPLE_STORY, [hang], { ...opts, retryOnTimeout: true });
      expect(expectFailure(result, 'TIMEOUT').metrics.attempts).toBe(2);
      expect(runner.startCount).toBe(2);
    });

    it('does not retry other failures', async () => {
      const { result, runner } = await run(SAMPLE_STORY, [{ kind: 'stream', chunks: [], code: 1 }, good()], {
        ...opts,
        retryOnTimeout: true,
      });
      expectFailure(result, 'NON_ZERO_EXIT');
      expect(runner.startCount).toBe(1);
    });

    it('does not start the retry when aborted after the timeout', async () => {
      const ctrl = new AbortController();
      const runner = new ScriptedRunner([hang, good()]);
      const p = analyzeStory(SAMPLE_STORY, { runner, ...opts, retryOnTimeout: true, signal: ctrl.signal });
      const timer = setTimeout(() => ctrl.abort(), 105); // after SIGTERM at 100, before SIGKILL at 110
      const result = await settleWithTimers(p, 10);
      clearTimeout(timer);
      expectFailure(result, 'ABORTED');
      expect(runner.startCount).toBe(1);
    });
  });

  describe('input handling', () => {
    it('rejects oversized input without spawning, and accepts exactly the limit', async () => {
      const over = await run('a'.repeat(ANALYSIS_LIMITS.maxSourceChars + 1), [good()]);
      const r = expectFailure(over.result, 'INPUT_TOO_LARGE');
      expect(over.runner.startCount).toBe(0);
      expect(r.error.details).toEqual({ chars: ANALYSIS_LIMITS.maxSourceChars + 1, limit: ANALYSIS_LIMITS.maxSourceChars });
      expect(r.metrics).toMatchObject({ attempts: 0, inputChars: ANALYSIS_LIMITS.maxSourceChars + 1 });

      const edge = await run(' '.repeat(ANALYSIS_LIMITS.maxSourceChars), [good()]);
      expect(edge.result.ok).toBe(true);
    });

    it('returns an empty analysis with one warning for blank input and spawns nothing', async () => {
      const { result, runner } = await run(' \n\t ', [good()]);
      expect(result).toMatchObject({
        ok: true,
        analysis: { sentences: [], entities: [], vocabulary: [], warnings: ['No analyzable story text.'] },
        metrics: { attempts: 0, sentenceCount: 0, inputChars: 4 },
      });
      expect(runner.startCount).toBe(0);
    });
  });
});

describe('assembleAnalysis', () => {
  it('takes text and ranges from the segmenter and the rest from the agent output', () => {
    const segs = [
      { ...makeSentence(0, 'Real one.'), sourceRange: { start: 3, end: 12 } },
      makeSentence(1, 'Real two.'),
    ];
    const output = {
      schemaVersion: 'storybook-analysis.agent.v1' as const,
      sentences: [
        { id: 's1', index: 0, entitySlugs: ['a'], actions: [] },
        { id: 's2', index: 1, entitySlugs: [], actions: [] },
      ],
      entities: [],
      vocabulary: [],
      warnings: ['w'],
    };
    const a = assembleAnalysis(segs, output);
    expect(a.schemaVersion).toBe('storybook-analysis.v1');
    expect(a.sentences[0]).toEqual({ id: 's1', index: 0, entitySlugs: ['a'], actions: [], text: 'Real one.', sourceRange: { start: 3, end: 12 } });
    expect(a.sentences[1]!.text).toBe('Real two.');
    expect(a.warnings).toEqual(['w']);
  });
});
