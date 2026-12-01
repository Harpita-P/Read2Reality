# Implementation Plan: storybook-intelligence

## Overview

Build the deterministic, credit-free half of the storybook analysis pipeline: shared contracts, a pure sentence Segmenter, a revised agent prompt/schema that takes pre-segmented sentences and returns analysis keyed by sentence ID, a shell-free CLI invoker with timeout/cleanup, a tolerant JSON Lines stream parser, a hand-written schema/integrity validator, and an orchestrating `analyzeStory` service. All automated tests use a fake process runner and recorded fixtures; the real `kiro-cli` is invoked at most once, manually, during the fixture-capture spike, and never by the default test suite. OCR, Meshy, Crew, speech, the companion UI, XR scene generation, Supabase, the backend HTTP API, and analysis caching are out of scope.

## Tasks

- [x] 1. Create shared analysis contracts
  - Create `packages/generation-engine/src/analysis/` directory (if absent) and confirm `packages/shared` and `packages/generation-engine` package scaffolding from `xr-runtime-foundation` is in place
  - In `packages/shared/src/storybook-analysis.ts` define `SourceRange`, `SegmentedSentence`, `EntityKind`, `DescriptionSource`, `AnalysisAction`, `AnalysisEntity`, `AnalysisVocabularyEntry`, `AgentSentenceAnalysis`, `AgentOutput`, `AnalyzedSentence`, `StorybookAnalysis`, `ValidationIssueCode`, `ValidationIssue`, `AnalysisErrorCode`, `AnalysisError`, and `AnalysisMetrics` exactly as specified in the design's Components and Interfaces section
  - Export the constants `STORYBOOK_ANALYSIS_SCHEMA_VERSION`, `AGENT_OUTPUT_SCHEMA_VERSION`, and `ANALYSIS_LIMITS`
  - Re-export everything from `packages/shared/src/index.ts`
  - Confirm `packages/shared/package.json` declares no new runtime dependency
  - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 1.6_

- [x] 2. Implement the Segmenter
  - [x] 2.1 Implement `segmentStory` and `normalizeWhitespace` in `packages/generation-engine/src/analysis/segmenter.ts`
    - Implement the single left-to-right scan algorithm from the design: hard boundary on blank lines, terminal-run + closer consumption, abbreviation/initial exception, ellipsis/`!`/`?` lowercase-continuation exception, CJK terminal handling, end-of-input flush
    - Implement `normalizeWhitespace` collapsing any whitespace run to one U+0020 character
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 2.7, 2.8, 2.9, 2.10, 2.11_

  - [x] 2.2 Write unit tests for Segmenter fixed-rule behaviors
    - Abbreviations (`Mr.`, `Dr.`, `St.`, single-letter initials) do not end a sentence; an ordinary period does
    - Ellipsis followed by a lowercase word stays in the sentence; followed by an uppercase word or end of input, it ends the sentence
    - Closing quotes/brackets after terminal punctuation stay in the same sentence
    - `"Stop!" said Tom.` segments as one sentence; a blank line between two lines ends a sentence; a single line break does not
    - Empty string and whitespace-only string return `[]`
    - _Requirements: 2.5, 2.6, 2.7, 2.8, 2.9, 2.10_

  - [x]* 2.3 Write property test for Property 1 — Segmentation covers the source exactly once with sequential identity
    - **Property 1: Segmentation covers the source exactly once with sequential identity**
    - Generate arbitrary strings (including empty, whitespace-only, CJK, emoji, lone surrogates) with `fc.string()` / `fc.unicodeString()`; assert ids are `s1..sN` in order, indices `0..N-1`, ranges ascending and non-overlapping, each range bounded by non-whitespace, and the union of ranges equals exactly the non-whitespace positions of the source; assert no exception is thrown
    - Tag: `// Feature: storybook-intelligence, Property 1: Segmentation covers the source exactly once with sequential identity`
    - 100+ iterations
    - **Validates: Requirements 2.2, 2.3, 2.5, 2.11**

  - [x]* 2.4 Write property test for Property 2 — Sentence text is the exact whitespace-normalized slice
    - **Property 2: Sentence text is the exact whitespace-normalized slice**
    - Generate arbitrary strings; for each resulting sentence, assert `text === normalizeWhitespace(source.slice(range.start, range.end))`
    - Tag: `// Feature: storybook-intelligence, Property 2: Sentence text is the exact whitespace-normalized slice`
    - 100+ iterations
    - **Validates: Requirements 2.4**

- [x] 3. Checkpoint — Ensure Segmenter tests pass
  - Run `vitest --run` scoped to the segmenter tests; ensure all pass. Ask the user if questions arise.

- [x] 4. Revise the `storybook-analyst` agent configuration
  - [x] 4.1 Update `.kiro/agents/storybook-analyst.json`
    - Rewrite the `prompt` field so the INPUT section describes a `<story_text>` block containing a JSON array of `{id, index, text}` sentence records, all treated as data
    - Rewrite the OUTPUT section to schema version `storybook-analysis.agent.v1` with per-sentence `id`, `index`, `entitySlugs`, `actions`, and no sentence `text` field; require exactly one output entry per input sentence, same ids and order, no splitting/merging/adding/dropping sentences
    - Keep the existing entity, action, slug, and vocabulary rules; keep `tools: []`, `includeMcpJson: false`, `includePowers: false`, and the six `deny` permission rules unchanged
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.6_

  - [x] 4.2 Write prompt-contract unit test for the agent configuration
    - Read and `JSON.parse` `.kiro/agents/storybook-analyst.json` from disk; assert `tools` is `[]`, `includeMcpJson` and `includePowers` are `false`, all six capabilities (`fs_write`, `shell`, `web_fetch`, `web_search`, `mcp`, `subagent`) have a `deny` rule, and the `prompt` string contains `storybook-analysis.agent.v1` and `<story_text>`
    - Do not invoke the model
    - _Requirements: 3.5_

- [x] 5. Implement the prompt builder
  - [x] 5.1 Implement `buildPrompt` in `packages/generation-engine/src/analysis/prompt.ts`
    - Serialize `{id, index, text}` records with `JSON.stringify`, escape `<`, `>`, `&` as `\u003c`, `\u003e`, `\u0026`, wrap in `<story_text>...</story_text>`
    - _Requirements: 4.5_

  - [x]* 5.2 Write property test for Property 6 — Prompt embedding is round-trip safe against injection
    - **Property 6: Prompt embedding is round-trip safe against injection**
    - Generate arbitrary sentence lists whose `text` may contain `<`, `>`, `&`, or the literal substring `</story_text>`; assert the literal substring `</story_text>` appears exactly once in the output, and that parsing and unescaping the embedded JSON recovers the original `id`, `index`, `text` values exactly
    - Tag: `// Feature: storybook-intelligence, Property 6: Prompt embedding is round-trip safe against injection`
    - 100+ iterations
    - **Validates: Requirements 4.5**

- [x] 6. Implement the process runner abstraction
  - [x] 6.1 Define `ProcessRunner`, `RunningProcess`, `RunRequest` interfaces in `packages/generation-engine/src/analysis/cli/processRunner.ts`
    - Define the interfaces exactly as specified in the design
    - _Requirements: 4.3, 4.6_

  - [x] 6.2 Implement `NodeProcessRunner`
    - Use `child_process.spawn(executable, args, { shell: false, cwd, env, detached: process.platform !== 'win32' })`
    - Implement `kill`: on POSIX call `process.kill(-pid, signal)`; on Windows call `child.kill(signal)`
    - Implement `onStdout`/`onStderr`/`onExit`/`onError` by wrapping the child process's events; implement `removeAllListeners` to detach all registered listeners from the child process and its streams
    - _Requirements: 4.3, 7.3_

  - [x] 6.3 Implement `FakeProcessRunner` test double in `packages/generation-engine/test/support/fakeProcessRunner.ts`
    - Record every `start` call's `RunRequest`; expose test-controlled methods to emit stdout/stderr chunks, fire `exit`, fire `error`, and record every `kill` call and every listener registration/removal
    - _Requirements: (test infrastructure only, no direct requirement)_

  - [x] 6.4 Write unit tests for `NodeProcessRunner` spawn configuration
    - Assert `spawn` is called with `shell: false` and the exact executable/args/cwd/env passed through, using a mocked `child_process.spawn`
    - Assert `kill('SIGTERM')` on POSIX calls `process.kill` with a negative pid (process-group signal)
    - _Requirements: 4.3, 7.3_

- [x] 7. Implement the CLI invoker
  - [x] 7.1 Implement `invokeAgent` and `AGENT_ARGS` in `packages/generation-engine/src/analysis/cli/invoker.ts`
    - Build args as `[...AGENT_ARGS, prompt]`; call `runner.start`; implement the `running → terminating(reason) → settled` state machine for timeout (SIGTERM then SIGKILL after `killGraceMs`), `AbortSignal` abort (same kill sequence), stdout-byte-cap overflow (same kill sequence), spawn `error` (`ENOENT` → `CLI_NOT_FOUND`, else `SPAWN_FAILED`), and non-zero exit/unexpected signal (`NON_ZERO_EXIT` with bounded stderr excerpt)
    - On settle, always clear the timeout timer and grace timer, remove the abort listener, and call `runner.removeAllListeners()`
    - Cap stdout at `maxStdoutBytes` (default 2 MiB) and stderr at `maxStderrBytes` (default 64 KiB); redact `KEY=value`-shaped and bearer-token-shaped substrings from the stderr excerpt
    - Default `executable: 'kiro-cli'`, `timeoutMs: 60000`, `killGraceMs: 2000`
    - _Requirements: 4.1, 4.2, 4.4, 4.6, 4.7, 4.8, 4.9, 7.1, 7.2, 7.4, 7.5, 7.6, 7.7_

  - [x] 7.2 Write unit tests for CLI invocation and error mapping
    - Default executable is `kiro-cli`; a configured executable and `cwd` are passed to `runner.start`
    - A fake `error` event with code `ENOENT` yields `CLI_NOT_FOUND`; any other error code yields `SPAWN_FAILED`
    - A fake exit with a non-zero code yields `NON_ZERO_EXIT` with that exact code and a bounded stderr excerpt in `details`
    - A pre-aborted `AbortSignal` resolves `ABORTED` without calling `runner.start`
    - _Requirements: 4.2, 4.7, 4.8, 4.9, 7.4_

  - [x]* 7.3 Write property test for Property 5 — Subprocess arguments are never shell-interpreted or concatenated
    - **Property 5: Subprocess arguments are never shell-interpreted or concatenated**
    - Generate arbitrary prompt strings, including ones containing shell metacharacters and `</story_text>`; assert `runner.start` is called with `args` equal to `[...AGENT_ARGS, prompt]`, the prompt occupying exactly one array element
    - Tag: `// Feature: storybook-intelligence, Property 5: Subprocess arguments are never shell-interpreted or concatenated`
    - 100+ iterations
    - **Validates: Requirements 4.1, 4.4**

  - [x]* 7.4 Write property test for Property 7 — Non-zero exit and signal are faithfully reported
    - **Property 7: Non-zero exit and signal are faithfully reported**
    - Generate arbitrary non-zero exit codes, optional signals, and stderr content; assert `NON_ZERO_EXIT` with matching `details.exitCode`, `details.signal`, and a correctly bounded `details.stderrExcerpt`
    - Tag: `// Feature: storybook-intelligence, Property 7: Non-zero exit and signal are faithfully reported`
    - 100+ iterations
    - **Validates: Requirements 4.8**

  - [x]* 7.5 Write property test for Property 16 — Timeout always escalates from SIGTERM to SIGKILL and settles once
    - **Property 16: Timeout always escalates from SIGTERM to SIGKILL and settles once**
    - Using fake timers, generate arbitrary `timeoutMs`/`killGraceMs` pairs where the fake process never exits; assert `kill('SIGTERM')` then `kill('SIGKILL')` fire at the expected simulated times and the call resolves exactly once with `TIMEOUT`
    - Tag: `// Feature: storybook-intelligence, Property 16: Timeout always escalates from SIGTERM to SIGKILL and settles once`
    - 100+ iterations
    - **Validates: Requirements 7.1, 7.2**

  - [x]* 7.6 Write property test for Property 17 — Abort at any point terminates the process and resolves ABORTED
    - **Property 17: Abort at any point terminates the process and resolves ABORTED**
    - Generate an arbitrary abort timing (before start, or after a random delay while running); assert the correct kill sequence or absence of `start`, and exactly one resolution with `ABORTED`
    - Tag: `// Feature: storybook-intelligence, Property 17: Abort at any point terminates the process and resolves ABORTED`
    - 100+ iterations
    - **Validates: Requirements 7.4**

  - [x]* 7.7 Write property test for Property 18 — Every run settles with full listener and timer cleanup
    - **Property 18: Every run settles with full listener and timer cleanup**
    - Generate an arbitrary terminal outcome (success, timeout, abort, non-zero exit, spawn error, output-too-large); assert all timers are cleared, `removeAllListeners` was called, and no further `kill` call occurs after settlement
    - Tag: `// Feature: storybook-intelligence, Property 18: Every run settles with full listener and timer cleanup`
    - 100+ iterations
    - **Validates: Requirements 7.5**

  - [x]* 7.8 Write property test for Property 19 — Output byte caps are enforced at the configured boundary
    - **Property 19: Output byte caps are enforced at the configured boundary**
    - Generate arbitrary `maxStdoutBytes` and arbitrary total delivered byte counts; assert `OUTPUT_TOO_LARGE` and termination occur if and only if delivered bytes exceed the cap
    - Tag: `// Feature: storybook-intelligence, Property 19: Output byte caps are enforced at the configured boundary`
    - 100+ iterations
    - **Validates: Requirements 7.6**

  - [x]* 7.9 Write property test for Property 20 — Error details never leak secrets or the full prompt
    - **Property 20: Error details never leak secrets or the full prompt**
    - Generate an arbitrary prompt string and arbitrary secret-shaped environment variable values; for every produced `AnalysisError`, assert the serialized `details` contains neither the full prompt string nor any of the environment variable values
    - Tag: `// Feature: storybook-intelligence, Property 20: Error details never leak secrets or the full prompt`
    - 100+ iterations
    - **Validates: Requirements 7.7**

- [x] 8. Checkpoint — Ensure invoker tests pass
  - Run `vitest --run` scoped to the invoker and process-runner tests; ensure all pass, including fake-timer-based property tests. Ask the user if questions arise.

- [x] 9. Implement the JSON Lines stream parser
  - [x] 9.1 Implement `JsonlStreamParser`, `extractRunFinished`, and `parseStream` in `packages/generation-engine/src/analysis/jsonl.ts`
    - Buffer bytes until `\n`, strip a trailing `\r`, decode complete lines as UTF-8, ignore blank/invalid-JSON/non-object lines, flush an unterminated final line on `end()`
    - `extractRunFinished` selects the last event where `type`/`event`/`kind` equals `runFinished` and reads `status`, `finalText`, `finalTextTruncated`, `meteringUsage`, `turnDurationMs` from both top-level and nested `data`/`metadata` locations
    - Track `overflow` when any line exceeds `maxLineBytes`
    - _Requirements: 5.1, 5.2, 5.3, 5.4, 5.9_

  - [x] 9.2 Write unit tests for Stream_Parser edge cases
    - A stream with zero `runFinished` events yields `extractRunFinished` returning `undefined`
    - A stream where `status` is `failed`, `cancelled`, or `error` is correctly read back by `extractRunFinished`
    - `finalTextTruncated: true` is correctly read back
    - _Requirements: 5.5, 5.6, 5.7_

  - [x]* 9.3 Write property test for Property 8 — Stream parsing is invariant to chunk boundaries
    - **Property 8: Stream parsing is invariant to chunk boundaries**
    - Generate arbitrary valid JSONL byte sequences (including multi-byte UTF-8 and CRLF) and arbitrary split points; assert events from one `push` of the whole buffer equal events from feeding the arbitrarily-split chunks sequentially
    - Tag: `// Feature: storybook-intelligence, Property 8: Stream parsing is invariant to chunk boundaries`
    - 100+ iterations
    - **Validates: Requirements 5.1, 5.3**

  - [x]* 9.4 Write property test for Property 9 — Non-runFinished noise never changes extraction
    - **Property 9: Non-runFinished noise never changes extraction**
    - Generate arbitrary noise lines (blank, invalid JSON, non-`runFinished` JSON objects/arrays/scalars) interleaved in arbitrary order with zero or one `runFinished` line; assert the extraction result is identical to extracting from the `runFinished` line alone (or `undefined`)
    - Tag: `// Feature: storybook-intelligence, Property 9: Non-runFinished noise never changes extraction`
    - 100+ iterations
    - **Validates: Requirements 5.2**

  - [x]* 9.5 Write property test for Property 10 — The last runFinished event wins
    - **Property 10: The last runFinished event wins**
    - Generate arbitrary sequences of one or more `runFinished`-shaped lines with distinct marker values; assert `extractRunFinished` returns the last one
    - Tag: `// Feature: storybook-intelligence, Property 10: The last runFinished event wins`
    - 100+ iterations
    - **Validates: Requirements 5.4**

  - [x]* 9.6 Write property test for Property 11 — Line-size overflow is detected exactly at the configured limit
    - **Property 11: Line-size overflow is detected exactly at the configured limit**
    - Generate arbitrary `maxLineBytes` and arbitrary line byte lengths; assert `overflow` is set if and only if some line exceeds `maxLineBytes`
    - Tag: `// Feature: storybook-intelligence, Property 11: Line-size overflow is detected exactly at the configured limit`
    - 100+ iterations
    - **Validates: Requirements 5.9**

- [x] 10. Implement final-text parsing
  - [x] 10.1 Implement `parseFinalText` in `packages/generation-engine/src/analysis/finalText.ts`
    - Strict `JSON.parse`, require a non-array object result, no fence-stripping or repair
    - _Requirements: 5.8_

  - [x] 10.2 Write unit tests for `parseFinalText` malformed-input handling
    - `undefined`, a non-string value, a non-JSON string, a Markdown-fenced string, and conversational text around JSON each yield `MALFORMED_JSON` with a bounded `details.excerpt`
    - A valid JSON object string parses successfully
    - _Requirements: 5.8_

- [ ] 11. Fixture-capture spike (minimal credit, user-approved)
  - Confirm with the user before running; this task invokes the real `kiro-cli` once
  - Run `kiro-cli --v3 --agent storybook-analyst --no-interactive --trust-workspace --trust-tools= --output-format stream-json` with a tiny sample story as the final positional argument (or via stdin if the positional form fails) and capture raw stdout
  - Record the exact argument/stdin delivery that worked, the event envelope field paths observed (confirming or revising assumptions A1–A6 in the design), and the exit code
  - Redact any filesystem paths or tokens and save the captured stream as `packages/generation-engine/test/fixtures/storybook-intelligence/captured-real-run.jsonl`
  - Update the design document's Assumptions table with the confirmed findings
  - _Requirements: 8.5_

- [x] 12. Implement the validator
  - [x] 12.1 Implement `validateAgentOutput` in `packages/generation-engine/src/analysis/validator.ts`
    - Implement structural checks (exact field sets, types, enums), slug/action-id pattern checks, uniqueness checks, the `ANALYSIS_LIMITS` bound checks, sentence-identity comparison against the Segmenter output, dangling-reference checks, `firstSentenceId`/`sentenceIds` consistency checks, and the case-insensitive whole-word vocabulary grounding check against the Segmenter's authoritative sentence text
    - Collect and return every issue rather than stopping at the first
    - _Requirements: 6.1, 6.2, 6.3, 6.4, 6.5, 6.6, 6.7, 6.8, 6.9, 6.10_

  - [x] 12.2 Implement error-class mapping and precedence in `packages/generation-engine/src/analysis/errors.ts`
    - Map validator issues to `SEGMENTATION_MISMATCH`, `SCHEMA_INVALID`, or `INTEGRITY_VIOLATION` using the precedence order from the design, capping `details.issues` at 100 with `details.issueCount` holding the total
    - _Requirements: 6.11_

  - [x] 12.3 Implement a valid-`AgentOutput` generator for property tests in `packages/generation-engine/test/support/agentOutputArbitrary.ts`
    - Build a fast-check arbitrary that, given a list of Segmenter sentences, produces a structurally valid, internally consistent `AgentOutput` (consistent slugs, action ids, sentence references, vocabulary grounded in the sentence text)
    - _Requirements: (test infrastructure only, no direct requirement)_

  - [x]* 12.4 Write property test for Property 12 — Validator rejects each single injected fault with its specific issue code
    - **Property 12: Validator rejects each single injected fault with its specific issue code**
    - Using the valid-output generator, apply exactly one randomly chosen fault kind from the design's fault-kind list; assert `validateAgentOutput` reports the corresponding issue code and the unmutated object reports none
    - Tag: `// Feature: storybook-intelligence, Property 12: Validator rejects each single injected fault with its specific issue code`
    - 100+ iterations
    - **Validates: Requirements 6.1, 6.2, 6.3, 6.4, 6.6, 6.7, 6.8, 6.9**

  - [x]* 12.5 Write property test for Property 13 — Sentence-identity mismatches are always detected
    - **Property 13: Sentence-identity mismatches are always detected**
    - Using the valid-output generator, apply a random reorder/renumber/add/remove mutation to the sentence id list; assert `SENTENCE_MISMATCH` from the validator and `SEGMENTATION_MISMATCH` from a wrapping call that mimics the service's error mapping
    - Tag: `// Feature: storybook-intelligence, Property 13: Sentence-identity mismatches are always detected`
    - 100+ iterations
    - **Validates: Requirements 6.5**

  - [x]* 12.6 Write property test for Property 14 — Multiple simultaneous faults are all reported
    - **Property 14: Multiple simultaneous faults are all reported**
    - Using the valid-output generator, apply two or more independently chosen fault kinds at once; assert the returned issues include the specific code for every injected fault
    - Tag: `// Feature: storybook-intelligence, Property 14: Multiple simultaneous faults are all reported`
    - 100+ iterations
    - **Validates: Requirements 6.10**

  - [x]* 12.7 Write property test for Property 15 — Error class precedence is deterministic and failures carry no partial analysis
    - **Property 15: Error class precedence is deterministic and failures carry no partial analysis**
    - Using the valid-output generator, apply faults from exactly one class at a time; assert the resulting error code matches the stated precedence and that every failure result has no `analysis` field
    - Tag: `// Feature: storybook-intelligence, Property 15: Error class precedence is deterministic and failures carry no partial analysis`
    - 100+ iterations
    - **Validates: Requirements 6.11**

- [x] 13. Checkpoint — Ensure validator tests pass
  - Run `vitest --run` scoped to the validator tests; ensure all pass. Ask the user if questions arise.

- [ ] 14. Implement the result assembler and analysis service
  - [ ] 14.1 Implement `assembleAnalysis` in `packages/generation-engine/src/analysis/assemble.ts`
    - Merge each Segmenter sentence's `text`/`sourceRange` with the corresponding `AgentOutput` sentence's `entitySlugs`/`actions`; copy `entities`, `vocabulary`, `warnings` through unchanged
    - _Requirements: 2.13_

  - [ ] 14.2 Implement `analyzeStory` in `packages/generation-engine/src/analysis/service.ts`
    - Wire the input-length guard, `segmentStory`, the empty-input short-circuit, `buildPrompt`, `invokeAgent`, `parseStream`/`extractRunFinished`, the run-finished status/truncation checks, `parseFinalText`, `validateAgentOutput`, and `assembleAnalysis` in the order specified in the design
    - Implement the single opt-in retry: at most one additional `invokeAgent` attempt, only when `retryOnTimeout` is true and the first attempt's error code is `TIMEOUT`
    - Compute and return `AnalysisMetrics` (duration, input chars, sentence/entity/vocabulary counts, attempts, and pass-through `turnDurationMs`/`meteringUsage` when present) on both success and failure
    - _Requirements: 7.8, 7.9, 7.10, 7.11, 8.1, 8.2, 8.3_

  - [ ] 14.3 Export the public API from `packages/generation-engine/src/analysis/index.ts` and `packages/generation-engine/src/index.ts`
    - Export `analyzeStory`, `segmentStory`, `buildPrompt`, `NodeProcessRunner`, and all types re-exported from `packages/shared`
    - _Requirements: (wiring only, no direct requirement)_

  - [ ]* 14.4 Write property test for Property 3 — Oversized input is rejected before any subprocess is spawned
    - **Property 3: Oversized input is rejected before any subprocess is spawned**
    - Generate arbitrary strings longer than `ANALYSIS_LIMITS.maxSourceChars`; assert `INPUT_TOO_LARGE` and that the fake runner's `start` was never called
    - Tag: `// Feature: storybook-intelligence, Property 3: Oversized input is rejected before any subprocess is spawned`
    - 100+ iterations
    - **Validates: Requirements 2.12**

  - [ ]* 14.5 Write property test for Property 4 — Display text always comes from the Segmenter, never from the agent
    - **Property 4: Display text always comes from the Segmenter, never from the agent**
    - Generate arbitrary source text and a matching `AgentOutput` carrying an extraneous text-shaped field with different content (simulating the "ofthe" corruption); assert the assembled sentence `text`/`sourceRange` always equal the Segmenter's output and never the extraneous value
    - Tag: `// Feature: storybook-intelligence, Property 4: Display text always comes from the Segmenter, never from the agent`
    - 100+ iterations
    - **Validates: Requirements 2.13**

  - [ ]* 14.6 Write property test for Property 21 — Metrics are internally consistent on both success and failure
    - **Property 21: Metrics are internally consistent on both success and failure**
    - Generate arbitrary valid and invalid pipeline runs; on success assert `metrics.sentenceCount`/`entityCount`/`vocabularyCount` match the returned analysis and `durationMs >= 0`; on failure assert `metrics` is present and well-formed
    - Tag: `// Feature: storybook-intelligence, Property 21: Metrics are internally consistent on both success and failure`
    - 100+ iterations
    - **Validates: Requirements 7.8, 7.9**

  - [ ]* 14.7 Write property test for Property 22 — Attempt count matches the retry policy exactly
    - **Property 22: Attempt count matches the retry policy exactly**
    - Generate arbitrary combinations of `retryOnTimeout` and first/second attempt outcomes; assert `attempts` is `1` except when `retryOnTimeout` is true and the first attempt is `TIMEOUT`, in which case `attempts` is `2`
    - Tag: `// Feature: storybook-intelligence, Property 22: Attempt count matches the retry policy exactly`
    - 100+ iterations
    - **Validates: Requirements 7.10, 7.11**

  - [ ]* 14.8 Write property test for Property 23 — No subprocess is spawned for empty or whitespace-only input
    - **Property 23: No subprocess is spawned for empty or whitespace-only input**
    - Generate arbitrary whitespace-only strings (including empty); assert `ok: true` with an empty analysis and one warning, and that the fake runner's `start` was never called
    - Tag: `// Feature: storybook-intelligence, Property 23: No subprocess is spawned for empty or whitespace-only input`
    - 100+ iterations
    - **Validates: Requirements 8.2**

  - [ ]* 14.9 Write property test for Property 24 — analyzeStory never throws for any specified failure
    - **Property 24: analyzeStory never throws for any specified failure**
    - Generate arbitrary combinations of injected failure points (spawn error, timeout, malformed stream, schema-invalid or integrity-invalid output); assert `analyzeStory` always resolves with a well-formed success or failure shape and never rejects
    - Tag: `// Feature: storybook-intelligence, Property 24: analyzeStory never throws for any specified failure`
    - 100+ iterations
    - **Validates: Requirements 8.3**

- [ ] 15. Create fixtures and service integration tests
  - [ ] 15.1 Create hand-written fixture files in `packages/generation-engine/test/fixtures/storybook-intelligence/`
    - `run-finished-success.jsonl`, `run-finished-truncated.jsonl`, `run-finished-failed.jsonl`, `no-run-finished.jsonl`
    - _Requirements: 8.5_

  - [ ] 15.2 Write integration tests wiring the fake runner and fixtures through `analyzeStory`
    - End-to-end happy path using `run-finished-success.jsonl` returns `ok: true` with a validated analysis
    - One test per fixture file exercising the corresponding failure path (`TEXT_TRUNCATED`, `RUN_NOT_SUCCESSFUL`, `NO_RUN_FINISHED`)
    - A test parsing `captured-real-run.jsonl` (from Task 11) confirms the Stream_Parser extracts a `runFinished` event from the real captured format
    - _Requirements: 8.1, 8.5_

  - [ ]* 15.3 Write opt-in live smoke test
    - Guard with `it.skipIf(process.env.WONDERPAGES_LIVE_CLI !== '1')`; invoke the real `kiro-cli` once with a tiny input and assert a successful, schema-valid result
    - Exclude this test file from the default `vitest --run` script if the workspace's Vitest config does not already skip it by the env guard alone
    - _Requirements: 8.6_

- [ ] 16. Update the Kiro usage log
  - Append an entry to `docs/hackathon/kiro-usage-log.md` recording that this spec was authored with the IDE's requirements-first workflow and that CLI V3 was used for the fixture-capture spike (Task 11)
  - _Requirements: (documentation only, no direct requirement)_

- [ ] 17. Final checkpoint — Ensure all tests pass
  - Run `vitest --run` from the workspace root; every unit, integration, and property-based test must pass with the default (non-live) configuration. Confirm `packages/generation-engine` and `packages/shared` build cleanly with `tsc --build`. Ask the user if any issues arise.

## Notes

- Tasks marked with `*` are optional test sub-tasks and are not implemented automatically; core implementation tasks never carry the `*` suffix.
- Every property test must carry the exact tag comment `// Feature: storybook-intelligence, Property N: <title>` and run a minimum of 100 fast-check iterations.
- Task 11 (fixture-capture spike) is the only task in this plan that invokes the real `kiro-cli`; it requires explicit user confirmation before running and is a single minimal-credit call.
- Task 15.3 (live smoke test) is also excluded from the default automated run by an environment-variable guard and is not executed as part of this plan.
- `ANALYSIS_LIMITS` values in the design are a starting proposal and may be tuned by the implementer without a contract change, since they are plain constants.
- Adding a schema-validation dependency (for example `zod`) instead of the hand-written validator in Task 12 is an open decision requiring user approval; Task 12 as written uses no new dependency.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1"] },
    { "id": 1, "tasks": ["2.1", "4.1", "6.1"] },
    { "id": 2, "tasks": ["2.2", "4.2", "6.2", "6.3"] },
    { "id": 3, "tasks": ["2.3", "2.4", "6.4"] },
    { "id": 4, "tasks": ["3"] },
    { "id": 5, "tasks": ["5.1", "7.1", "9.1", "10.1"] },
    { "id": 6, "tasks": ["5.2", "7.2", "9.2", "10.2"] },
    { "id": 7, "tasks": ["7.3", "7.4", "7.5", "7.6", "7.7", "7.8", "7.9", "9.3", "9.4", "9.5", "9.6"] },
    { "id": 8, "tasks": ["8"] },
    { "id": 9, "tasks": ["11"] },
    { "id": 10, "tasks": ["12.1"] },
    { "id": 11, "tasks": ["12.2", "12.3"] },
    { "id": 12, "tasks": ["12.4", "12.5", "12.6", "12.7"] },
    { "id": 13, "tasks": ["13"] },
    { "id": 14, "tasks": ["14.1"] },
    { "id": 15, "tasks": ["14.2"] },
    { "id": 16, "tasks": ["14.3"] },
    { "id": 17, "tasks": ["14.4", "14.5", "14.6", "14.7", "14.8", "14.9", "15.1"] },
    { "id": 18, "tasks": ["15.2"] },
    { "id": 19, "tasks": ["15.3", "16"] },
    { "id": 20, "tasks": ["17"] }
  ]
}
```
