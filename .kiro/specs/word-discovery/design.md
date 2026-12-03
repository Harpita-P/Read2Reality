# Design Document: Word Discovery

## Overview

Word Discovery adds optional `discoveries` to the analysis and scene plan, derives their generation requirements through the existing machinery, and renders them in a runtime Discovery_View entered from an Explore label. Story content, requirement keys and reading/activity behavior stay unchanged; everything is optional so old packages still work. No runtime AI calls, no new agents.

Facts are model-generated and not externally verified. The validator screens form and phrasing only (length, distinctness, overlap with the story, hedging, banned terms). Parents should review them. This note goes in the README and in the agent prompts.

## Architecture

```mermaid
flowchart LR
  A[Story text + analysis] -->|storybook-analyst, discovery mode| B[analysis.discoveries]
  B -->|scene-architect, discovery mode, receives compiled plan| C[plan.discoveries + plan.discoveryEntities]
  C --> D[requirementsFromPlan: new keys / reused / procedural]
  D -->|run.json approval + budget| E[Meshy / ElevenLabs via asset-generator, sound-designer]
  E --> F[packaging: discovery manifest entries]
  F --> G[ExperiencePackage]
  G --> H[xr-runtime: ExploreLabel -> DiscoveryController -> DiscoveryView]
```

## Components and Interfaces

### Contracts (`packages/shared`)

- `storybook-analysis.ts`: `AnalysisDiscovery { word; entityRef; facts: [DiscoveryFact x3] }`, `DiscoveryFact { text; qualifier: boolean; visualConcept: { name; description }; source: 'supplemental' }`. `AgentOutput.discoveries?` and `StorybookAnalysis.discoveries?`. New validation issue codes (e.g. `DISCOVERY_INVALID`).
- `scene-plan.ts`: `DiscoveryIntent { entityRef; facts: [{ factIndex; visual: { assetId } }]; sizeHints; layoutHint? }`, `ScenePlanIntent.discoveries?`, `ScenePlan.discoveries?` and `ScenePlan.discoveryEntities?: DiscoveryEntity[]` (`{ id; label; assetId; heightMeters; role: 'discovery' }`). A visual is a story asset id reused, a procedural source, or a generate source, expressed through the existing `AssetRequestIntent.source`. Discovery asset ids use a `d-` prefix to avoid collisions.
- `generation.ts`: `ExperiencePackage.discoveries?` with manifest entries for discovery assets/sounds. Discovery requirement entries are marked `scope: 'discovery'` in the ledger.
- `activity-result.ts` (next to `ActivityResult`): `DiscoveryEvent { discoveryId; word; sentenceId; type: 'opened' | 'interacted' | 'exited'; target?: { kind: 'fact' | 'object'; factIndex?: number }; at: string }`.

### Discovery limit

`DISCOVERY_CONFIG = { maxPerPage: 1 (was 3; stored packages with up to 3 still load), minPerPage: 2, maxFactWords: 12, maxOverlapRatio: 0.6, hedgeWords, bannedTerms }` lives in `packages/shared` planning config. The prompt builders and both validators read it; nothing else hard-codes limits.

### Validator rules (deterministic, no LLM)

| Rule | Check |
|---|---|
| entity exists | `entityRef` in `analysis.entities`, kind not a proper-named character |
| count | exactly 3 facts, distinct after lowercase and punctuation normalisation |
| length | each fact at most `maxFactWords` words |
| not a repeat | token overlap with every story sentence below `maxOverlapRatio` (Jaccard on lowercased content tokens) |
| generalisation | text matching `^(all\|every)\b` or `\balways\b\|\bnever\b` must have a hedge word or be rejected unless `qualifier` is true |
| banned content | whole-word match against `bannedTerms` |
| limit | at most `maxPerPage` discoveries |

Limitations: the validator cannot check truth, age appropriateness beyond the word list, or subtle overgeneralisation. It checks `qualifier` is a boolean the agent sets when a fact is already hedged; it does not verify it.

### Scene Architect and compiler (`packages/generation-engine/src/planning`)

- Validator checks that each fact's visual references a known asset or a valid source, deduplicates identical visuals (same source, same height) into one asset id, and rejects discoveries for entities not in the analysis.
- Compiler writes `plan.discoveries` and `plan.discoveryEntities`. Discovery entities are not added to `SceneConfiguration.entities`, so `relevance`, `toSceneGraph` and activities never see them. A discovery visual that matches a story asset (same entity) reuses that asset id and adds no requirement.
- Discovery mode of the architect receives the compiled plan and returns only `discoveries` and discovery assets/sounds. A merge step keeps all story fields untouched.

### Extended procedural shapes

`proceduralFactory.ts` gains a small composable set beyond sphere/box/cone/cylinder: `crescent`, `star`, `egg`, `stem` (with leaf), `twig`, `arch`, plus `group(a+b)` composition via `procedural:crescent+star?color=...`. Unknown shapes fall back to a neutral sphere. Shape names are validated against `KNOWN_SHAPES`; the architect prompt lists them as generic building blocks, not a catalog of concepts. `validateExperiencePackage` already accepts any `procedural:` URL.

### Generation (`services/backend/src/generation`)

- `requirements.ts`: `requirementsFromPlan` also iterates discovery asset and sound requirements. Keys remain `<bookId>:<kind>:<hash>` with the hash over prompt and height, so a visual identical to a cached asset resolves to the existing key.
- `packaging.ts`: writes discovery manifest entries and `ExperiencePackage.discoveries`.
- `direct.ts`: no new flow; discovery requirements join the same queue and approval gates.
- `crew.ts` and `mcpServer.ts`: `requirement_queue` returns discovery requirements; the conductor seed gets one line saying discovery items are handled like others. `package_page` is unchanged.
- `page.ts`: new `recordDiscoveries` and `planDiscoveries` helpers (analysis discoveries, then plan merge), plus `plan-discoveries` CLI in `cli.ts`.

### Enrichment flow (`plan-discoveries --book --page`)

1. Load stored `analysis.json`, story text and `plan.json`.
2. Run `storybook-analyst` in discovery mode (prompt gets existing entities and `DISCOVERY_CONFIG`); validate; store `analysis.discoveries`.
3. Run `scene-architect` in discovery mode with the compiled plan; validate; merge; recompile through `recompilePlan`.
4. Assert story entities, prompts and heights are byte-identical (compare serialized story parts before and after).
5. Print the report: new keys, reused keys, procedural visuals, estimated Meshy credits (30 each) and ElevenLabs sound count. No paid step runs here; `direct`/crew generation stays gated by run.json approvals and budget.

### Runtime (`apps/xr-runtime/src`)

- `discovery/ExploreLabel.ts`: a small label (word plus `PillButton` "Explore") attached near the grabbed or poked object. It follows the object the same way `ListenButtons` do and is removed on release or sentence change. Shown only when `discoveries` has an entry for the entity.
- `discovery/DiscoveryController.ts`: owns open/close. On open: record progress, `director.suspend()`, stop the mic via the existing MicButton/`ScribeRecognizer` path and remember its state, hide reading entities and controls (the ActivityScene hide pattern), build the view. On close: dispose the view, `director.resume()`, restore visibility and the previous mic state. Emits events.
- `discovery/DiscoveryView.ts`: title, centre object (`fitToHeight`), a curved carousel of three pastel cards at the back (each with a model loaded via GlbLoader or the procedural factory, and a fact), a stationary centre reference model, one foreground fact object, swipe (hand swipe) and arrow controls, and Back to Story at the side. The radial layout with connectors was replaced after headset review. Layout scales each model by its height hint, sizes cards from text length, and clamps slot positions to the reach box and comfort zone. Entrance uses scale-in plus fade and a small sparkle. Grab or touch of a model highlights its card. A "Back to Story" `PillButton` closes the view. Missing models render the card alone; if the centre model fails, the Discovery is skipped and no label is offered.
- `experience/startExperience.ts`: wires the controller, and `window.__wonderpages.discovery` (events list, current state) with the same localStorage key pattern as `ActivityResult`.
- `SoundPlayer`: discovery sounds, if any, play through it and stop on close.

## Addendum: Read Aloud narration and performance
- **Requirement:** `kind: 'narration'`, one per sentence, key `<bookId>:narration:<hash>` over sentence text and the narrator config. Added by `plan-narration --book --page [--voice --model --speed 0.7-1.2]` (free dry report with character cost); it never changes story, discovery or sound keys.
- **Config:** `NARRATION_DEFAULTS` in `packages/shared` (Jessica, `eleven_multilingual_v2`, mp3_44100_128, `voice_settings.speed` 0.75), overridable per book in `run.json` `narration`. Runtime playback rate stays 1.0.
- **Approval and budget:** separate `approvals.narration` and cumulative `budget.maxNarrationCharacters` (1 credit per character on multilingual_v2), set by `approve --narration` and `budget --narration-characters N`.
- **Generation:** ElevenLabs text-to-speech with timestamps, run by `runNarrationStep`. Direct mode runs it in the queue; Crew mode gets narration items from `requirement_queue` for the sound-designer's `generate_narration` tool. Alignment becomes per-word timings in the package.
- **Runtime:** `NarrationController` plays the audio, highlights words progressively (lavender), suspends and restores the mic, stops with Listen sounds, and is exposed as `window.__wonderpages.narration`.
- **Performance:** grab handles ignore touch pointers on poke+grab objects, one transform write in Discovery, SentencePanel highlight quads, no BVH for high-poly models, cached follow bounds (Explore pill pokeable only after release), `?perf=1` logger.

## Data Models

Plan JSON example (abridged):

```json
{ "discoveries": [{ "entityRef": "bat", "facts": [
  { "factIndex": 0, "visual": { "assetId": "d-moon-stars" } },
  { "factIndex": 1, "visual": { "assetId": "d-moth" } },
  { "factIndex": 2, "visual": { "assetId": "d-cave" } } ] }],
  "discoveryEntities": [{ "id": "d-moon-stars", "assetId": "d-moon-stars", "heightMeters": 0.25, "role": "discovery" }] }
```

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system-essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

### Property 1: Discoveries never change story output

For any valid story plan, adding any valid `discoveries` and `discoveryEntities` (or an empty list) SHALL leave `toSceneGraph` output, scene configurations, activities and the story requirement keys identical to those of the plan without them.

**Validates: Requirements 5.3, 5.4, 5.5, 7.2**

## Error Handling

- Validator failure in discovery mode: one retry with issues appended (same pattern as planning); then the page keeps working without discoveries.
- Invalid or missing discovery asset at runtime: card without model, or Discovery hidden. Reading is never blocked.
- Enrichment mismatch (story bytes differ): abort without writing.
- Runtime exceptions in the Discovery_View: the controller closes the view and restores reading.

## Testing Strategy

- Unit tests: validator rules (each reject case plus an accept case), backward compatibility of the compiler, discovery entity exclusion, dedup of identical visuals, `requirementsFromPlan` with discoveries, event store.
- Property test (fast-check, 100 runs): Property 1, tagged `Feature: word-discovery, Property 1: Discoveries never change story output`.
- UI and XR behavior: typecheck, build and headset validation. No UI rendering property tests.

## Risks

- **Fact accuracy:** unverified; mitigated by hedging rules, banned terms, qualifier flags and parent review notes.
- **Asset cost:** 30 credits per generated visual; mitigated by procedural shapes, reuse, dedup and the pre-paid cost report.
- **GLB memory:** extra models load only when the view opens and are disposed on close.
- **Layout overflow:** adaptive scale, text-sized cards and reach-box clamping.
