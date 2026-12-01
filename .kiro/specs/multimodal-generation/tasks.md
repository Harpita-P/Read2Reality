# Implementation Plan: multimodal-generation

## Overview

Turn a validated `ScenePlan` into a cached, validated Experience_Package using four Kiro custom agents coordinated by Kiro Crew, with a Direct_Mode fallback for anything Crew cannot do yet. Existing analysis and planning services are reused unchanged. No paid call is made without explicit approval. Tests use fakes only; no property-based generators.

## Tasks

- [x] 1. Investigate Crew integration and record decisions
  - Run credit-free checks: `kirocrew --help`, gateway status, run-record and work-ledger inspection, `kirocrew agent validate`
  - With explicit approval, run one minimal headless run per open question (custom agent as worker, per-run approval without the dashboard, programmatic work items with dependencies, artifact handoff, MCP inheritance, credit limits)
  - Write the verified answers and the chosen approach (Crew_Mode vs Direct_Mode per step) into design.md
  - _Requirements: 1.1, 1.2, 1.3_

- [x] 2. Add generation contracts
  - Create `packages/shared/src/generation.ts` (types only) with `LedgerEntry`, `GenerationBudget`, `GeneratedAssetManifest`, `SoundManifest`, `RunReport`, `ExperiencePackage`; re-export from the shared index
  - Add a type-level check that `GeneratedAssetManifest` is assignable to `AssetManifest`
  - _Requirements: 2.1, 2.2_

- [x] 3. Implement the Generation_Ledger, cache and artifact validators
  - In `services/backend/src/generation/`, implement requirement keys, the file-based ledger with atomic writes, the per-requirement action decision (reuse, resume, generate, retry, skip) and the SHA-256 cache
  - Implement GLB and audio validation; gitignore `.generation/` and `experiences/`
  - Unit tests: ledger decisions and retry limit, cache hash reuse, GLB checks against the kitten GLB and small bad files, audio header checks
  - _Requirements: 5.1, 5.2, 5.3, 6.1, 6.2, 6.3, 6.4_

- [x] 4. Create the Asset Generator
  - Implement `scripts/generation/step.mjs asset <requirementKey>`: the TypeScript step that, under the ledger lock and Budget reservation, calls the official Meshy MCP server as an MCP client (paid tools only here), records task ids, resumes recorded tasks, downloads and validates the GLB, and writes a result file
  - Expose the step as the `asset` tool of the local stdio MCP server `wonderpages-generation` (roles conductor/asset/sound), and generate the user-level `asset-generator` spec (Crew ignores permissions on workspace agents) that pre-allows only that tool and `work_report`; Crew's read-only bash allowlist rules out shell rules, and agents never get paid Meshy tools
  - Tests with a fake MCP client: success, resume without resubmission, over-Budget skip, `ambiguous` not retried, malformed result; agent spec contract test
  - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7_

- [x] 5. Create the Sound Designer
  - Implement `elevenLabsClient.ts` with a `.env` key loader that never logs the key
  - Expose `runSoundStep` as the `sound` tool of `wonderpages-generation` and generate the user-level `sound-designer` spec from its template (same pattern as the asset generator)
  - Tests with a fake `fetch`: success, provider error, missing key, key absent from errors and logs; one-sound-per-page warning
  - _Requirements: 4.1, 4.2, 4.3, 4.4_

- [x] 6. Implement the Crew adapter
  - `crewAdapter.ts` on the existing `NodeProcessRunner`: verified headless command, timeout, output caps, JSON result parsing, `APPROVAL_REQUIRED` for exit code 3, `CREW_UNAVAILABLE`, Kiro credit Budget, concurrency capped at 2, no blanket approval
  - Work-item creation with dependencies (analysis, planning, one item per requirement, packaging), as far as task 1 verified
  - Tests with `FakeProcessRunner`
  - _Requirements: 7.1, 7.2, 7.3, 7.4, 7.5, 7.6_

- [x] 7. Implement the pipeline and Experience_Package
  - `generateExperience` in Direct_Mode and Crew_Mode with shared ledger, validators and packaging; writes plan, manifests, files and run report
  - Integration test in Direct_Mode with fake agents and providers using `farm-scene-plan.json`; check that `toSceneGraph` resolves every sentence without missing-manifest warnings
  - _Requirements: 6.2, 6.3, 7.5, 8.1, 8.2, 8.3_

- [x] 8. Checkpoint - Ensure all tests pass
  - Run the full test suite, `tsc --build`, the three test typechecks and the xr-runtime production build. Ask the user if questions arise.

- [x] 9. Live validation (approved calls only)
  - With approval, run Direct_Mode on the live `farm-scene-plan.json` (5 Meshy assets, about 150 Meshy credits at 20 preview + 10 refine each; 1 ElevenLabs sound); record task ids, costs, durations and validation results
  - With approval, run the four-agent workflow in Crew_Mode (or the verified part of it); record worker results, key transcript evidence and credits
  - Check the evidence contains no keys, absolute paths or session ids
  - _Requirements: 9.1, 9.2, 9.3, 9.4_

- [-] 10. Update documentation and the Kiro usage log
  - README and steering: generation pipeline, agents, modes, Budget and secrets handling
  - Usage log: Crew, MCP and CLI evidence from tasks 1 and 9
  - _Requirements: 9.1, 9.2_

## Notes

- Tasks 1 and 9 include paid or credit-consuming calls and require explicit user approval before each call or batch.
- Generated assets and sounds stay in gitignored folders until redistribution rights are checked.
- Concurrency is capped at two agents on this Mac.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1", "2"] },
    { "id": 1, "tasks": ["3"] },
    { "id": 2, "tasks": ["4", "5", "6"] },
    { "id": 3, "tasks": ["7"] },
    { "id": 4, "tasks": ["8"] },
    { "id": 5, "tasks": ["9"] },
    { "id": 6, "tasks": ["10"] }
  ]
}
```
