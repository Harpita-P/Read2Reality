import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { analyzeStory, type AnalyzeResult } from '../src/analysis/service';
import { segmentStory } from '../src/analysis/segmenter';
import { parseStream, extractRunFinished } from '../src/analysis/jsonl';
import { parseFinalText } from '../src/analysis/finalText';
import { validateAgentOutput } from '../src/analysis/validator';
import { SAMPLE_STORY, ScriptedRunner, chunkBytes, settleWithTimers } from './support/serviceHarness';

const dir = resolve(__dirname, 'fixtures/storybook-intelligence');
const load = (name: string): Uint8Array => new Uint8Array(readFileSync(resolve(dir, name)));
const sentences = segmentStory(SAMPLE_STORY);

/** Replays the file bytes through analyzeStory, split at deterministic uneven cut points. */
async function replay(name: string, cuts: number[] = [1, 7, 50, 333, 1200, 5000]): Promise<{ result: AnalyzeResult; runner: ScriptedRunner }> {
  const runner = new ScriptedRunner([{ kind: 'stream', chunks: chunkBytes(load(name), cuts) }]);
  const result = await settleWithTimers(analyzeStory(SAMPLE_STORY, { runner }));
  expect(runner.allCleaned).toBe(true);
  return { result, runner };
}

describe('analyzeStory with fixture streams', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    expect(vi.getTimerCount()).toBe(0);
    vi.useRealTimers();
  });

  it('run-finished-success.jsonl: ok with the segmenter text and stream metrics', async () => {
    const { result } = await replay('run-finished-success.jsonl');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.analysis.sentences.map((s) => s.text)).toEqual(sentences.map((s) => s.text));
    expect(result.metrics).toMatchObject({ attempts: 1, sentenceCount: 3, turnDurationMs: 1234, credits: 0.05 });
  });

  it('run-finished-truncated.jsonl: TEXT_TRUNCATED', async () => {
    const { result } = await replay('run-finished-truncated.jsonl');
    expect(!result.ok && result.error.code).toBe('TEXT_TRUNCATED');
  });

  it('run-finished-failed.jsonl: RUN_NOT_SUCCESSFUL', async () => {
    const { result } = await replay('run-finished-failed.jsonl');
    expect(!result.ok && result.error.code).toBe('RUN_NOT_SUCCESSFUL');
    expect(!result.ok && result.error.details.status).toBe('error');
  });

  it('no-run-finished.jsonl: NO_RUN_FINISHED', async () => {
    const { result } = await replay('no-run-finished.jsonl');
    expect(!result.ok && result.error.code).toBe('NO_RUN_FINISHED');
  });

  it.each([[[]], [[3]], [[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]], [[100000]]])('result does not depend on chunking %j', async (cuts) => {
    const { result } = await replay('run-finished-success.jsonl', cuts);
    expect(result.ok).toBe(true);
  });

  it('captured-real-run.jsonl: end to end through analyzeStory', async () => {
    const { result, runner } = await replay('captured-real-run.jsonl', [1, 99, 4000, 10001, 30000, 70000]);
    expect(runner.startCount).toBe(1);
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(JSON.stringify(result.error));
    expect(result.analysis.sentences).toHaveLength(3);
    expect(result.analysis.sentences.map((s) => s.text)).toEqual(sentences.map((s) => s.text));
    expect(result.metrics.turnDurationMs).toBe(4991);
    expect(result.metrics.credits).toBe(0.1288345918739635);
    expect(result.metrics).toMatchObject({ attempts: 1, sentenceCount: 3, entityCount: 3 });
  });
});

describe('captured real stream (design A2-A4)', () => {
  const parsed = parseStream([load('captured-real-run.jsonl')], 10_000_000);

  it('extracts the runFinished event and the separate metadata event metrics', () => {
    expect(parsed.overflow).toBe(false);
    const info = extractRunFinished(parsed.events);
    expect(info?.status).toBe('success');
    expect(info?.finalTextTruncated).toBe(false);
    expect(info?.turnDurationMs).toBe(4991);
    expect(info?.credits).toBe(0.1288345918739635);
    expect(info?.meteringUsage).toEqual([{ value: 0.1288345918739635, unit: 'credit', unitPlural: 'credits' }]);
  });

  it('final text parses and validates against the segmenter output', () => {
    const text = parseFinalText(parsed.runFinished?.finalText);
    expect(text.ok).toBe(true);
    if (!text.ok) return;
    const v = validateAgentOutput(text.value, sentences);
    expect(v.ok).toBe(true);
  });
});
