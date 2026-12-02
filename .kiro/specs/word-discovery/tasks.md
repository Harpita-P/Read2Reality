# Implementation Plan: Word Discovery

## Overview

Five grouped tasks: contracts and planning, generation integration, runtime, live farm planning with a paid-generation checkpoint, and headset validation with release. At most two tasks run in parallel.

## Tasks

- [x] 1. Contracts, analyst and architect, validators and compiler
  - [x] 1.1 Add the shared types (`AnalysisDiscovery`, `DiscoveryFact`, `DiscoveryIntent`, `DiscoveryEntity`, `DiscoveryEvent`, `ExperiencePackage.discoveries`), `DISCOVERY_CONFIG` and issue codes in `packages/shared`; extend the analysis validator, `analyzeStory` and `.kiro/agents/storybook-analyst.json` with a discovery mode and the form and phrasing rules (3 distinct facts, 12 words, overlap, hedging, banned terms, entity exists)
    - Document in the agent prompt and README that facts are model-generated and not externally verified
    - _Requirements: 4.1, 4.2, 4.3, 4.4, 4.5, 4.6, 4.7, 8.1_
  - [x] 1.2 Extend the planning contracts, validator, compiler and `.kiro/agents/scene-architect.json` with `discoveries`, `discoveryEntities` and a discovery mode that receives the compiled plan; dedup identical visuals, reuse story assets, keep entities out of scene configurations, `relevance`, `toSceneGraph` and activities, and export from `browser.ts`
    - _Requirements: 5.1, 5.2, 5.3, 5.4, 5.5, 5.6_
  - [x]* 1.3 Write essential unit tests: each validator rule, backward compatibility without discoveries, visual dedup
    - _Requirements: 4.5, 4.6, 5.3, 5.5_
  - [x]* 1.4 Write the property test
    - **Property 1: Discoveries never change story output**
    - **Validates: Requirements 5.3, 5.4, 5.5, 7.2**

- [x] 2. Generation integration and enrichment
  - [x] 2.1 Extend `requirementsFromPlan`, the ledger, `packaging.ts`, `direct.ts`, `crew.ts` (conductor seed) and `mcpServer.ts` (`requirement_queue`) so discovery assets and sounds use the existing keys, cache, dedup, budget and approvals and appear as discovery manifest entries in the ExperiencePackage; extend `validateExperiencePackage` for optional discovery data
    - _Requirements: 6.1, 6.2, 6.3, 6.4, 6.5_
  - [x] 2.2 Add the `plan-discoveries --book --page` CLI and `page.ts` helpers: analyst discovery mode, architect discovery mode, merge, recompile, byte-identical story check, and the cost report (new, reused, procedural, 30 credits per generated asset, sound count) with no paid call
    - _Requirements: 7.1, 7.2, 7.3, 7.4_
  - [x] 2.3 Add composable procedural primitives (crescent, star, egg, stem and leaf, twig, arch, composition with `+`) to `proceduralFactory.ts` with a neutral fallback for unknown shapes
    - _Requirements: 5.2_
  - [x]* 2.4 Write essential unit tests for discovery requirements and keys, and the enrichment merge
    - _Requirements: 6.1, 6.2, 7.2_

- [x] 3. Runtime Discovery experience
  - [x] 3.1 Implement `ExploreLabel` (word and Explore pill following the grabbed or poked object) and `DiscoveryView` (title, centre model with `fitToHeight`, a curved carousel of three pastel cards (model and fact per card; swipe and arrow controls; one foreground fact object; stationary centre model), entrances, highlight on touch, Back to Story, reach-box clamping, per-slot graceful degradation)
    - _Requirements: 1.1, 1.2, 1.3, 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 2.7_
  - [x] 3.2 Implement `DiscoveryController`: enter and exit, `director.suspend()` and `resume()`, speech judging pause, mic stop and restore, hide and restore reading entities and controls, cleanup, `DiscoveryEvent` storage and `window.__wonderpages.discovery`; wire it in `startExperience.ts` and keep old packages working
    - _Requirements: 1.4, 3.1, 3.2, 3.3, 3.4, 8.2_

- [x] 4. Live farm discovery planning and paid generation
  - [x] 4.1 Run `plan-discoveries` on the farm page with Kiro inference, ensure a complete BAT discovery (3 facts, 3 visuals), then STOP and report the proposed new requirements, reuse and procedural choices and estimated credits; do not call Meshy or ElevenLabs
    - _Requirements: 9.1, 9.2_
  - [x] 4.2 After user approval only: approve the run.json budget, generate the new requirements, repackage with cached story assets, then run typecheck and build; leave the five farm models and the rooster sound untouched
    - _Requirements: 6.5, 9.3_

- [x] 5. Headset validation and release
  - [x] 5.1 STOP and ask the user to validate on the Quest 3S: Explore label on grab, the BAT Discovery, highlights, Back to Story, restored reading and mic state, plus an old package without discoveries
    - _Requirements: 1.1, 2.2, 3.2, 3.4_
  - [x] 5.2 After user confirmation: add the README Spec 7B section, update the `docs/hackathon/` usage log, run the full regression suite once, then commit and push
    - _Requirements: 4.7_

- [x] 6. Read Aloud narration and interaction performance (addendum, implemented directly)
  - [x] 6.1 Narration requirement kind, key, config, separate approval and character budget, `plan-narration` CLI, `generate_narration` step and tool, Direct and Crew integration, packaging
  - [x] 6.2 Runtime `NarrationController`: playback, progressive word highlighting, mic suspend and restore, mutual stop with Listen sounds, "Your turn" mic label, `window.__wonderpages.narration`
  - [x] 6.3 Performance fixes: grab handles ignore touch pointers, single transform write in Discovery, SentencePanel highlight quads, BVH skipped for high-poly models, cached follow bounds, `?perf=1` logger
  - [x] 6.4 Spelling prompt fix: "Can you spell this word?" is always shown and the target word is never revealed
## Notes

- Tasks marked with `*` are optional.
- Tasks 4.2 and 5.2 run only after the user confirms at the preceding stop.
- No new agents, no runtime AI calls, no regeneration of the farm models or rooster sound.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "2.3"] },
    { "id": 1, "tasks": ["1.2"] },
    { "id": 2, "tasks": ["1.3", "1.4"] },
    { "id": 3, "tasks": ["2.1"] },
    { "id": 4, "tasks": ["2.2", "3.1"] },
    { "id": 5, "tasks": ["2.4", "3.2"] },
    { "id": 6, "tasks": ["4.1"] },
    { "id": 7, "tasks": ["4.2"] },
    { "id": 8, "tasks": ["5.1"] },
    { "id": 9, "tasks": ["5.2"] }
  ]
}
```
