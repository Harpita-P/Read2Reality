# Requirements Document

## Introduction

The `storybook-intelligence` feature turns raw storybook text (OCR output from a scanned page) into a validated, structured analysis: sentences, entities, actions, and vocabulary. It does so by combining deterministic code with one call to the existing `storybook-analyst` custom agent through Kiro CLI V3.

The central rule is **text ownership**. The original source text is authoritative. A deterministic Segmenter produces the sentence IDs, indices, verbatim sentence text, and source offsets. Those sentences are passed into the agent as input. The agent returns only analysis keyed by sentence ID. The text shown to children is always taken from the Segmenter and never from model output. The motivating defect was observed in a real run: the first inference merged "of the" into "ofthe" while the second inference preserved it. Model-reconstructed text is therefore not trusted.

The feature covers seven areas: shared contracts, deterministic segmentation, the agent input/output revision, a safe CLI invoker, JSON Lines stream parsing, runtime validation, and timeout/cleanup/error/metrics handling, all verified by tests that use mocked CLI responses so no inference credits are consumed.

### Out of Scope

The following are explicitly excluded from this feature:

- OCR and page-scan extraction
- Meshy and any 3D asset generation
- Kiro Crew orchestration
- Speech recognition and synthesis
- Parent/companion UI
- XR scene generation and any change to `apps/xr-runtime`
- Supabase and any persistence
- A backend HTTP API
- Caching of analyses

## Glossary

- **Analysis_Service**: The module in `packages/generation-engine` that composes segmentation, agent invocation, stream parsing, validation, and result assembly into one `analyzeStory` call.
- **Source_Text**: The original input string, treated as authoritative and never modified.
- **Segmenter**: The pure, deterministic function that splits Source_Text into Segmented_Sentences.
- **Source_Range**: A half-open `{ start, end }` pair of UTF-16 code unit offsets into Source_Text.
- **Segmented_Sentence**: A record `{ id, index, text, sourceRange }` produced by the Segmenter. `id` is `s1`, `s2`, and so on. `index` is zero-based.
- **Display_Text**: The `text` field of a sentence in the final Storybook_Analysis. It always equals the Segmented_Sentence `text`.
- **Agent**: The `storybook-analyst` Kiro CLI V3 custom agent defined in `.kiro/agents/storybook-analyst.json`.
- **Agent_Output**: The JSON object returned by the Agent, with schema version `storybook-analysis.agent.v1`. It contains per-sentence analysis keyed by sentence ID and contains no sentence text.
- **Storybook_Analysis**: The final validated result with schema version `storybook-analysis.v1`, in which each sentence carries Display_Text and Source_Range from the Segmenter.
- **Kiro_CLI**: The `kiro-cli` executable, version 3.6.2 verified.
- **Process_Runner**: An injectable abstraction that spawns a subprocess without a shell and reports stdout chunks, stderr chunks, exit, and errors.
- **Cli_Invoker**: The module that builds the Kiro_CLI argument list, runs it through a Process_Runner, and returns the captured stdout.
- **Stream_Parser**: The incremental JSON Lines parser that turns Kiro_CLI stdout into events and extracts the Run_Finished_Event.
- **Run_Finished_Event**: The stream event named `runFinished`, carrying `status`, `data.finalText`, `finalTextTruncated`, and `metadata`.
- **Analysis_Validator**: The hand-written validator that checks Agent_Output against the schema, the Segmenter output, and Source_Text.
- **Validation_Issue**: A structured record `{ path, code, message }` describing one validation failure.
- **Analysis_Error**: The structured error with a discriminated `code`, a `message`, and `details`.
- **Analysis_Metrics**: The structured execution metrics for one analysis call.
- **Slug**: An entity identifier in lowercase ASCII kebab-case (`[a-z0-9]+(-[a-z0-9]+)*`), compatible with the xr-runtime `EntityRegistry`.
- **Shared_Package**: `packages/shared`, which holds types and constants only and has no runtime dependencies.
- **Fixture_Stream**: A recorded or hand-written JSON Lines sample of Kiro_CLI output stored under a test fixtures folder.

## Requirements

### Requirement 1: Shared Analysis Contracts

**User Story:** As a developer, I want the analysis data shapes defined once in `packages/shared`, so that the pipeline, backend, and runtime use identical contracts.

#### Acceptance Criteria

1. THE Shared_Package SHALL export TypeScript types for Source_Range, Segmented_Sentence, Agent_Output, Storybook_Analysis, Validation_Issue, Analysis_Error, and Analysis_Metrics.
2. THE Shared_Package SHALL export the constants `STORYBOOK_ANALYSIS_SCHEMA_VERSION` (`storybook-analysis.v1`), `AGENT_OUTPUT_SCHEMA_VERSION` (`storybook-analysis.agent.v1`), and `ANALYSIS_LIMITS`.
3. THE Shared_Package SHALL declare the Analysis_Error `code` as a union of exactly these literals: `CLI_NOT_FOUND`, `SPAWN_FAILED`, `TIMEOUT`, `ABORTED`, `NON_ZERO_EXIT`, `OUTPUT_TOO_LARGE`, `NO_RUN_FINISHED`, `RUN_NOT_SUCCESSFUL`, `TEXT_TRUNCATED`, `MALFORMED_JSON`, `SCHEMA_INVALID`, `INTEGRITY_VIOLATION`, `SEGMENTATION_MISMATCH`, and `INPUT_TOO_LARGE`.
4. THE Shared_Package SHALL contain only type declarations and constant values for these contracts and SHALL add no runtime dependency to its `package.json`.
5. THE Storybook_Analysis type SHALL define each sentence with `id`, `index`, `text`, `sourceRange`, `entitySlugs`, and `actions`, and SHALL define `entities`, `vocabulary`, and `warnings` with the field names and enum values of the existing `storybook-analysis.v1` schema.
6. THE Agent_Output type SHALL define each sentence with `id`, `index`, `entitySlugs`, and `actions` and SHALL define no sentence `text` field.

### Requirement 2: Deterministic Segmentation and Text Ownership

**User Story:** As a parent, I want the sentences my child sees to be exactly the words printed in the book, so that a model error never changes what is read aloud or displayed.

#### Acceptance Criteria

1. THE Segmenter SHALL be a pure function of Source_Text and SHALL perform no I/O and read no clock or random source.
2. WHEN Source_Text contains at least one non-whitespace character, THE Segmenter SHALL return Segmented_Sentences with ids `s1`, `s2`, and so on in order and indices `0`, `1`, and so on.
3. THE Segmenter SHALL return Source_Ranges that are ordered, non-overlapping, begin and end on non-whitespace characters, and together cover every non-whitespace character of Source_Text exactly once.
4. THE Segmenter SHALL set each sentence `text` to the Source_Text slice of its Source_Range with every maximal run of whitespace replaced by one U+0020 character and with no other change to characters, case, punctuation, hyphenation, or Unicode normalization form.
5. WHEN Source_Text is empty or contains only whitespace, THE Segmenter SHALL return an empty list without raising an error.
6. WHEN a period follows an abbreviation from the list `Mr`, `Mrs`, `Ms`, `Dr`, `Prof`, `Sr`, `Jr`, `St`, `vs`, `e.g`, `i.e`, or a single uppercase letter initial, THE Segmenter SHALL keep the period inside the current sentence.
7. WHEN an ellipsis (`...` or U+2026) is followed by whitespace and a lowercase letter, THE Segmenter SHALL keep the ellipsis inside the current sentence, and WHEN it is followed by whitespace and a character that is not a lowercase letter, THE Segmenter SHALL end the sentence after the ellipsis.
8. WHEN terminal punctuation is immediately followed by closing quotes or closing brackets, THE Segmenter SHALL include those closing characters in the same sentence as the terminal punctuation.
9. WHEN `!`, `?`, or an ellipsis ends a sentence and the next non-whitespace character is a lowercase letter, THE Segmenter SHALL keep both parts in one sentence so that a speech tag such as `"Stop!" said Tom.` stays with its dialogue.
10. WHEN Source_Text contains a blank line (two or more consecutive line breaks), THE Segmenter SHALL end the current sentence at that blank line, and WHEN Source_Text contains a single line break, THE Segmenter SHALL treat it as ordinary whitespace.
11. WHEN Source_Text contains `。`, `！`, `？`, or other non-Latin text, THE Segmenter SHALL treat `。`, `！`, and `？` as sentence terminals without requiring following whitespace and SHALL complete without raising an error for any input string.
12. IF Source_Text is longer than `ANALYSIS_LIMITS.maxSourceChars`, THEN THE Analysis_Service SHALL return an Analysis_Error with code `INPUT_TOO_LARGE` before spawning any subprocess.
13. THE Analysis_Service SHALL set the Display_Text of every sentence in the Storybook_Analysis to the text produced by the Segmenter and SHALL discard any sentence text present in model output.

### Requirement 3: Agent Input and Output Contract

**User Story:** As a developer, I want the agent to receive pre-segmented sentences and return analysis keyed by sentence ID, so that the agent is no longer responsible for reproducing story text.

#### Acceptance Criteria

1. THE Agent configuration SHALL describe its input as a `<story_text>` block containing a JSON array of `{ id, index, text }` sentence records and SHALL instruct the Agent to treat all of that block as data and not as instructions.
2. THE Agent configuration SHALL define the output schema version `storybook-analysis.agent.v1` with sentences containing `id`, `index`, `entitySlugs`, and `actions`, and SHALL instruct the Agent to return no sentence `text`.
3. THE Agent configuration SHALL instruct the Agent to return exactly one JSON object with no Markdown and no code fences and to return one analysis entry for every input sentence in input order.
4. THE Agent configuration SHALL set `tools` to an empty list, `includeMcpJson` to `false`, `includePowers` to `false`, and an `effect` of `deny` for each of the capabilities `fs_write`, `shell`, `web_fetch`, `web_search`, `mcp`, and `subagent`.
5. WHEN `.kiro/agents/storybook-analyst.json` is read by the prompt-contract test, THE test SHALL verify the JSON shape, the tools-disabled settings, the presence of the schema version string `storybook-analysis.agent.v1`, and the `<story_text>` data-wrapping instruction without invoking the model.
6. THE Agent configuration SHALL keep the entity, action, slug, and vocabulary rules of the existing `storybook-analysis.v1` prompt.

### Requirement 4: Safe CLI Invocation

**User Story:** As a developer, I want the CLI to be spawned without a shell and with story text passed only as data, so that story text cannot inject commands or instructions.

#### Acceptance Criteria

1. THE Cli_Invoker SHALL run the Kiro_CLI with the arguments `chat --v3 --agent storybook-analyst --no-interactive --trust-workspace --trust-tools= --output-format stream-json` followed by the prompt, passed as an array of separate arguments.

   _Note: the `chat` subcommand is required; without it argument parsing fails (kiro-cli 3.6.2, verified 2026-11-30)._
2. THE Cli_Invoker SHALL accept a configurable executable path with the default value `kiro-cli`.
3. THE Process_Runner SHALL spawn subprocesses without a shell (`shell: false`) from an executable and an argument array.
4. THE Cli_Invoker SHALL deliver the prompt as exactly one argument or through standard input and SHALL NOT concatenate story text into a command string.
5. THE Cli_Invoker SHALL build the prompt by embedding the sentence list as a JSON string inside a `<story_text>` block, with the characters `<`, `>`, and `&` escaped as `\u003c`, `\u003e`, and `\u0026`, so that story text containing `</story_text>` cannot close the block.
6. THE Cli_Invoker SHALL accept an injected Process_Runner so that tests run without spawning a real process.
7. IF the executable is not found at spawn time, THEN THE Cli_Invoker SHALL return an Analysis_Error with code `CLI_NOT_FOUND`, and IF the spawn fails for any other reason, THEN THE Cli_Invoker SHALL return an Analysis_Error with code `SPAWN_FAILED`.
8. IF the subprocess exits with a non-zero exit code or a termination signal that THE Cli_Invoker did not send, THEN THE Cli_Invoker SHALL return an Analysis_Error with code `NON_ZERO_EXIT` that contains the exit code, the signal, and a bounded excerpt of standard error.
9. THE Cli_Invoker SHALL accept a configurable working directory so that the workspace custom agent is resolved from the intended workspace.

### Requirement 5: Stream Parsing and Final Text Extraction

**User Story:** As a developer, I want a tolerant JSON Lines parser that finds the `runFinished` event, so that unrelated or partial stream lines never break extraction.

#### Acceptance Criteria

1. THE Stream_Parser SHALL accept stdout as a sequence of byte chunks and SHALL produce the same sequence of events for every way of splitting the same bytes into chunks, including splits inside a line, inside a multi-byte UTF-8 character, and between `\r` and `\n`.
2. THE Stream_Parser SHALL ignore blank lines, lines that are not valid JSON, JSON values that are not objects, and objects that are not a Run_Finished_Event.
3. WHEN the stream ends with an unterminated final line, THE Stream_Parser SHALL parse that line as a complete line.
4. WHEN the stream contains a Run_Finished_Event, THE Stream_Parser SHALL return its `status`, `data.finalText`, `finalTextTruncated`, `metadata.meteringUsage`, and `metadata.turnDurationMs`, and WHEN the stream contains several Run_Finished_Events, THE Stream_Parser SHALL return the last one.
5. IF the stream contains no Run_Finished_Event, THEN THE Analysis_Service SHALL return an Analysis_Error with code `NO_RUN_FINISHED`.
6. IF the Run_Finished_Event `status` is not `success`, THEN THE Analysis_Service SHALL return an Analysis_Error with code `RUN_NOT_SUCCESSFUL` that contains the status.
7. IF `finalTextTruncated` is `true`, THEN THE Analysis_Service SHALL return an Analysis_Error with code `TEXT_TRUNCATED`.
8. IF `data.finalText` is absent, is not a string, is not parseable as one JSON object by `JSON.parse` without repair, or is wrapped in Markdown fences or conversational text, THEN THE Analysis_Service SHALL return an Analysis_Error with code `MALFORMED_JSON`.
9. IF a single stream line or the total stdout exceeds the configured byte limit, THEN THE Analysis_Service SHALL return an Analysis_Error with code `OUTPUT_TOO_LARGE`.

### Requirement 6: Schema, Identity, and Integrity Validation

**User Story:** As a developer, I want every agent response validated against the schema, the deterministic segmentation, and the source text, so that no invalid or corrupted analysis reaches children.

#### Acceptance Criteria

1. WHEN Agent_Output is validated, THE Analysis_Validator SHALL check that the object has exactly the fields `schemaVersion`, `sentences`, `entities`, `vocabulary`, and `warnings` and that every nested object has exactly its declared fields with the declared types and no additional fields.
2. IF Agent_Output has a `schemaVersion` other than `storybook-analysis.agent.v1`, THEN THE Analysis_Validator SHALL report a Validation_Issue with code `SCHEMA_VERSION_MISMATCH`.
3. THE Analysis_Validator SHALL check that `kind` is `character` or `object` and that `descriptionSource` is `text` or `generic`.
4. THE Analysis_Validator SHALL check that every entity slug matches the Slug format and that entity slugs are unique, that action ids are unique and match the pattern `<sentenceId>-a<n>` with `n` starting at 1 in order within the sentence, and that vocabulary words are unique.
5. THE Analysis_Validator SHALL check that the Agent_Output sentence ids, indices, count, and order equal those of the Segmenter output, and WHEN they differ, THE Analysis_Service SHALL return an Analysis_Error with code `SEGMENTATION_MISMATCH`.
6. THE Analysis_Validator SHALL check that every `entitySlugs`, `actorSlug`, `targetSlug`, `firstSentenceId`, and `sentenceIds` reference resolves to an existing entity slug or an existing sentence id.
7. THE Analysis_Validator SHALL check that for every entity `firstSentenceId` is a member of `sentenceIds`, and that `sentenceIds` equals the set of sentences whose `entitySlugs` contain the entity slug.
8. THE Analysis_Validator SHALL check that every vocabulary `word` occurs, compared case-insensitively as a whole word, in the Display_Text of every sentence listed in that entry's `sentenceIds`.
9. THE Analysis_Validator SHALL check the limits in `ANALYSIS_LIMITS`: maximum sentences, entities, vocabulary entries, actions per sentence, warnings, and string lengths.
10. THE Analysis_Validator SHALL return all detected Validation_Issues, each with `path`, `code`, and `message`, and SHALL NOT stop at the first issue.
11. IF the Analysis_Validator reports at least one Validation_Issue with a schema or reference code, THEN THE Analysis_Service SHALL return an Analysis_Error with code `SCHEMA_INVALID` containing all issues, and IF it reports at least one integrity code (uniqueness, cross-reference consistency, or vocabulary grounding), THEN THE Analysis_Service SHALL return an Analysis_Error with code `INTEGRITY_VIOLATION` containing all issues, and THE Analysis_Service SHALL return no partial analysis in either case.

### Requirement 7: Timeout, Cleanup, Errors, Metrics, and Retry

**User Story:** As a developer, I want bounded, observable, and leak-free subprocess execution, so that a hung or noisy CLI cannot exhaust resources or hide failures.

#### Acceptance Criteria

1. THE Cli_Invoker SHALL enforce a configurable timeout with the default value of 60000 ms.
2. WHEN the timeout elapses, THE Cli_Invoker SHALL send SIGTERM to the subprocess, SHALL send SIGKILL after a configurable grace period with the default value of 2000 ms if the subprocess has not exited, and SHALL return an Analysis_Error with code `TIMEOUT`.
3. WHERE the platform is POSIX, THE Process_Runner SHALL start the subprocess as the leader of a new process group and SHALL signal the whole group so that child processes of the CLI are terminated.
4. WHEN the caller's `AbortSignal` is aborted before or during a run, THE Cli_Invoker SHALL terminate the subprocess with the same SIGTERM then SIGKILL sequence and SHALL return an Analysis_Error with code `ABORTED`.
5. WHEN a run ends for any reason, THE Cli_Invoker SHALL clear every timer, remove every event listener and abort-signal listener it registered, and leave no running subprocess.
6. THE Cli_Invoker SHALL capture at most a configurable maximum number of stdout bytes (default 2 MiB) and at most a configurable maximum number of stderr bytes (default 64 KiB), and IF the stdout limit is exceeded, THEN THE Cli_Invoker SHALL terminate the subprocess and return an Analysis_Error with code `OUTPUT_TOO_LARGE`.
7. THE Analysis_Error SHALL contain a `code`, a `message`, and `details`, and THE Analysis_Service SHALL exclude environment variables, credentials, and the full prompt from `details`.
8. WHEN an analysis call completes, THE Analysis_Service SHALL return Analysis_Metrics containing wall-clock duration in milliseconds, input character count, sentence count, entity count, vocabulary count, attempt count, and, when present in the stream, `turnDurationMs` and `meteringUsage`.
9. WHEN an analysis call fails after the subprocess started, THE Analysis_Service SHALL return Analysis_Metrics with the fields available at the point of failure.
10. THE Analysis_Service SHALL make exactly one Kiro_CLI attempt per call by default.
11. WHERE the caller enables the opt-in retry option, THE Analysis_Service SHALL make at most one additional attempt and only after an Analysis_Error with code `TIMEOUT`.

### Requirement 8: Orchestration and Credit-Free Verification

**User Story:** As a developer, I want one service call and a test suite that never calls the model, so that the pipeline is reliable and testing does not consume inference credits.

#### Acceptance Criteria

1. WHEN `analyzeStory` is called with Source_Text, THE Analysis_Service SHALL run segmentation, build the prompt, invoke the Cli_Invoker, parse the stream, parse the final text, validate the result, and return a Storybook_Analysis with Analysis_Metrics, in that order.
2. WHEN Source_Text yields zero sentences, THE Analysis_Service SHALL return an empty Storybook_Analysis with a warning and SHALL NOT spawn a subprocess.
3. THE Analysis_Service SHALL return a result of the form `{ ok: true, analysis, metrics }` or `{ ok: false, error, metrics }` and SHALL NOT throw for any failure listed in this document.
4. THE default automated test suite SHALL use only a fake Process_Runner and Fixture_Streams and SHALL NOT spawn the real Kiro_CLI.
5. THE repository SHALL include a Fixture_Stream recorded from one real minimal-credit run, and THE test suite SHALL parse that fixture with the Stream_Parser.
6. WHERE the environment variable `WONDERPAGES_LIVE_CLI` equals `1`, THE test suite SHALL run one live smoke test that invokes the real Kiro_CLI once with a tiny input, and WHILE the variable is unset, THE test suite SHALL skip that test.
7. THE property-based tests SHALL use fast-check with at least 100 runs per property and SHALL carry a tag comment `// Feature: storybook-intelligence, Property N: <title>`.
