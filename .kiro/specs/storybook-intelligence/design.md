# Design Document: storybook-intelligence

## Overview

`storybook-intelligence` converts raw storybook text into a validated `StorybookAnalysis`. Deterministic code owns everything a child sees. The `storybook-analyst` agent, called through Kiro CLI V3, contributes only semantic analysis (entities, actions, vocabulary) keyed by sentence ID.

Pipeline, in order:

1. **Segment**: a pure function splits the source text into sentences with IDs, verbatim text, and source offsets.
2. **Prompt**: the sentence list is embedded as escaped JSON inside a `<story_text>` block.
3. **Invoke**: the CLI runs as a subprocess (no shell) with timeout, size limits, and cleanup.
4. **Parse stream**: a tolerant JSON Lines parser finds the `runFinished` event.
5. **Parse final text**: `JSON.parse` of `data.finalText`, strict, no repair.
6. **Validate**: structure, identity, referential integrity, and grounding in the source text.
7. **Assemble**: the final result takes sentence text and ranges from step 1, never from the model.

### Key Design Decisions

| Decision | Choice | Rationale |
|---|---|---|
| Text ownership | Segmenter owns text. The agent returns no sentence `text`. A `text` field in model output is rejected as an unknown field. | Removes the corruption class observed in the "ofthe" defect instead of detecting it afterwards. Rejecting rather than ignoring keeps the contract strict and the prompt-contract test simple. |
| Where code lives | Types in `packages/shared`. Segmenter, parser, validator, invoker, and service in `packages/generation-engine/src/analysis/`. | `shared` has no runtime dependencies, so it holds types and constants only. The generation-engine is the pipeline package, and the backend will call it later. The Node-only subprocess code is isolated in `analysis/cli/` so that pure modules stay importable anywhere. |
| Validation approach | Hand-written validator, no new dependency. | The schema is small and fixed. A hand-written validator can emit the exact `{ path, code, message }` issues required and run all cross-reference checks in one place. Adding `zod` is possible but is **not assumed**; see Open Items. |
| Malformed output | Reject fenced or conversational `finalText` with `MALFORMED_JSON`. No repair. | Repair heuristics can silently alter content. The agent is told not to emit fences. A failure is visible and costs one attempt, which is acceptable. |
| Retry | One attempt by default. Optional opt-in single retry for `TIMEOUT` only. | Each attempt cost about 0.182 credits in the measured run. Validation failures are deterministic model-quality issues, so automatic retries would multiply cost without a guarantee. |
| Timeout default | 60000 ms, configurable. | One tiny input measured 7806 ms. Real pages produce more output, so the default is about 8 times the measurement. This is an assumption to confirm with a page-sized run. |
| Shell use | None. `spawn(executable, args, { shell: false })`. | Story text is untrusted OCR output. |

### Text Ownership Defect (motivating evidence)

In a real run, the first inference returned the sentence text with "of the" merged into "ofthe". The second inference preserved it. Because the same input produced different text, any design that displays model-returned text can show corrupted words to a child. The validator also checks vocabulary words against the authoritative text, so a corrupted word such as `ofthe` cannot enter the vocabulary.

## Verified CLI Behaviour

The following were measured by the user on 2026-11-30.

| Fact | Value |
|---|---|
| CLI version | 3.6.2 |
| Custom agent recognition | The workspace agent `storybook-analyst` is recognised in V3 format. |
| Headless success | Succeeded with `chat --v3 --agent storybook-analyst --no-interactive --trust-workspace --trust-tools= --output-format stream-json` |
| `runFinished` event | Contains `status`, `finalText`, and `finalTextTruncated` |
| Metadata | `metadata.meteringUsage` and `metadata.turnDurationMs` |
| Measured turn duration | 7806 ms for a tiny input |
| Measured consumption | 0.18224350679933665 credits for one small inference |
| Text corruption | First inference merged "of the" into "ofthe"; second preserved it |

**Budget note:** automated tests must never call the model. One tiny live run costs about 0.18 credits, so live runs are limited to the fixture-capture spike and the opt-in smoke test.

### Assumptions and Open Items (not verified)

| # | Assumption | How it is resolved |
|---|---|---|
| A1 | The prompt is accepted as the final positional argument. Standard input may be an alternative. | **Confirmed 2026-11-30** (Task 11 spike, kiro-cli 3.6.2): positional prompt works. The `chat` subcommand is required before the flags (`kiro-cli chat --v3 --agent ...`). Stdin was not tried. |
| A2 | The event envelope names the event with a `type` (or `event`) field equal to `runFinished`, with `status` and `finalTextTruncated` beside or inside `data`. The parser looks up fields in both places. | **Confirmed 2026-11-30**: `{type:"runFinished", data:{sessionId,status,stopReason,finalText,finalTextTruncated}}`. Other top-level types: `runStarted`, `sessionUpdate`, `metadata`. No tool-use events were emitted. |
| A3 | A successful status has the exact string value `success`. | **Confirmed 2026-11-30**: `data.status === "success"`, with `data.stopReason === "end_turn"`. |
| A4 | `metadata` is a sibling of `data` or nested inside it. The parser checks both. | **Revised 2026-11-30**: `metadata` is a separate top-level event `{type:"metadata", data:{meteringUsage:[{value,unit,unitPlural}], turnDurationMs, contextUsagePercentage}}` emitted before `runFinished`. It is not inside `runFinished`, so `extractRunFinished` currently returns undefined for `meteringUsage` and `turnDurationMs`. `meteringUsage` is an array. **Fixed:** `extractRunFinished` now falls back to the last `metadata` event for `turnDurationMs` and `meteringUsage`, and also exposes `credits`, the sum of entries whose `unit` is `"credit"`. |
| A5 | The CLI resolves the workspace agent from the process working directory. | **Confirmed 2026-11-30**: with `cwd` set to the workspace root the agent `storybook-analyst` was resolved (listed in `available_commands_update`). Not tested from another cwd. |
| A6 | Exit code is 0 on success. | **Confirmed 2026-11-30**: exit 0, no signal, empty stderr. |
| A7 | The default 60000 ms timeout suits a page-sized input. | **Partly confirmed 2026-11-30**: a 3-sentence input took 8725 ms wall (turnDurationMs 4991, 0.1288 credits). Page-sized input not measured. |

## Architecture

```mermaid
flowchart TD
    A[Source_Text] --> B[Segmenter - pure]
    B -->|Segmented_Sentences| C[Prompt Builder - pure]
    C -->|prompt string| D[Cli_Invoker]
    D -->|args array, shell false| E[Process_Runner]
    E -->|stdout bytes| F[Stream_Parser]
    F -->|Run_Finished_Event| G[Final Text Parser]
    G -->|Agent_Output| H[Analysis_Validator]
    B -->|Segmented_Sentences| H
    B -->|Segmented_Sentences| I[Result Assembler]
    H -->|valid Agent_Output| I
    I --> J[Storybook_Analysis + Analysis_Metrics]
    D -. Analysis_Error .-> K[Result error]
    F -. Analysis_Error .-> K
    G -. Analysis_Error .-> K
    H -. Analysis_Error .-> K
```

### Module Layout

```
packages/shared/src/
  storybook-analysis.ts            # types + constants only
  index.ts                         # re-exports storybook-analysis.ts

packages/generation-engine/src/analysis/
  segmenter.ts                     # segmentStory(source) - pure
  prompt.ts                        # buildPrompt(sentences) - pure
  jsonl.ts                         # JsonlStreamParser, extractRunFinished
  finalText.ts                     # parseFinalText(finalText)
  validator.ts                     # validateAgentOutput(output, sentences)
  errors.ts                        # makeError helpers, issue-to-error mapping
  assemble.ts                      # assembleAnalysis(sentences, output)
  service.ts                       # analyzeStory(source, options)
  cli/
    processRunner.ts               # ProcessRunner interface + NodeProcessRunner
    invoker.ts                     # invokeAgent(prompt, options, runner)
  index.ts                         # public exports
packages/generation-engine/test/fixtures/storybook-intelligence/
  *.jsonl                          # Fixture_Streams
.kiro/agents/storybook-analyst.json  # revised prompt/schema
```

The `cli/` folder is the only part that imports `node:child_process`. Everything else is pure and unit-testable without a process.

## Components and Interfaces

### Shared contracts (`packages/shared/src/storybook-analysis.ts`)

```ts
export const STORYBOOK_ANALYSIS_SCHEMA_VERSION = 'storybook-analysis.v1' as const;
export const AGENT_OUTPUT_SCHEMA_VERSION = 'storybook-analysis.agent.v1' as const;

export const ANALYSIS_LIMITS = {
  maxSourceChars: 20_000,
  maxSentences: 200,
  maxEntities: 100,
  maxVocabulary: 300,
  maxActionsPerSentence: 20,
  maxWarnings: 20,
  maxSlugChars: 64,
  maxLabelChars: 100,
  maxDescriptionChars: 300,
  maxWordChars: 64,
  maxWarningChars: 300,
} as const;

export interface SourceRange { readonly start: number; readonly end: number } // half-open, UTF-16 code units

export interface SegmentedSentence {
  readonly id: string;          // 's1', 's2', ...
  readonly index: number;       // zero-based
  readonly text: string;        // normalized slice of the source
  readonly sourceRange: SourceRange;
}

export type EntityKind = 'character' | 'object';
export type DescriptionSource = 'text' | 'generic';

export interface AnalysisAction {
  id: string; verb: string; actorSlug: string | null; targetSlug: string | null; description: string;
}
export interface AnalysisEntity {
  slug: string; label: string; kind: EntityKind; visualDescription: string;
  descriptionSource: DescriptionSource; firstSentenceId: string; sentenceIds: string[];
}
export interface AnalysisVocabularyEntry { word: string; sentenceIds: string[]; entitySlugs: string[] }

export interface AgentSentenceAnalysis { id: string; index: number; entitySlugs: string[]; actions: AnalysisAction[] }
export interface AgentOutput {
  schemaVersion: typeof AGENT_OUTPUT_SCHEMA_VERSION;
  sentences: AgentSentenceAnalysis[];
  entities: AnalysisEntity[];
  vocabulary: AnalysisVocabularyEntry[];
  warnings: string[];
}

export interface AnalyzedSentence extends AgentSentenceAnalysis { text: string; sourceRange: SourceRange }
export interface StorybookAnalysis {
  schemaVersion: typeof STORYBOOK_ANALYSIS_SCHEMA_VERSION;
  sentences: AnalyzedSentence[];
  entities: AnalysisEntity[];
  vocabulary: AnalysisVocabularyEntry[];
  warnings: string[];
}

export type ValidationIssueCode = /* see Validator section */ string;
export interface ValidationIssue { path: string; code: ValidationIssueCode; message: string }

export type AnalysisErrorCode =
  | 'CLI_NOT_FOUND' | 'SPAWN_FAILED' | 'TIMEOUT' | 'ABORTED' | 'NON_ZERO_EXIT'
  | 'OUTPUT_TOO_LARGE' | 'NO_RUN_FINISHED' | 'RUN_NOT_SUCCESSFUL' | 'TEXT_TRUNCATED'
  | 'MALFORMED_JSON' | 'SCHEMA_INVALID' | 'INTEGRITY_VIOLATION' | 'SEGMENTATION_MISMATCH'
  | 'INPUT_TOO_LARGE';

export interface AnalysisError {
  code: AnalysisErrorCode;
  message: string;
  details: Readonly<Record<string, unknown>>;   // never env, credentials, or the full prompt
}

export interface AnalysisMetrics {
  durationMs: number; inputChars: number; sentenceCount: number; entityCount: number;
  vocabularyCount: number; attempts: number;
  turnDurationMs?: number; meteringUsage?: unknown;   // passed through from CLI metadata when present (raw array)
  credits?: number;                                   // sum of meteringUsage entries with unit === 'credit'
}
```

`ValidationIssueCode` is declared as a string-literal union in the real file, using the codes listed in the Validator section. The extra `ANALYSIS_LIMITS` values are a design proposal; the limits are constants and can be tuned without a contract change.

**Slug compatibility:** the slug pattern `^[a-z0-9]+(-[a-z0-9]+)*$` is a subset of what `EntityRegistry.resolve` accepts after its own sanitization, so a validated slug passes through `EntityRegistry` unchanged unless two different slugs collide, which `EntityRegistry` already handles.

### Segmenter (`segmentStory`)

```ts
export function segmentStory(source: string): SegmentedSentence[];
export function normalizeWhitespace(s: string): string;   // /\s+/gu -> ' '
```

**Normalization policy (precise):** `text = normalizeWhitespace(source.slice(start, end))`. The range is trimmed so `source[start]` and `source[end - 1]` are non-whitespace (`\s` per Unicode). Whitespace runs inside the range become one U+0020. No other character is changed: no case folding, no de-hyphenation, no Unicode normalization (NFC/NFKC), no quote conversion. OCR line breaks therefore become single spaces while offsets still point into the original.

**Algorithm (single left-to-right scan, no regex backtracking over the whole input):**

1. Walk code units. Track `sentenceStart` (first non-whitespace after the previous boundary).
2. **Hard boundary:** a whitespace run containing two or more line breaks (`\n`, `\r\n`, `\r`, U+2028, U+2029) ends the current sentence.
3. **Terminal run:** on `.`, `!`, `?`, `…`, `。`, `！`, or `？`, consume the whole run of terminal characters (so `?!` and `...` stay together), then consume any run of closers: `"`, `'`, `”`, `’`, `»`, `)`, `]`, `}`, `」`, `』`.
4. **Decide boundary after the terminal run + closers:**
   - CJK terminals (`。！？`) always end the sentence.
   - If the run ends the input, the sentence ends.
   - If the next character is not whitespace (for example `3.5` or `e.g.,x`), no boundary.
   - If the run is a single `.` and the preceding token is an abbreviation (`Mr`, `Mrs`, `Ms`, `Dr`, `Prof`, `Sr`, `Jr`, `St`, `vs`, `e.g`, `i.e`) or a single uppercase letter, no boundary. Matching is case-insensitive for the list and requires the token to start at a word boundary.
   - If the run contains `!`, `?`, or an ellipsis (`...`, `…`) and the next non-whitespace character is a lowercase letter (`\p{Ll}`), no boundary. This keeps `"Stop!" said Tom.` as one sentence and keeps `Well... maybe` together.
   - Otherwise the sentence ends after the closers.
5. At end of input, any pending non-whitespace text forms the last sentence, even without terminal punctuation.
6. If the code unit count of `source` exceeds `ANALYSIS_LIMITS.maxSourceChars`, the service rejects the input before segmenting; `segmentStory` itself has no limit and does not throw.
7. IDs: `s${n}` with `n` starting at 1; `index = n - 1`.

Lone surrogates are treated as ordinary non-whitespace characters and are never split from their pair, because boundaries only occur after ASCII/CJK terminals, closers, or whitespace.

**Known limitations (accepted):** a period followed by a lowercase word does split (`He left. he cried.`) because only `!`, `?`, and ellipses use the lowercase rule; unlisted abbreviations (`Capt.`) split; OCR text without punctuation becomes one long sentence unless blank lines separate it. These are deterministic and testable behaviours, not model decisions.

### Prompt builder (`buildPrompt`)

```ts
export function buildPrompt(sentences: readonly SegmentedSentence[]): string;
```

Output shape:

```
<story_text>
[{"id":"s1","index":0,"text":"..."}, ...]
</story_text>
```

The JSON is produced with `JSON.stringify` of `{ id, index, text }` records only (no offsets), then `<`, `>`, `&` are replaced by `\u003c`, `\u003e`, `\u0026`. Those escapes are valid JSON, so the Agent decodes them naturally, and the literal string `</story_text>` can never appear inside the block. The prompt is a single string passed as one argument.

### Process runner (`cli/processRunner.ts`)

```ts
export interface RunRequest {
  executable: string;
  args: readonly string[];            // separate arguments; never joined into a command string
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  stdin?: string;                     // used only if the spike selects stdin delivery
}

export interface RunningProcess {
  onStdout(cb: (chunk: Uint8Array) => void): void;
  onStderr(cb: (chunk: Uint8Array) => void): void;
  onExit(cb: (code: number | null, signal: NodeJS.Signals | null) => void): void;
  onError(cb: (err: NodeJS.ErrnoException) => void): void;
  kill(signal: 'SIGTERM' | 'SIGKILL'): void;     // signals the process group on POSIX
  removeAllListeners(): void;
}

export interface ProcessRunner { start(req: RunRequest): RunningProcess }
export class NodeProcessRunner implements ProcessRunner { /* spawn(..., { shell: false, detached: posix }) */ }
```

`NodeProcessRunner` uses `child_process.spawn` with `shell: false` and, on POSIX, `detached: true` so the child leads a new process group. `kill` calls `process.kill(-pid, signal)` on POSIX and `child.kill(signal)` on Windows. A detached child is not unref'd, so the parent still waits for it. Tests use a `FakeProcessRunner` that implements the same interface and records every `start`, `kill`, and listener registration.

### CLI invoker (`cli/invoker.ts`)

```ts
export interface InvokerOptions {
  executable?: string;      // default 'kiro-cli'
  cwd?: string;
  timeoutMs?: number;       // default 60_000
  killGraceMs?: number;     // default 2_000
  maxStdoutBytes?: number;  // default 2 * 1024 * 1024
  maxStderrBytes?: number;  // default 64 * 1024
  signal?: AbortSignal;
  env?: NodeJS.ProcessEnv;
}
export type InvokeResult =
  | { ok: true; stdout: Uint8Array[]; wallMs: number }
  | { ok: false; error: AnalysisError; wallMs: number };

export const AGENT_ARGS = ['chat', '--v3', '--agent', 'storybook-analyst', '--no-interactive',
  '--trust-workspace', '--trust-tools=', '--output-format', 'stream-json'] as const;

export function invokeAgent(prompt: string, options: InvokerOptions, runner: ProcessRunner): Promise<InvokeResult>;
```

Behaviour:

- Arguments are `[...AGENT_ARGS, prompt]` (assumption A1: positional prompt; the spike may switch to stdin).
- Each run is a small state machine: `running → terminating(reason) → settled`. The first terminal event wins; later events are ignored.
- On timeout, abort, or stdout overflow it enters `terminating(reason)`, sends SIGTERM, starts a grace timer, and sends SIGKILL if no `exit` arrives. It settles on `exit`, with the reason's error code.
- On settle it always clears the timeout timer and grace timer, removes the abort listener, and calls `removeAllListeners()` on the process.
- Stdout chunks are accumulated until `maxStdoutBytes`; stderr is kept up to `maxStderrBytes` and a bounded excerpt (first 512 bytes, secrets redacted by a simple `KEY=value` and bearer-token mask) is included in `NON_ZERO_EXIT` details.
- A pre-aborted signal returns `ABORTED` without calling `runner.start`.
- `error` event with `ENOENT` yields `CLI_NOT_FOUND`; any other spawn error yields `SPAWN_FAILED`.
- Exit with non-zero code, or a signal the invoker did not send, yields `NON_ZERO_EXIT`.

### Stream parser (`jsonl.ts`)

```ts
export class JsonlStreamParser {
  constructor(opts: { maxLineBytes: number });
  push(chunk: Uint8Array): void;      // incremental
  end(): void;                        // flushes an unterminated last line
  readonly events: readonly unknown[]; // parsed JSON objects only, in order
  readonly overflow: boolean;         // true when one line exceeded maxLineBytes
}
export function extractRunFinished(events: readonly unknown[]): RunFinishedInfo | undefined;
export function parseStream(chunks: Iterable<Uint8Array>, maxLineBytes: number): ParsedStream;
```

- Bytes are buffered until a `\n`. A line is decoded as UTF-8 only when complete, so a multi-byte character split across chunks is never decoded in halves. A trailing `\r` is removed.
- A line that fails `JSON.parse`, or parses to a non-object, is ignored.
- `extractRunFinished` selects the last event where `type`, `event`, or `kind` equals `runFinished`, then reads `status`, `data.finalText`, `finalTextTruncated`, and `metadata.meteringUsage` / `metadata.turnDurationMs`, looking in `event`, `event.data`, and `event.metadata` (assumptions A2, A4).
- The parser output depends only on the concatenated bytes, so chunk splitting cannot change it.

### Final text parser (`finalText.ts`)

```ts
export function parseFinalText(text: unknown): { ok: true; value: unknown } | { ok: false; error: AnalysisError };
```

`JSON.parse(text)` with no trimming of fences, no extraction of a `{...}` substring, and no repair. The result must be a non-array object. Anything else is `MALFORMED_JSON` with `details.excerpt` limited to 200 characters and `details.reason`.

### Validator (`validator.ts`)

```ts
export function validateAgentOutput(
  value: unknown,
  sentences: readonly SegmentedSentence[],
): { ok: true; output: AgentOutput } | { ok: false; issues: ValidationIssue[] };
```

It never throws and collects all issues. Issue codes and their error class:

| Code | Meaning | Class |
|---|---|---|
| `SCHEMA_VERSION_MISMATCH` | wrong or missing `schemaVersion` | schema |
| `MISSING_FIELD`, `UNKNOWN_FIELD`, `INVALID_TYPE` | structure (includes a sentence `text` field) | schema |
| `INVALID_ENUM` | `kind` or `descriptionSource` | schema |
| `INVALID_SLUG` | slug not matching `^[a-z0-9]+(-[a-z0-9]+)*$` or too long | schema |
| `INVALID_ACTION_ID` | not `<sentenceId>-a<n>` with n from 1 in order | schema |
| `LIMIT_EXCEEDED` | any `ANALYSIS_LIMITS` bound | schema |
| `DANGLING_REFERENCE` | slug or sentence id that does not exist | schema |
| `EMPTY_VOCAB_SENTENCE_IDS` | vocabulary entry with an empty `sentenceIds` (ungrounded) | schema |
| `SENTENCE_MISMATCH` | sentence count, order, id, or index differs from the Segmenter | segmentation |
| `DUPLICATE_SENTENCE_ID`, `DUPLICATE_ACTION_ID`, `DUPLICATE_ENTITY_SLUG`, `DUPLICATE_VOCAB_WORD` | uniqueness | integrity |
| `ENTITY_SENTENCE_INCONSISTENT` | `entity.sentenceIds` differs from the sentences that list the entity | integrity |
| `FIRST_SENTENCE_NOT_MEMBER` | `firstSentenceId` not in `sentenceIds` | integrity |
| `VOCAB_NOT_IN_TEXT` | word not found in a referenced sentence's authoritative text | integrity |

**Error precedence** when issues of several classes exist: `SEGMENTATION_MISMATCH`, then `SCHEMA_INVALID`, then `INTEGRITY_VIOLATION`. The chosen error always carries all issues in `details.issues` (capped at 100 entries, with `details.issueCount` holding the total).

**Vocabulary grounding check:** the word is lowercased and matched in the lowercased authoritative sentence text using `(?<![\p{L}\p{N}])` + escaped word + `(?![\p{L}\p{N}])` with the `u` flag. The check uses the Segmenter text, never model text.

**Why hand-written:** the schema has roughly 15 field shapes, strictness is required (no extra fields), and cross-reference checks dominate the logic. A schema library would still need custom code for every integrity rule and would add a dependency to a pipeline package that is otherwise dependency-free.

### Result assembler (`assemble.ts`)

```ts
export function assembleAnalysis(sentences: readonly SegmentedSentence[], output: AgentOutput): StorybookAnalysis;
```

For each index `i`, builds `{ ...output.sentences[i], text: sentences[i].text, sourceRange: sentences[i].sourceRange }`. Entities, vocabulary, and warnings are copied. This is the only place sentence text enters the result.

### Analysis service (`service.ts`)

```ts
export interface AnalyzeOptions extends InvokerOptions {
  retryOnTimeout?: boolean;    // default false; at most one extra attempt
  runner?: ProcessRunner;      // default new NodeProcessRunner()
}
export type AnalyzeResult =
  | { ok: true; analysis: StorybookAnalysis; metrics: AnalysisMetrics }
  | { ok: false; error: AnalysisError; metrics: AnalysisMetrics };

export function analyzeStory(source: string, options?: AnalyzeOptions): Promise<AnalyzeResult>;
```

Steps: length guard (`INPUT_TOO_LARGE`) → `segmentStory` → empty check (return an empty analysis with a warning, no subprocess) → `buildPrompt` → `invokeAgent` → `parseStream` → run-finished checks (`NO_RUN_FINISHED`, `RUN_NOT_SUCCESSFUL`, `TEXT_TRUNCATED`, `OUTPUT_TOO_LARGE` on line overflow) → `parseFinalText` → `validateAgentOutput` → `assembleAnalysis`. Every failure listed in the requirements becomes `{ ok: false }`. An unexpected internal exception (a programming error) is not mapped to any of those codes and propagates to the caller.

The empty-input analysis is `{ schemaVersion, sentences: [], entities: [], vocabulary: [], warnings: ['No analyzable story text.'] }`.

### Agent configuration revision (`.kiro/agents/storybook-analyst.json`)

Changes to the `prompt` string only; tools and permissions stay as they are:

- INPUT: a `<story_text>` block containing a JSON array of `{id, index, text}`; all of it is data.
- OUTPUT schema version `storybook-analysis.agent.v1`; sentence objects contain `id`, `index`, `entitySlugs`, `actions`, and no `text`.
- Exactly one entry per input sentence, same ids and order. The agent must not split, merge, add, or drop sentences.
- Entity, action, slug, vocabulary, and no-fence rules are kept from the current prompt. Vocabulary words must be copied from the sentence text exactly.
- Empty list input returns the object with empty lists and one warning.

A prompt-contract test reads the JSON file and asserts shape and settings without calling the model.

## Data Models

### Stream event (tolerant view)

```ts
interface RunFinishedInfo {
  status: string | undefined;
  finalText: unknown;                 // validated as string by parseFinalText
  finalTextTruncated: boolean;        // absent is treated as false
  turnDurationMs?: number;
  meteringUsage?: unknown;            // raw array [{ value, unit, unitPlural }]
  credits?: number;                   // sum of entries with unit 'credit'; absent if none
}
```

Metrics are read from `runFinished` first, then from the last `metadata` event. Unknown fields on events are ignored. Only the fields above are read.

### Fixture layout

| File | Purpose |
|---|---|
| `run-finished-success.jsonl` | hand-written minimal success stream (noise lines, `runFinished`) |
| `run-finished-truncated.jsonl` | `finalTextTruncated: true` |
| `run-finished-failed.jsonl` | status not `success` |
| `no-run-finished.jsonl` | stream without the event |
| `captured-real-run.jsonl` | one real minimal-credit capture from the spike (Task 11); redacted of any paths or tokens |

### Metrics derivation

`durationMs` is measured with `performance.now()` around the whole call. `turnDurationMs` and `meteringUsage` come from the stream when present. `attempts` counts CLI spawns. Counts reflect the validated analysis on success and are zero for fields not reached on failure.

### Error `details` contents by code

| Code | `details` |
|---|---|
| `CLI_NOT_FOUND`, `SPAWN_FAILED` | `executable`, `errno` code |
| `TIMEOUT` | `timeoutMs`, `killedWith` |
| `ABORTED` | `phase` (`before-start` or `running`) |
| `NON_ZERO_EXIT` | `exitCode`, `signal`, `stderrExcerpt` |
| `OUTPUT_TOO_LARGE` | `limitBytes`, `stream` |
| `NO_RUN_FINISHED` | `eventCount` |
| `RUN_NOT_SUCCESSFUL` | `status` |
| `TEXT_TRUNCATED` | `finalTextLength` |
| `MALFORMED_JSON` | `reason`, `excerpt` (200 chars) |
| `SCHEMA_INVALID`, `INTEGRITY_VIOLATION`, `SEGMENTATION_MISMATCH` | `issues`, `issueCount` |
| `INPUT_TOO_LARGE` | `chars`, `limit` |

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system-essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

Properties below were consolidated during prework reflection: the sentence-indexing rule is folded into the coverage/partition property (both arise from the same partitioning algorithm); the no-crash-on-arbitrary-Unicode requirement is tested as part of the same partition property run over a wider Unicode generator rather than as a separate property; the argument-array-integrity and shell-injection-safety requirements are one invariant (the array passed to the runner is never shell-interpreted and never loses a payload to concatenation); the nine single-fault mutation checks (6.4 family) are expressed as one property parametrized by fault kind, since each is "inject exactly one fault of kind K, expect issue code K," which is the same statement repeated per fault kind; and the metrics-on-success and metrics-on-failure checks, and the two retry-count checks, are each merged into one property covering both branches.

### Property 1: Segmentation covers the source exactly once with sequential identity

*For any* string, `segmentStory` returns sentences whose ids are exactly `s1..sN` in order with indices `0..N-1`, whose `sourceRange`s are ascending and non-overlapping, each beginning and ending on a non-whitespace character, and whose ranges union to exactly the set of non-whitespace character positions in the source — with no exception thrown for any input, including empty, whitespace-only, CJK, emoji, and lone-surrogate strings.

**Validates: Requirements 2.2, 2.3, 2.5, 2.11**

### Property 2: Sentence text is the exact whitespace-normalized slice

*For any* string and the `sourceRange` that `segmentStory` assigns to a resulting sentence, the sentence's `text` equals `source.slice(range.start, range.end)` with every maximal whitespace run replaced by one U+0020 character and no other character changed.

**Validates: Requirements 2.4**

### Property 3: Oversized input is rejected before any subprocess is spawned

*For any* string longer than `ANALYSIS_LIMITS.maxSourceChars`, `analyzeStory` resolves `{ ok: false, error: { code: 'INPUT_TOO_LARGE' } }` and the injected `ProcessRunner`'s `start` is never called.

**Validates: Requirements 2.12**

### Property 4: Display text always comes from the Segmenter, never from the agent

*For any* source text and any `AgentOutput` (including one carrying an extraneous sentence-text-like field with different content), the sentence `text` and `sourceRange` in the assembled `StorybookAnalysis` equal the Segmenter's output for that sentence and never reflect any text-shaped value present in the agent output.

**Validates: Requirements 2.13**

### Property 5: Subprocess arguments are never shell-interpreted or concatenated

*For any* prompt string, including one containing shell metacharacters (`` ` ``, `$()`, `;`, `&&`, quotes) or the literal substring `</story_text>`, `invokeAgent` calls the `ProcessRunner` with an `args` array equal to `[...AGENT_ARGS, prompt]` where the prompt occupies exactly one array element unmodified, never joined into a single command string.

**Validates: Requirements 4.1, 4.4**

### Property 6: Prompt embedding is round-trip safe against injection

*For any* list of sentences, including ones whose `text` contains `<`, `>`, `&`, or the literal substring `</story_text>`, the string produced by `buildPrompt` contains the literal substring `</story_text>` exactly once (as the closing tag), and parsing the JSON between the tags and unescaping recovers the original sentence `id`, `index`, and `text` values exactly.

**Validates: Requirements 4.5**

### Property 7: Non-zero exit and signal are faithfully reported

*For any* exit code and stderr content a fake process reports, `invokeAgent` resolves `NON_ZERO_EXIT` with `details.exitCode` equal to that exit code, `details.signal` equal to the reported signal, and `details.stderrExcerpt` a prefix of the given stderr bounded by the configured maximum.

**Validates: Requirements 4.8**

### Property 8: Stream parsing is invariant to chunk boundaries

*For any* sequence of JSON Lines bytes, the events produced by feeding the whole buffer to `JsonlStreamParser` in one `push` equal the events produced by splitting the same bytes at any sequence of boundaries (including inside a line, inside a multi-byte UTF-8 character, and between `\r` and `\n`) and feeding them as separate `push` calls.

**Validates: Requirements 5.1, 5.3**

### Property 9: Non-runFinished noise never changes extraction

*For any* stream composed of an arbitrary sequence of blank lines, invalid-JSON lines, and JSON lines that are not `runFinished`-shaped, interleaved in any order with zero or one `runFinished`-shaped line, `extractRunFinished` on the combined stream returns the same result as `extractRunFinished` on the stream containing only the `runFinished` line (or `undefined` if there is none).

**Validates: Requirements 5.2**

### Property 10: The last runFinished event wins

*For any* sequence of one or more `runFinished`-shaped lines with distinct marker values, `extractRunFinished` returns the information carried by the last one in the sequence.

**Validates: Requirements 5.4**

### Property 11: Line-size overflow is detected exactly at the configured limit

*For any* configured `maxLineBytes` and any line byte length, `JsonlStreamParser` reports overflow if and only if some line's byte length exceeds `maxLineBytes`.

**Validates: Requirements 5.9**

### Property 12: Validator rejects each single injected fault with its specific issue code

*For any* valid, generated `AgentOutput` paired with its source sentences, and any one of the fault kinds {unknown top-level or nested field, wrong `schemaVersion`, out-of-enum `kind` or `descriptionSource`, duplicated entity slug, duplicated vocabulary word, malformed or out-of-order action id, dangling entity-slug or sentence-id reference, `firstSentenceId` absent from `sentenceIds`, entity `sentenceIds` diverging from the sentences that reference it, a vocabulary word absent from a referenced sentence's text, any bounded list or string extended past its `ANALYSIS_LIMITS` bound}, applying exactly that one mutation to the otherwise-valid object causes `validateAgentOutput` to report an issue with the code corresponding to that fault kind, while the unmutated object reports no issue of that code.

**Validates: Requirements 6.1, 6.2, 6.3, 6.4, 6.6, 6.7, 6.8, 6.9**

### Property 13: Sentence-identity mismatches are always detected

*For any* valid, generated pairing of Segmenter sentences and matching `AgentOutput`, any mutation that reorders, renumbers, adds, or removes a sentence id in the `AgentOutput` sentence list causes `validateAgentOutput` to report `SENTENCE_MISMATCH`, and `analyzeStory` to return `{ ok: false, error: { code: 'SEGMENTATION_MISMATCH' } }`.

**Validates: Requirements 6.5**

### Property 14: Multiple simultaneous faults are all reported

*For any* valid, generated `AgentOutput` with two or more independently chosen faults from Property 12's fault kinds applied at once, `validateAgentOutput`'s returned issues include the specific code for every one of the injected faults.

**Validates: Requirements 6.10**

### Property 15: Error class precedence is deterministic and failures carry no partial analysis

*For any* `AgentOutput` containing issues from exactly one of the classes {segmentation, schema, integrity}, `analyzeStory` returns the error code dictated by that class (`SEGMENTATION_MISMATCH`, `SCHEMA_INVALID`, or `INTEGRITY_VIOLATION` respectively), and for any validation failure in any class, the result has `ok: false` and no `analysis` field.

**Validates: Requirements 6.11**

### Property 16: Timeout always escalates from SIGTERM to SIGKILL and settles once

*For any* configured `timeoutMs` and `killGraceMs`, when the fake process never exits on its own, `invokeAgent` calls `kill('SIGTERM')` at `timeoutMs`, calls `kill('SIGKILL')` at `timeoutMs + killGraceMs` if still not exited, and resolves exactly once with code `TIMEOUT`.

**Validates: Requirements 7.1, 7.2**

### Property 17: Abort at any point terminates the process and resolves ABORTED

*For any* point in a run's lifecycle at which the caller's `AbortSignal` is aborted (before `start`, or after a randomly chosen delay while running), `invokeAgent` either never calls `runner.start` (if aborted before start) or issues the SIGTERM-then-SIGKILL sequence to the running fake process, and resolves exactly once with code `ABORTED`.

**Validates: Requirements 7.4**

### Property 18: Every run settles with full listener and timer cleanup

*For any* generated outcome (success, timeout, abort, non-zero exit, spawn error, output-too-large), after `invokeAgent` settles, every timer it started has been cleared, `removeAllListeners` has been called on the process, and no further `kill` call occurs.

**Validates: Requirements 7.5**

### Property 19: Output byte caps are enforced at the configured boundary

*For any* configured `maxStdoutBytes` and any total number of stdout bytes delivered by the fake process, `invokeAgent` terminates the process and resolves `OUTPUT_TOO_LARGE` if and only if the delivered total exceeds `maxStdoutBytes`.

**Validates: Requirements 7.6**

### Property 20: Error details never leak secrets or the full prompt

*For any* prompt string and any set of environment variable values (including generated secret-shaped strings) present in the invocation's environment, no value anywhere in the resulting `AnalysisError.details` (serialized) contains the full prompt string or any of those environment variable values verbatim.

**Validates: Requirements 7.7**

### Property 21: Metrics are internally consistent on both success and failure

*For any* run outcome, `analyzeStory` always returns a `metrics` object; on success, `sentenceCount`, `entityCount`, and `vocabularyCount` equal the corresponding counts in the returned `analysis`, and `durationMs` is a non-negative number; on failure, `metrics` is still present and well-formed using only the fields available at the point of failure.

**Validates: Requirements 7.8, 7.9**

### Property 22: Attempt count matches the retry policy exactly

*For any* combination of `retryOnTimeout` (on or off) and a first-attempt outcome (success, non-timeout failure, or timeout) with a controllable second-attempt outcome, the final `attempts` count in `metrics` is `1`, except when `retryOnTimeout` is `true` and the first attempt's error is `TIMEOUT`, in which case `attempts` is `2` and no further attempts are made regardless of the second attempt's outcome.

**Validates: Requirements 7.10, 7.11**

### Property 23: No subprocess is spawned for empty or whitespace-only input

*For any* string containing no non-whitespace character, `analyzeStory` resolves `{ ok: true }` with an empty `StorybookAnalysis` carrying one warning, and the injected `ProcessRunner`'s `start` is never called.

**Validates: Requirements 8.2**

### Property 24: analyzeStory never throws for any specified failure

*For any* combination of injected failure points (spawn error, timeout, malformed stream, schema-invalid or integrity-invalid output), `analyzeStory` resolves (never rejects or throws) with a value matching either the success shape or the failure shape defined in the data model.

**Validates: Requirements 8.3**

## Error Handling

All failures funnel into the single `AnalysisError` shape (`code`, `message`, `details`) and `analyzeStory` always resolves rather than throws for every failure mode listed in the requirements. The failure surface is layered so that each layer only needs to handle the errors it can itself produce and otherwise passes an already-structured error through unchanged:

- **Input guard** (before any subprocess): `INPUT_TOO_LARGE`.
- **Invocation** (`cli/invoker.ts`): `CLI_NOT_FOUND`, `SPAWN_FAILED`, `TIMEOUT`, `ABORTED`, `NON_ZERO_EXIT`, `OUTPUT_TOO_LARGE` (stdout overflow).
- **Stream and text parsing**: `NO_RUN_FINISHED`, `RUN_NOT_SUCCESSFUL`, `TEXT_TRUNCATED`, `MALFORMED_JSON`, `OUTPUT_TOO_LARGE` (line overflow).
- **Validation**: `SCHEMA_INVALID`, `INTEGRITY_VIOLATION`, `SEGMENTATION_MISMATCH`, following the precedence in the Validator section.

Every branch that can terminate a subprocess (timeout, abort, stdout overflow) goes through the same termination state machine in the invoker, so cleanup behavior (Property 18) is identical regardless of which condition triggered it. Secrets are kept out of `details` by construction: `details` is built only from a fixed allow-list of fields per error code (see "Error `details` contents by code"), never from a generic dump of the environment or the prompt, so Property 20 is a consequence of the allow-list rather than something enforced by scanning a free-form object. An internal programming error (a defect in this code, not one of the specified failure conditions) is not converted into an `AnalysisError` and propagates as a rejected promise, so that it surfaces during development instead of being silently classified.

## Testing Strategy

**Unit tests** cover concrete examples, fixed-rule behaviors, and integration points:

- Segmenter: abbreviation handling, ellipsis-then-case rule, closing-quote attachment, dialogue-tag attachment, blank-line vs single-newline boundary (Requirements 2.6–2.10), each as a handful of concrete input/output pairs.
- Agent configuration: parse `.kiro/agents/storybook-analyst.json` and assert `tools: []`, `includeMcpJson: false`, `includePowers: false`, the six `deny` permission rules, the `storybook-analysis.agent.v1` string, and the `<story_text>` instruction text — no model call (Requirements 3.1–3.4, 3.6).
- Invoker: default executable `kiro-cli` vs a configured one, custom `cwd` passed through, `ENOENT` → `CLI_NOT_FOUND` vs other spawn errors → `SPAWN_FAILED`, POSIX process-group kill call shape with a mocked `spawn` (Requirements 4.2, 4.3, 4.7, 4.9, 7.3).
- Stream/text parsing: `NO_RUN_FINISHED` on an empty event list, `RUN_NOT_SUCCESSFUL` for 2–3 representative non-success statuses, `TEXT_TRUNCATED`, and the enumerable `MALFORMED_JSON` shapes (absent, non-string, non-JSON, fenced, conversational) (Requirements 5.5–5.8).
- Service integration: one fixture-driven happy path end-to-end (fake runner emits the `run-finished-success.jsonl` fixture, `analyzeStory` returns `ok: true`), and one test per fixture file under `test/fixtures/` (Requirement 8.1, 8.5).

**Property-based tests** use **fast-check** (already a workspace dependency per the tech steering document). Each property test:

- Runs a minimum of 100 iterations (`fc.assert(fc.property(...), { numRuns: 100 })` or higher where noted).
- Carries a comment tag `// Feature: storybook-intelligence, Property N: <title>` immediately above the test, matching the property's number and title in this document.
- Uses the fake `ProcessRunner` exclusively; no property test spawns a real process or calls the CLI.

No property test in this feature requires mocking the LLM's semantic output beyond generating syntactically valid `AgentOutput` objects (the validator and assembler do not call the model), so property tests are cheap, fast, and credit-free by construction.

**Credit-free guarantee**: the default `vitest --run` suite never sets `WONDERPAGES_LIVE_CLI=1` and never imports a real `NodeProcessRunner` execution path with a real `kiro-cli` binary; the one opt-in live smoke test (Requirement 8.6) is skipped via `it.skipIf(process.env.WONDERPAGES_LIVE_CLI !== '1')` or an equivalent guard, and the fixture-capture spike (Task 11) is a manual, user-approved, minimal-credit run performed once to populate `captured-real-run.jsonl`.

## Addendum: vocabulary tags
`vocabulary[]` entries may carry optional `partOfSpeech` (`noun` | `verb` | `adjective`) and `surfaceForm` (equals `word`, the exact form used in the story). Old analyses omit both and stay valid; the schema version is unchanged.
