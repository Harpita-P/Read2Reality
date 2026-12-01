/* eslint-disable @typescript-eslint/no-explicit-any */
// Property tests for the real analyzeStory, driven end to end through a scripted fake process runner
// that replays JSON Lines streams modelled on the captured envelope. No real process is spawned.
import { afterAll, describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import {
  ANALYSIS_LIMITS,
  type AgentOutput,
  type AnalysisErrorCode,
  type SegmentedSentence,
} from '@wonderpages/shared';
import { analyzeStory, EMPTY_INPUT_WARNING, type AnalyzeOptions, type AnalyzeResult } from '../src/analysis/service';
import { segmentStory } from '../src/analysis/segmenter';
import { buildPrompt } from '../src/analysis/prompt';
import { errnoError } from './support/fakeProcessRunner';
import { FAULT_KINDS, SENTENCE_MUTATIONS, validCaseArb } from './support/agentOutputArbitrary';
import { ScriptedRunner, buildStream, settleWithTimers, streamScript, type Script } from './support/serviceHarness';

const NUM_RUNS = 150;
const runs: Record<string, number> = { P3: 0, P4: 0, P21: 0, P22: 0, P23: 0, P24: 0 };
const coverage: Record<string, Record<string, number>> = { P4: {}, P21: {}, P22: {}, P24: {} };
const note = (prop: string, key: string): void => {
  coverage[prop]![key] = (coverage[prop]![key] ?? 0) + 1;
};

afterAll(() => {
  console.log(`[Service PBT runs] ${JSON.stringify(runs)}`);
  console.log(`[Service PBT scenario coverage] ${JSON.stringify(coverage)}`);
});

const ALL_CODES: readonly AnalysisErrorCode[] = [
  'CLI_NOT_FOUND', 'SPAWN_FAILED', 'TIMEOUT', 'ABORTED', 'NON_ZERO_EXIT', 'OUTPUT_TOO_LARGE',
  'NO_RUN_FINISHED', 'RUN_NOT_SUCCESSFUL', 'TEXT_TRUNCATED', 'MALFORMED_JSON', 'SCHEMA_INVALID',
  'INTEGRITY_VIOLATION', 'SEGMENTATION_MISMATCH', 'INPUT_TOO_LARGE',
];

// --- generators ---------------------------------------------------------------------------------

const sepArb = fc.constantFrom(' ', '  ', '\n', '\r\n', '\t', ' \n ');

/** Source text whose Segmenter output has exactly the generated sentences' text, plus a matching valid output. */
const sourceCaseArb = validCaseArb.chain((c) =>
  fc
    .array(sepArb, { minLength: c.sentences.length + 1, maxLength: c.sentences.length + 1 })
    .map((seps) => {
      const leading = seps[0]!.trim() === '' ? seps[0]! : '';
      const body = c.sentences.map((s, i) => (i === 0 ? s.text : seps[i]! + s.text)).join('');
      const source = leading + body + seps[seps.length - 1]!;
      return { source, sentences: c.sentences, output: c.output };
    }),
);

const pickArb = fc.nat({ max: 1000 });

function checkSegmentation(source: string, sentences: readonly SegmentedSentence[]): void {
  const seg = segmentStory(source);
  if (JSON.stringify(seg.map((s) => [s.id, s.index, s.text])) !== JSON.stringify(sentences.map((s) => [s.id, s.index, s.text]))) {
    throw new Error(`generator produced a source that does not segment as intended: ${JSON.stringify(source)}`);
  }
}

const okScript = (output: unknown, extra: Parameters<typeof buildStream>[0] = {}): Script =>
  streamScript(buildStream({ finalText: JSON.stringify(output), ...extra }));

const TIMERS = { timeoutMs: 5000, killGraceMs: 100 } as const;

/** Runs analyzeStory under fake timers and asserts the cleanup invariants for the outcome. */
async function runService(source: string, scripts: Script[], options: AnalyzeOptions = {}) {
  const runner = new ScriptedRunner(scripts);
  const result = await settleWithTimers(analyzeStory(source, { runner, ...TIMERS, ...options }));
  expect(runner.allCleaned).toBe(true);
  expect(vi.getTimerCount()).toBe(0);
  return { result, runner };
}

function expectWellFormed(result: AnalyzeResult, source: string, runner: ScriptedRunner): void {
  const m = result.metrics;
  expect(m.durationMs).toBeGreaterThanOrEqual(0);
  expect(Number.isFinite(m.durationMs)).toBe(true);
  expect(m.inputChars).toBe(source.length);
  for (const k of ['sentenceCount', 'entityCount', 'vocabularyCount', 'attempts'] as const) {
    expect(Number.isInteger(m[k]) && m[k] >= 0).toBe(true);
  }
  expect(m.attempts).toBe(runner.startCount);
  if (result.ok) {
    expect('error' in result).toBe(false);
    expect(result.analysis.schemaVersion).toBe('storybook-analysis.v1');
  } else {
    expect('analysis' in result).toBe(false);
    expect(ALL_CODES).toContain(result.error.code);
    expect(typeof result.error.message).toBe('string');
    expect(typeof result.error.details).toBe('object');
    expect(result.error.details).not.toBeNull();
  }
}

async function withFakeTimers(fn: () => Promise<void>): Promise<void> {
  vi.useFakeTimers();
  try {
    await fn();
  } finally {
    vi.useRealTimers();
  }
}

describe('analyzeStory properties (end to end through a fake runner)', () => {
  // Feature: storybook-intelligence, Property 3: Oversized input is rejected before any subprocess is spawned
  // **Validates: Requirements 2.12**
  it('Property 3: Oversized input is rejected before any subprocess is spawned', async () => {
    const oversize = fc
      .tuple(
        fc.oneof(
          fc.string({ minLength: 1, maxLength: 40 }),
          fc.fullUnicodeString({ minLength: 1, maxLength: 40 }),
          fc.constantFrom(' ', 'Hi. ', '\u3002', '\ud83d\ude00'),
        ),
        fc.integer({ min: 0, max: 300 }),
      )
      .map(([unit, extra]) => {
        const reps = Math.ceil((ANALYSIS_LIMITS.maxSourceChars + 1) / unit.length) + extra;
        return unit.repeat(reps);
      })
      .filter((s) => s.length > ANALYSIS_LIMITS.maxSourceChars);
    await withFakeTimers(() =>
      fc.assert(
        fc.asyncProperty(oversize, fc.boolean(), async (source, retry) => {
          runs.P3!++;
          const { result, runner } = await runService(source, [okScript({})], { retryOnTimeout: retry });
          expect(result.ok).toBe(false);
          if (result.ok) return;
          expect(result.error.code).toBe('INPUT_TOO_LARGE');
          expect(runner.startCount).toBe(0);
          expect(result.metrics.attempts).toBe(0);
        }),
        { numRuns: 100 },
      ),
    );
  });

  // Feature: storybook-intelligence, Property 4: Display text always comes from the Segmenter, never from the agent
  // **Validates: Requirements 2.13**
  it('Property 4: Display text always comes from the Segmenter, never from the agent', async () => {
    const TEXT_FIELDS = ['text', 'displayText', 'sourceText', 'sentenceText'] as const;
    await withFakeTimers(() =>
      fc.assert(
        fc.asyncProperty(
          sourceCaseArb,
          fc.integer({ min: 0, max: 3 }),
          pickArb,
          fc.constantFrom(...TEXT_FIELDS),
          async ({ source, sentences, output }, mode, pick, field) => {
            runs.P4!++;
            checkSegmentation(source, sentences);
            const seg = segmentStory(source);
            const o: any = structuredClone(output);
            let rejected: 'SCHEMA_INVALID' | 'INTEGRITY_VIOLATION' | undefined;
            if (mode === 0) {
              note('P4', 'valid');
              // A valid output: the agent has no way to carry text, so only the segmenter's text can appear.
            } else if (mode === 1) {
              // "ofthe" corruption: a model-returned text with the words glued together.
              note('P4', 'ofthe-text-field');
              const s = o.sentences[pick % o.sentences.length];
              s.text = seg[s.index]!.text.replace(' ', '').replace(/the/i, 'ofthe');
              rejected = 'SCHEMA_INVALID';
            } else if (mode === 2) {
              note('P4', `extraneous-${field}`);
              const targets = [o, o.sentences[pick % o.sentences.length], o.entities[0], o.vocabulary[0]];
              targets[pick % targets.length][field] = 'Totally different text.';
              rejected = 'SCHEMA_INVALID';
            } else {
              // The corrupted word reaches the vocabulary instead (the other way "ofthe" could enter).
              note('P4', 'ofthe-vocabulary');
              o.vocabulary[1].word = `${o.vocabulary[1].word}ofthe`;
              rejected = 'INTEGRITY_VIOLATION';
            }
            const { result, runner } = await runService(source, [okScript(o)]);
            expectWellFormed(result, source, runner);
            if (rejected) {
              expect(result.ok).toBe(false);
              if (result.ok) return;
              expect(result.error.code).toBe(rejected);
              expect('analysis' in result).toBe(false);
              if (mode !== 3) {
                const issues = result.error.details.issues as Array<{ code: string }>;
                expect(issues.some((i) => i.code === 'UNKNOWN_FIELD')).toBe(true);
              }
              // Issue messages may quote the offending value, but no analysis (and so no sentence text) is returned.
              return;
            }
            expect(result.ok).toBe(true);
            if (!result.ok) return;
            expect(result.analysis.sentences.map((s) => s.text)).toEqual(seg.map((s) => s.text));
            expect(result.analysis.sentences.map((s) => s.sourceRange)).toEqual(seg.map((s) => s.sourceRange));
          },
        ),
        { numRuns: NUM_RUNS },
      ),
    );
  });

  // Feature: storybook-intelligence, Property 21: Metrics are internally consistent on both success and failure
  // **Validates: Requirements 7.8, 7.9**
  it('Property 21: Metrics are internally consistent on both success and failure', async () => {
    const SCENARIOS = [
      'valid', 'schema', 'integrity', 'segmentation', 'truncated', 'notSuccess', 'noRunFinished',
      'malformed', 'nonZero', 'spawnThrow', 'timeout',
    ] as const;
    const schemaFaults = FAULT_KINDS.filter((k) => k.cls === 'schema');
    const integrityFaults = FAULT_KINDS.filter((k) => k.cls === 'integrity');
    await withFakeTimers(() =>
      fc.assert(
        fc.asyncProperty(
          sourceCaseArb,
          fc.constantFrom(...SCENARIOS),
          pickArb,
          pickArb,
          fc.option(fc.integer({ min: 0, max: 600_000 }), { nil: undefined }),
          fc.option(fc.double({ min: 0, max: 50, noNaN: true }), { nil: undefined }),
          async ({ source, sentences, output }, scenario, p1, p2, turn, credits) => {
            runs.P21!++;
            note('P21', scenario);
            checkSegmentation(source, sentences);
            const o: any = structuredClone(output);
            const m = { turnDurationMs: turn, credits };
            let script: Script;
            let reachedRunFinished = true;
            switch (scenario) {
              case 'valid':
                script = okScript(o, m);
                break;
              case 'schema': {
                schemaFaults[p1 % schemaFaults.length]!.apply(o, p2);
                script = okScript(o, m);
                break;
              }
              case 'integrity': {
                integrityFaults[p1 % integrityFaults.length]!.apply(o, p2);
                script = okScript(o, m);
                break;
              }
              case 'segmentation':
                SENTENCE_MUTATIONS[p1 % SENTENCE_MUTATIONS.length]!.apply(o, p1, p2);
                script = okScript(o, m);
                break;
              case 'truncated':
                script = okScript(o, { ...m, truncated: true });
                break;
              case 'notSuccess':
                script = okScript(o, { ...m, status: ['error', 'cancelled', 'Success'][p1 % 3]! });
                break;
              case 'malformed':
                script = streamScript(buildStream({ ...m, finalText: '```json\n' + JSON.stringify(o) + '\n```' }));
                break;
              case 'noRunFinished':
                reachedRunFinished = false;
                script = streamScript(buildStream({ ...m, omitRunFinished: true }));
                break;
              case 'nonZero':
                reachedRunFinished = false;
                script = { kind: 'stream', chunks: [buildStream({ ...m, finalText: JSON.stringify(o) })], code: 1 + (p1 % 200) };
                break;
              case 'spawnThrow':
                reachedRunFinished = false;
                script = { kind: 'throw', error: errnoError(p1 % 2 === 0 ? 'ENOENT' : 'EACCES') };
                break;
              default:
                reachedRunFinished = false;
                script = { kind: 'hang' };
            }
            const { result, runner } = await runService(source, [script]);
            expectWellFormed(result, source, runner);
            const mt = result.metrics;
            if (scenario === 'valid') {
              expect(result.ok).toBe(true);
              if (!result.ok) return;
              expect(mt.sentenceCount).toBe(result.analysis.sentences.length);
              expect(mt.entityCount).toBe(result.analysis.entities.length);
              expect(mt.vocabularyCount).toBe(result.analysis.vocabulary.length);
              expect(mt.attempts).toBe(1);
            } else {
              expect(result.ok).toBe(false);
              // Failure metrics carry what was known: the segmented count, and no analysis counts.
              expect(mt.sentenceCount).toBe(sentences.length);
              expect(mt.entityCount).toBe(0);
              expect(mt.vocabularyCount).toBe(0);
              expect(mt.attempts).toBe(1);
            }
            const streamKnown = reachedRunFinished;
            expect(mt.turnDurationMs).toBe(streamKnown ? turn : undefined);
            expect(mt.credits).toBe(streamKnown ? credits : undefined);
            expect(mt.meteringUsage !== undefined).toBe(streamKnown && credits !== undefined);
          },
        ),
        { numRuns: NUM_RUNS },
      ),
    );
  });

  // Feature: storybook-intelligence, Property 22: Attempt count matches the retry policy exactly
  // **Validates: Requirements 7.10, 7.11**
  it('Property 22: Attempt count matches the retry policy exactly', async () => {
    const OUTCOMES = ['timeout', 'success', 'nonZero', 'spawnThrow', 'invalid'] as const;
    type Outcome = (typeof OUTCOMES)[number];
    const expectedCode: Record<Outcome, string | 'ok'> = {
      timeout: 'TIMEOUT',
      success: 'ok',
      nonZero: 'NON_ZERO_EXIT',
      spawnThrow: 'CLI_NOT_FOUND',
      invalid: 'SCHEMA_INVALID',
    };
    await withFakeTimers(() =>
      fc.assert(
        fc.asyncProperty(
          sourceCaseArb,
          fc.boolean(),
          fc.constantFrom(...OUTCOMES),
          fc.constantFrom(...OUTCOMES),
          async ({ source, sentences, output }, retry, first, second) => {
            runs.P22!++;
            note('P22', `${retry ? 'retry' : 'noretry'}:${first}->${second}`);
            checkSegmentation(source, sentences);
            const script = (kind: Outcome): Script => {
              switch (kind) {
                case 'timeout':
                  return { kind: 'hang' };
                case 'success':
                  return okScript(output);
                case 'nonZero':
                  return { kind: 'stream', chunks: [], code: 3 };
                case 'spawnThrow':
                  return { kind: 'throw', error: errnoError('ENOENT') };
                default:
                  return okScript({ ...output, extra: true });
              }
            };
            const { result, runner } = await runService(source, [script(first), script(second)], {
              retryOnTimeout: retry,
              timeoutMs: 100,
              killGraceMs: 10,
            });
            const retried = retry && first === 'timeout';
            expect(runner.startCount).toBe(retried ? 2 : 1);
            expect(result.metrics.attempts).toBe(retried ? 2 : 1);
            const decisive = expectedCode[retried ? second : first];
            if (decisive === 'ok') expect(result.ok).toBe(true);
            else expect(!result.ok && result.error.code).toBe(decisive);
          },
        ),
        { numRuns: NUM_RUNS },
      ),
    );
  });

  // Feature: storybook-intelligence, Property 23: No subprocess is spawned for empty or whitespace-only input
  // **Validates: Requirements 8.2**
  it('Property 23: No subprocess is spawned for empty or whitespace-only input', async () => {
    const WS = [' ', '\t', '\n', '\r', '\v', '\f', '\u00a0', '\u1680', '\u2000', '\u200a', '\u2028', '\u2029', '\u202f', '\u205f', '\u3000', '\ufeff'];
    await withFakeTimers(() =>
      fc.assert(
        fc.asyncProperty(fc.stringOf(fc.constantFrom(...WS), { maxLength: 200 }), fc.boolean(), async (source, retry) => {
          runs.P23!++;
          const { result, runner } = await runService(source, [okScript({})], { retryOnTimeout: retry });
          expect(runner.startCount).toBe(0);
          expect(result.ok).toBe(true);
          if (!result.ok) return;
          expect(result.analysis).toEqual({
            schemaVersion: 'storybook-analysis.v1',
            sentences: [],
            entities: [],
            vocabulary: [],
            warnings: [EMPTY_INPUT_WARNING],
          });
          expect(result.metrics).toMatchObject({ attempts: 0, sentenceCount: 0, entityCount: 0, vocabularyCount: 0, inputChars: source.length });
        }),
        { numRuns: NUM_RUNS },
      ),
    );
  });

  // Feature: storybook-intelligence, Property 24: analyzeStory never throws for any specified failure
  // **Validates: Requirements 8.3**
  it('Property 24: analyzeStory never throws for any specified failure', async () => {
    type Injection =
      | { k: 'spawnThrow'; errno: string | undefined }
      | { k: 'emitError'; errno: string | undefined }
      | { k: 'broken' }
      | { k: 'garbageBytes'; chunks: Uint8Array[]; code: number | null }
      | { k: 'garbageLines'; lines: string[]; code: number | null }
      | { k: 'timeout' }
      | { k: 'abortRunning'; ms: number }
      | { k: 'preAborted' }
      | { k: 'overflow'; cap: number }
      | { k: 'badFinalText'; text: string }
      | { k: 'badStatus'; status: string | null }
      | { k: 'truncated' }
      | { k: 'noRunFinished' }
      | { k: 'invalidOutput'; cls: 'schema' | 'integrity' | 'segmentation'; p1: number; p2: number }
      | { k: 'nonZeroLeak'; code: number }
      | { k: 'success' };
    const errnoArb = fc.constantFrom<string | undefined>('ENOENT', 'EACCES', 'EPERM', 'E2BIG', undefined);
    const injectionArb: fc.Arbitrary<Injection> = fc.oneof(
      errnoArb.map((errno) => ({ k: 'spawnThrow' as const, errno })),
      errnoArb.map((errno) => ({ k: 'emitError' as const, errno })),
      fc.constant({ k: 'broken' as const }),
      fc.record({
        k: fc.constant('garbageBytes' as const),
        chunks: fc.array(fc.uint8Array({ maxLength: 60 }), { maxLength: 6 }),
        code: fc.constantFrom<number | null>(0, 1, 137, null),
      }),
      fc.record({
        k: fc.constant('garbageLines' as const),
        lines: fc.array(fc.oneof(fc.string({ maxLength: 40 }), fc.constantFrom('{"type":"runFinished"', '{"type":"runFinished","data":', 'null', '[]', '{"type":"runFinished","data":{"status":"success"}}')), { maxLength: 8 }),
        code: fc.constantFrom<number | null>(0, 2),
      }),
      fc.constant({ k: 'timeout' as const }),
      fc.integer({ min: 0, max: 4000 }).map((ms) => ({ k: 'abortRunning' as const, ms })),
      fc.constant({ k: 'preAborted' as const }),
      fc.integer({ min: 1, max: 300 }).map((cap) => ({ k: 'overflow' as const, cap })),
      fc.oneof(fc.string({ maxLength: 60 }), fc.json(), fc.constantFrom('', '{', '[1]', 'null', '"x"', '```json\n{}\n```')).map((text) => ({ k: 'badFinalText' as const, text })),
      fc.constantFrom<string | null>(null, '', 'failed', 'error', 'SUCCESS', 'success ', 'cancelled').map((status) => ({ k: 'badStatus' as const, status })),
      fc.constant({ k: 'truncated' as const }),
      fc.constant({ k: 'noRunFinished' as const }),
      fc.record({
        k: fc.constant('invalidOutput' as const),
        cls: fc.constantFrom('schema' as const, 'integrity' as const, 'segmentation' as const),
        p1: pickArb,
        p2: pickArb,
      }),
      fc.integer({ min: 1, max: 255 }).map((code) => ({ k: 'nonZeroLeak' as const, code })),
      fc.constant({ k: 'success' as const }),
    );

    await withFakeTimers(() =>
      fc.assert(
        fc.asyncProperty(sourceCaseArb, injectionArb, fc.boolean(), async ({ source, sentences, output }, inj, retry) => {
          runs.P24!++;
          note('P24', inj.k);
          checkSegmentation(source, sentences);
          const prompt = buildPrompt(segmentStory(source));
          const o: any = structuredClone(output);
          const ctrl = new AbortController();
          const options: AnalyzeOptions = { retryOnTimeout: retry, signal: ctrl.signal };
          let abortTimer: ReturnType<typeof setTimeout> | undefined;
          let script: Script;
          switch (inj.k) {
            case 'spawnThrow':
              script = { kind: 'throw', error: errnoError(inj.errno ?? 'EOTHER') };
              if (inj.errno === undefined) script = { kind: 'throw', error: new Error('plain failure') };
              break;
            case 'emitError':
              script = { kind: 'emitError', error: inj.errno ? errnoError(inj.errno) : (new Error('boom') as NodeJS.ErrnoException) };
              break;
            case 'broken':
              script = { kind: 'broken' };
              break;
            case 'garbageBytes':
              script = { kind: 'stream', chunks: inj.chunks, code: inj.code };
              break;
            case 'garbageLines':
              script = { kind: 'stream', chunks: [inj.lines.join('\n')], code: inj.code };
              break;
            case 'timeout':
              script = { kind: 'hang' };
              break;
            case 'abortRunning':
              script = { kind: 'hang' };
              abortTimer = setTimeout(() => ctrl.abort(), inj.ms);
              break;
            case 'preAborted':
              ctrl.abort();
              script = okScript(o);
              break;
            case 'overflow':
              options.maxStdoutBytes = inj.cap;
              script = okScript(o);
              break;
            case 'badFinalText':
              script = streamScript(buildStream({ finalText: inj.text }));
              break;
            case 'badStatus':
              script = okScript(o, { status: inj.status });
              break;
            case 'truncated':
              script = okScript(o, { truncated: true });
              break;
            case 'noRunFinished':
              script = streamScript(buildStream({ omitRunFinished: true }));
              break;
            case 'invalidOutput': {
              if (inj.cls === 'schema') FAULT_KINDS.filter((k) => k.cls === 'schema')[inj.p1 % 11]!.apply(o, inj.p2);
              else if (inj.cls === 'integrity') FAULT_KINDS.filter((k) => k.cls === 'integrity')[inj.p1 % 6]!.apply(o, inj.p2);
              else SENTENCE_MUTATIONS[inj.p1 % SENTENCE_MUTATIONS.length]!.apply(o, inj.p1, inj.p2);
              script = okScript(o);
              break;
            }
            case 'nonZeroLeak':
              script = { kind: 'stream', chunks: [], code: inj.code, stderr: `failed on ${prompt} with API_KEY=secret-value-123` };
              break;
            default:
              script = okScript(output);
          }

          let result: AnalyzeResult;
          let runner: ScriptedRunner;
          try {
            ({ result, runner } = await runService(source, [script], { ...options, timeoutMs: 5000, killGraceMs: 100 }));
          } finally {
            if (abortTimer !== undefined) clearTimeout(abortTimer);
          }
          expectWellFormed(result, source, runner);
          expect(JSON.stringify(result)).not.toContain(prompt);
          expect(JSON.stringify(result)).not.toContain('secret-value-123');
          if (inj.k === 'success') expect(result.ok).toBe(true);
          if (inj.k === 'preAborted') {
            expect(!result.ok && result.error.code).toBe('ABORTED');
            expect(runner.startCount).toBe(0);
          }
          if (inj.k === 'broken') expect(!result.ok && result.error.code).toBe('SPAWN_FAILED');
          if (inj.k === 'timeout') expect(!result.ok && result.error.code).toBe('TIMEOUT');
          if (inj.k === 'abortRunning') expect(!result.ok && result.error.code).toBe('ABORTED');
        }),
        { numRuns: 200 },
      ),
    );
  });
});

export type { AgentOutput };
