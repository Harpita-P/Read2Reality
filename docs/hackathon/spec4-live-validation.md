# Spec 4 live validation (multimodal-generation, task 9)

Date: 2026-12-01. Kiro Crew 0.14.0, kiro-cli 3.6.2. The farm page is used only as a test fixture (`packages/generation-engine/test/fixtures/live-pipeline/`). Generated files stay in the gitignored `.generation/` and `experiences/` folders. No key, absolute home path or Crew session id appears here; Crew sessions are called worker-N or conductor-N.

## Approvals and limits used

- Kiro inference for Crew runs: approved, each run capped with `--kiro-budget 15`.
- Meshy: budget 160 credits, 5 assets. ElevenLabs: budget 1 sound (`rooster-crow`, 2 s).
- Concurrency 2. Approvals were switched on only for step C (and left on during D), then revoked and the budgets reset to 0.

## A. Agent install

- `npm run generation -- install-agents` wrote `wonderpages-conductor`, `asset-generator` and `sound-designer` into the user agents folder.
- `kirocrew agent validate`: 17 specs checked, 0 problems.

## B. Crew run with paid approvals off (book `farm-crew-probe`)

Run.json: approvals false, Meshy 0, sounds 0, Kiro budget 15. Exit codes were 0 on every run; no approval ask (exit 3) occurred, so no agent template needed a permission change.

| Run | Exit | Status | Kiro credits | What happened |
|---|---|---|---|---|
| B1 | 0 | DONE | 1.4494 | conductor-1 recorded the goal and dispatched `storybook-analyst` (worker-1). The worker replied, but nothing woke the conductor, so it ended its turn and the run finished with no analysis recorded. |
| B2 | 0 | DONE | 4.3812 | Seed fixed (below). conductor-2 dispatched `storybook-analyst`, waited, `submit_analysis` ok (3 sentences, 5 entities, 10 vocabulary words), item accepted. It then dispatched `scene-architect` (worker-3); `submit_plan` failed with SCHEMA_INVALID (6 activities had `grounding` as `{"kind":"sentence"}`, which is not in the enum). The conductor closed the item failed and called `package_page`, which returned MISSING_PLAN. |
| B3 | 0 | DONE | 4.7948 | Analysis was already recorded, so only planning ran. `scene-architect` (worker-4) produced a plan that `submit_plan` accepted (3 sentences, 6 activities, 6 generated requirements); accept_eval passed. The conductor dispatched `asset-generator` workers for `hen-model` and `nest-model` (2 at once, the cap). Both steps returned `skipped / APPROVAL_REQUIRED` ("Paid Meshy generation is not approved in run.json"), with zero provider calls, attempts 0, and no task ids. The conductor closed both items abandoned and chose not to dispatch the other 4 requirements. `package_page` built an incomplete package (`complete: false`) with warnings. |

Kiro credits for B: 10.63. Asks: none.

Observed limitations of B:
- The conductor did not dispatch the remaining 4 requirements (3 assets, 1 sound) once the first two were blocked, so the `sound-designer` worker path was not exercised under Crew with approvals off. In step C it ran through the Direct_Mode step.
- In B3 the conductor reported that it altered one field of the planning seed (the entity slugs for the word "flew") instead of passing it unchanged. The plan was still validated by `submit_plan`, which is the authority, but the seed rule "exactly" is not enforced.
- Crew's model output is not deterministic: B2's planner reply failed schema validation, B3's passed.

Defects found and fixed in B (`services/backend/src/generation/crew.ts`, `conductorSeed`):
1. `storybook-analyst` and `scene-architect` are workspace agents without the work-ledger report tool, so no wake arrives when they finish. The seed now tells the conductor to wait (`kirocrew-core wait`), poll `session_status` and then submit. B2 and B3 confirm this works.
2. The seed now lets the conductor re-dispatch the planner exactly once with the validation issues appended when `submit_plan` rejects the reply. This was written after B2 and was not exercised by a failing reply in B3 (the plan passed first time), so it is untested live.

## C. Direct_Mode paid run (book `farm-fixture`, page `page-1`)

Setup: story text from the fixture meta, `farm-analysis.json` and `farm-scene-plan.json` copied into the page folder, so no analysis or planning call was made (Kiro credits 0). Meshy balance before: 1070. After: 920 (difference 150).

Two live defects interrupted the run. Both were in `meshyMcp.ts`, and in both cases the provider tasks already submitted were resumed from the ledger, with no resubmission:
1. `meshy_get_task_status` with a wait returns an `isError` result whose text starts with "# Still Running" when its own wait limit (about 80 s) ends. The client treated it as a failure and the run aborted with INTERNAL after 2 previews were submitted. Fix: that result maps to `IN_PROGRESS`.
2. `meshy_download_model` rejects the `response_format` argument. The run aborted after 2 refines had succeeded. Fix: the argument is omitted for that tool.

| Run | Duration | Outcome |
|---|---|---|
| C1 | 89 s | Aborted (defect 1). 2 previews submitted. |
| C2 | 107 s | Resumed. 2 refines submitted, then aborted (defect 2). |
| C3 | 484 s | Resumed. All 6 requirements succeeded, package complete. |

Results (ledger attempts 1 each, no retries, no `ambiguous` entries):

| Requirement | Preview task | Refine task | Meshy credits | Validated size |
|---|---|---|---|---|
| hen | 01a2323c-0b2a-7311-913b-5968a7e685b3 | 01a2323e-d03f-7132-9eb6-0d66e5b2fddd | 30 (20 + 10) | 13,455,004 B |
| nest | 01a2323c-0b2b-72dd-ab1d-613a8ab5a6a7 | 01a2323e-d045-77e1-95a5-8128343450ff | 30 | 37,079,360 B |
| rooster | 01a23240-bccd-767c-86f7-2b08e1c8913d | 01a23242-53f1-7311-b7f7-ce5eacd0f4d1 | 30 | 31,168,756 B |
| bat | 01a23240-fbb2-7055-aed5-7a44886c71e5 | 01a23242-92a4-71d6-b729-9dfe4aac0522 | 30 | 11,007,084 B |
| barn | 01a23243-f648-7663-b14c-069e53a3ad03 | 01a23246-011d-7314-9770-1b2285a45676 | 30 | 23,615,656 B |
| sound `rooster-crow` (ElevenLabs) | n/a | n/a | 1 sound (20 provider characters) | 33,061 B mp3, declared 2 s |

- Every step reported "Generated and validated", meaning GLB validation (assets) and audio header validation (sound) passed. Per-asset generation times were not recorded; only the whole-run durations above.
- Package: `asset-manifest.json`, `sound-manifest.json`, `scene-plan.json`, `experience.json`, `report.json`, 5 GLBs, 1 mp3. The Direct_Mode report: 150 Meshy credits, 1 sound, 0 Kiro credits, 0 warnings, 483,184 ms (the C3 slice).
- ElevenLabs key loaded from `.env` by the code; no MISSING_CREDENTIAL.
- Budget totals in the ledger: Meshy spent 150 of 160, sounds 1 of 1.

## D. Crew run reusing the cache (book `farm-fixture`)

Approvals on, Kiro budget 15. Exit 0, status DONE, Kiro credits 0.9161, asks none, `complete: true`. The conductor ran `page_overview` (analysis, plan and all 6 requirements cached), recorded the goal, dispatched no items and called `package_page`. The ledger before and after the run is identical on status, attempts, task ids and cost, and the Meshy balance stayed at 920. The package report shows `mode: crew`.

Note: `report.json` marks requirements as `reused: false` even when reused in this Crew run; the package builder does not set the flag. This was fixed in the cleanup run below (section F).

## E. Revocation

`approve --revoke` for Meshy and ElevenLabs, and both budgets set back to 0, for `farm-fixture`. `farm-crew-probe` never had approvals.

## Verification after code changes

- `npx tsc --noEmit -p services/backend/tsconfig.json`: clean.
- Backend vitest: 5 files, 84 tests passed.
- No test was added for the two `meshyMcp.ts` fixes: the module needs the real Meshy MCP server and the fakes used by the step tests sit above it.

## What is verified and what is not

Verified live: user-level agent install and validation; unattended Crew runs with no approval asks; conductor dispatch of `storybook-analyst`, `scene-architect` and `asset-generator` workers; `submit_analysis` and `submit_plan` reading worker replies from Crew sessions; `APPROVAL_REQUIRED` skip with no provider call; Direct_Mode paid generation of 5 GLBs and 1 mp3 within budget; resume without resubmission; full cache reuse in Crew_Mode with zero provider calls.

Not verified: a Crew `asset-generator` or `sound-designer` worker completing a paid generation (paid steps ran only in Direct_Mode); the sound-designer worker under Crew at all; the planner re-dispatch added to the seed; Crew runs where the conductor is steered to dispatch all 6 items.

## F. Integration cleanup run (Task 9)

Scope: the six defects and gaps left by B and D. Kiro inference approved with `--kiro-budget 20` per run as a runaway guard (none came near it). No paid Meshy or ElevenLabs submission was made: `run.json` for `farm-fixture` kept both approvals false and both budgets 0, and Meshy balance was not queried (no balance route was used), so the evidence of zero spend is the ledger: the 6 original entries are unchanged in status, attempts, provider task ids, cost and file, the total of 10 task ids is the same as before, and the 3 entries added by the new plan have attempts 0 and no task ids.

### F1. Changes (generic, driven by the ScenePlan)

| # | Change | Where |
|---|---|---|
| 1 | New conductor tool `requirement_queue`: every generated requirement of the plan with its agent (`asset-generator` or `sound-designer`), title, result path and whether a terminal step result from this run exists (succeeded, reused, skipped, failed, ambiguous). `package_page` refuses with `REQUIREMENTS_PENDING` (listing the missing ones) until all are terminal. The seed requires one item per requirement, cached or not, and says skipped results are terminal outcomes, not a reason to stop. | `completion.ts`, `mcpServer.ts`, `crew.ts`, conductor overlay |
| 2 | `analysis_seed` and `planning_seed` return the exact dispatch text (budget line included). `submit_analysis` and `submit_plan` read the user message the worker actually received from the Crew transcript, remove Crew's `[sent by session ... via session_send]` envelope and the budget line, and require a byte-for-byte match with the deterministic seed (sha256 reported). Any difference is `SEED_MISMATCH` with both digests and the first differing offset, and nothing is recorded. | `crewSessions.ts`, `submit.ts` |
| 4 | `report.json` marks a requirement `reused: true` when it had already succeeded before the run began, `false` when it was generated or skipped in the run. | `packaging.ts` |
| 5 | `meshyMcp.ts` split into `connectMeshy` (spawns the server) and `meshyFromClient` (takes any client with `callTool`/`close`), so a fake client can test the two earlier live fixes. | `meshyMcp.ts` |
| 6 | Planner retry made deterministic: `planning_seed` returns the same seed with the validator's issues appended after a rejection; `submit_plan` returns `attempt` and `retryAllowed` on failure; after the second rejection `planning_seed` and `submit_plan` return `PLAN_ATTEMPTS_EXHAUSTED`. Replies that are merely not ready (no reply yet, wrong agent) do not use an attempt. | `attempts.ts`, `submit.ts` |
| live | Run marker: the CLI writes `run-<page>.json` (the run's start time) before launching Crew, and the conductor tools count only step results newer than it. See the defect below. | `page.ts`, `pipeline.ts`, `mcpServer.ts` |

New tests: `guards.test.ts` (seed match, retry flow, queue, completion check, run marker; 17 tests) and `meshyMcp.test.ts` (5 tests); `crew.test.ts` and `pipeline.test.ts` extended (seed text, `reused` true/false, run marker). Backend vitest: 7 files, 106 tests passed. `npx tsc --noEmit -p services/backend/tsconfig.json` and `npm --workspace=services/backend run typecheck:test`: clean.

### F2. Live runs (book `farm-fixture`, all with approvals false and budgets 0)

Setup: `.generation/farm-fixture/` and `experiences/farm-fixture/` were copied to a gitignored backup folder first. Run E used a new page id (`page-e2e`) on the same book, with the fixture's story text, so analysis and planning ran live and the existing `page-1` files were not overwritten. Agent specs were reinstalled (`install-agents`) for the new conductor tool.

| Run | Page | Exit | Status | Kiro credits | Asks |
|---|---|---|---|---|---|
| E | page-e2e | 0 | DONE | 9.1862 | none |
| F | page-1 | 0 | DONE | 3.9527 | none |
| F2 | page-1 (after fix) | 0 | DONE | 4.5638 | none |

Total Kiro credits: 17.7027.

**Run E (conductor-1, workers 1-8).** Agents dispatched: `storybook-analyst` 1, `scene-architect` 1, `asset-generator` 5, `sound-designer` 1.
- `submit_analysis` accepted (3 sentences, 5 entities, 10 vocabulary words) with the seed verified exact.
- `submit_plan` accepted on the first attempt (3 sentences, 6 activities, 6 generated requirements) with the seed verified exact. No retry occurred.
- `requirement_queue` listed 6 entries, all pending, then (after the items closed) 6 terminal. One item per requirement was dispatched, including the sound.
- Outcomes: `hen-model` reused, `bat-model` reused, `barn-model` reused; `nest-model`, `rooster-model` and sound `rooster-crow` skipped with `APPROVAL_REQUIRED`, zero provider calls. These three differ from the fixture because the live plan's prompts differ, so their cache keys are new. The `sound-designer` worker ran and returned its terminal result (skipped).
- `package_page` ran only after the queue was complete and built an incomplete package (`complete: false`, 3 missing-entry warnings) as expected. `hen`, `bat`, `barn` report `reused: true`.

**Run F (conductor-2, workers 9-11): defect found.** On `page-1`, where all 6 requirements are cached, the conductor dispatched only 3 items (nest, rooster, rooster-crow). The first `requirement_queue` already showed hen, bat and barn as reused, because the conductor tool server was still the process started for run E, and its start time (used as the run start) was before E's step results. Crew keeps MCP server processes alive across runs. The run itself still ended correctly (`complete: true`), but the per-run guarantee was wrong. Fix: the run start now comes from a marker the CLI writes before each run, and the planner attempt counter resets when the marker changes. The three old server processes were stopped so the new code loaded.

**Run F2 (conductor-3, workers 12-17), after the fix.** Agents dispatched: `asset-generator` 5, `sound-designer` 1 (analysis and plan already existed). Every worker called its guarded step once and reported done. All 6 outcomes were reused from the cache, including `sound-designer` for `rooster-crow`, which returned the cached mp3 without any ElevenLabs call. `package_page` returned `complete: true`; `report.json` shows all 6 requirements `succeeded` with `reused: true`, 0 warnings, `mode: crew`.

### F3. Preservation checks

- The 11 files under `cache/` (5 GLB, 5 base-colour PNG, 1 mp3) have identical sha256 before and after.
- Original ledger entries identical in status, attempts, task ids, cost and file; 3 new entries (`nest-model`, `rooster-model`, `rooster-crow` of the E plan) are `skipped / APPROVAL_REQUIRED`, attempts 0.
- The rebuilt `experiences/farm-fixture/page-1` has GLBs, mp3 and both manifests identical to the backup. `farm-crew-probe` was not touched.
- Step result files in `results/` are rewritten by every step (updated timestamps, `reused: true`); this is how the worker handoff works, and the backup holds the earlier copies.

### F4. Verified and unresolved

Verified live:
- The conductor now processes every requirement, including `sound-designer`, with one item each (E and F2).
- `submit_analysis` and `submit_plan` verified the exact received seed against Crew's real transcript format (envelope plus budget line) in E.
- The sound-designer worker under Crew returns a terminal result: skipped (E) and reused from cache (F2), with no spend.
- `report.json` `reused` flag in a Crew run (E and F2).
- `package_page` gating and the run marker, after the F defect.

Verified by unit tests only:
- Seed mismatch rejection (conductor altering any character), the planner retry (rejection, one re-dispatch with issues appended, acceptance), and the stop after the second rejection (`PLAN_ATTEMPTS_EXHAUSTED`). No live planner reply was rejected in E, so the retry loop was not exercised live.
- The `# Still Running` mapping to `IN_PROGRESS` and the `meshy_download_model` call without `response_format`, against a fake client.

Still unresolved:
- A Crew `asset-generator` or `sound-designer` worker completing a paid generation (all paid generation was Direct_Mode, in section C). Under Crew, only reuse and skipped outcomes were seen.
- The conductor model closes skipped items as abandoned/blocked; the tool-side guard does not depend on that, but a differently worded close was not tried.
- Crew's conductor seed relies on the model to dispatch the entries the queue lists; `package_page` refusal is the backstop, and the package is built by the CLI after the run regardless. A run where the conductor ignores the queue would end with `complete` decided by the cache only.
- `kirocrew` reuses MCP server processes between runs: after changing the generation code, stop the old `generation.mjs mcp` processes (or the next run uses the old code).
