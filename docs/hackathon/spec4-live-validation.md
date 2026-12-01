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

Note: `report.json` marks requirements as `reused: false` even when reused in this Crew run; the package builder does not set the flag. This was not changed.

## E. Revocation

`approve --revoke` for Meshy and ElevenLabs, and both budgets set back to 0, for `farm-fixture`. `farm-crew-probe` never had approvals.

## Verification after code changes

- `npx tsc --noEmit -p services/backend/tsconfig.json`: clean.
- Backend vitest: 5 files, 84 tests passed.
- No test was added for the two `meshyMcp.ts` fixes: the module needs the real Meshy MCP server and the fakes used by the step tests sit above it.

## What is verified and what is not

Verified live: user-level agent install and validation; unattended Crew runs with no approval asks; conductor dispatch of `storybook-analyst`, `scene-architect` and `asset-generator` workers; `submit_analysis` and `submit_plan` reading worker replies from Crew sessions; `APPROVAL_REQUIRED` skip with no provider call; Direct_Mode paid generation of 5 GLBs and 1 mp3 within budget; resume without resubmission; full cache reuse in Crew_Mode with zero provider calls.

Not verified: a Crew `asset-generator` or `sound-designer` worker completing a paid generation (paid steps ran only in Direct_Mode); the sound-designer worker under Crew at all; the planner re-dispatch added to the seed; Crew runs where the conductor is steered to dispatch all 6 items.
