# WonderPages XR

A generative mixed reality reading companion for Meta Quest 3S. A parent scans a storybook page, and the pipeline turns each sentence into 3D characters, objects and interactive vocabulary challenges.

This is a TypeScript npm-workspaces monorepo:

| Path | Contents |
|---|---|
| `apps/xr-runtime` | IWSDK (WebXR) mixed reality runtime for Quest 3S |
| `packages/shared` | Shared TypeScript types, no runtime dependencies |
| `packages/generation-engine` | Story segmentation and analysis (`analyzeStory`), and the Scene & Interaction Planner (`planScene`), both through Kiro CLI custom agents |
| `services/backend` | Multimodal generation module (ledger, Meshy and ElevenLabs steps, Crew adapter, packaging) and the `npm run generation` CLI |
| `packages/xr-behaviors` | Pure runtime helpers, such as spoken-answer matching for See & Speak |
| `.kiro/` | Kiro steering, specs, custom agents and workspace MCP config |
| `docs/hackathon/kiro-usage-log.md` | Record of Kiro feature usage |

## Getting started

Requires Node.js 22.12 or later (developed on Node 24).

```bash
npm install
npx vitest run                                # unit, integration and property-based tests
npx tsc --build                               # TypeScript build
npm --workspace=apps/xr-runtime run dev       # XR dev server on https://localhost:5173
npm --workspace=apps/xr-runtime run build     # production build
```

To open the dev server on a Quest 3S over USB, run `adb reverse tcp:5173 tcp:5173`, then browse to `https://localhost:5173/` in Quest Browser and accept the self-signed certificate warning.

## Scene & Interaction Planner

`planScene(analysis)` turns a validated `StorybookAnalysis` into a plan of per-sentence 3D scenes and vocabulary activities. It runs the `scene-architect` custom agent (`.kiro/agents/scene-architect.json`, same restrictions as `storybook-analyst`: no tools, no MCP, deny rules) through Kiro CLI V3, then validates and compiles its output. The agent only chooses entities, sizes, named anchors or relations, activities, and generation prompts for assets and sounds. Deterministic code owns all coordinates, sentence text and every child-facing prompt.

The plan supports four activities:

1. **See & Speak:** "What is this?", with accepted spoken answers, a structured hint, guided repetition and a word-card alternative.
2. **Spatial Placement & Grouping:** grab entities and place them relative to another (near, inside, on, under, give-to and more). Relations the reference can't support are rejected, never substituted.
3. **Listen & Identify:** touch to hear a sound, or hear a sound and find the entity.
4. **3D Word Building:** spell a word with procedural letters, which the runtime builds.

Activities are chosen across the whole page. The target is one See & Speak, one spatial comprehension question (for example "Where do the hens sleep?"), one hear-and-find sound, and three spellings, when the page supports them. Entities can have several identical instances that share one asset. A placement activity is rejected if its goal is already met at the start.

The representative fixtures in `packages/generation-engine/test/fixtures/scene-interaction-planner/` (`storyFixture.ts`, kitten story; `farmFixture.ts`, hens, roosters and bats page) use all four activities. The kitten story reuses the orange kitten GLB. Runtime handlers for these activities, speech recognition, and asset and sound generation are not built yet.

## Multimodal generation (Spec 4)

The backend module `services/backend/src/generation/` turns one page's story text into an experience package: validated GLB assets (Meshy), validated sound files (ElevenLabs), an asset manifest, a sound manifest, the scene plan and a run report. Contracts live in `packages/shared/src/generation.ts`. Output goes to the gitignored `experiences/` folder and all working state (ledger, cache, built tools, run settings) to the gitignored `.generation/` folder. Neither is committed.

### Agents

| Agent | Role | Where it lives |
|---|---|---|
| `storybook-analyst` | Story text to structured analysis | `.kiro/agents/` (no tools) |
| `scene-architect` | Analysis to scene and activity intent | `.kiro/agents/` (no tools) |
| `asset-generator` | Runs one Meshy asset step for one requirement | user-level Crew spec, from `services/backend/crew-agents/` |
| `sound-designer` | Runs one ElevenLabs sound step for one requirement | user-level Crew spec, from `services/backend/crew-agents/` |
| `wonderpages-conductor` | Crew conductor that dispatches the four agents in rounds (at most 2 at once) | user-level Crew spec, installed `kirocrew-conductor` plus an overlay |

Crew ignores `permissions`, MCP and Powers on workspace agents, so the scoped agents are installed per machine into the user agents folder by `install-agents`. Agents never call paid provider tools and never write files. The conductor uses `page_overview`, `analysis_seed`, `submit_analysis`, `planning_seed`, `submit_plan`, `requirement_queue` and `package_page`: the seed tools return the exact text to dispatch (the submit tools reject any difference), `requirement_queue` lists every requirement to dispatch, and a second planner rejection stops with `PLAN_ATTEMPTS_EXHAUSTED`. Workers call step tools of a local stdio MCP server, `wonderpages-generation`, and the TypeScript step does the paid call.

### Modes

- **Direct_Mode** (`direct`): TypeScript runs analysis, planning and the generation steps itself, calling the agents through `kiro-cli`. No Crew.
- **Crew_Mode** (`crew`): the conductor coordinates the same steps as work items. Both modes share the ledger, validators and packaging, so they produce the same package. Crew_Mode against a fully cached page makes no provider calls.

### Budget, approvals and duplicate prevention

Paid work is controlled by `.generation/<bookId>/run.json`, which only a person edits (through `budget` and `approve`). Defaults: Meshy credits 0, sounds 0, approvals off, 2 attempts per requirement, concurrency 2. Without approval a paid step returns `APPROVAL_REQUIRED` and makes no provider call.

The TypeScript Generation_Ledger is the source of truth, not Crew's work ledger. Before a paid call the step takes a file lock, reserves budget, and writes `submitting`. The provider task id is recorded as soon as it is returned. A request whose outcome is unknown becomes `ambiguous` and is never retried automatically; resolve it with `reconcile`. Finished requirements are cached by book and entity hash and reused across sentences, pages and runs.

### Secrets

`MESHY_API_KEY` and `ELEVENLABS_API_KEY` are read only from the environment or the gitignored root `.env`, inside TypeScript steps and the Meshy launcher. They never appear in prompts, transcripts, ledger, reports or committed files. Do not put them in agent specs.

### Running it

```bash
npm run generation -- install-agents                                  # write the user-level agent specs
npm run generation -- story --book my-book --page page-1 --file story.txt
npm run generation -- budget --book my-book --meshy-credits 160 --sounds 1 --kiro-credits 15
npm run generation -- approve --book my-book --meshy --elevenlabs     # add --revoke to withdraw
npm run generation -- direct --book my-book --page page-1             # Direct_Mode
npm run generation -- crew --book my-book --page page-1 --kiro-budget 15   # Crew_Mode
npm run generation -- status --book my-book --page page-1
npm run generation -- reconcile --book my-book --key <key> --adopt-preview <id> | --adopt-refine <id> | --mark-failed
```

Live validation results, credit use and defects are in `docs/hackathon/spec4-live-validation.md`.

### Limitations
- No Crew `asset-generator` or `sound-designer` worker has completed a paid generation. Paid steps were verified in Direct_Mode only; under Crew only reuse and skipped outcomes were seen (live runs E, F, F2).
- The planner retry, seed-mismatch rejection and the Meshy client fixes (a "Still Running" result maps to `IN_PROGRESS`; no `response_format` on download) are verified by unit tests only.
- The `package_page` refusal backstop was not exercised live.
- Planner output is not deterministic; the conductor allows one re-dispatch, then `PLAN_ATTEMPTS_EXHAUSTED`.
- Operational: `kirocrew` reuses MCP server processes between runs. Stop stale `generation.mjs mcp` processes after changing generation code.
- Resolved in the cleanup: the conductor stopping after 2 items, seed rewriting, `reused: false` in Crew reports, untested Meshy fixes and the `sound-designer` never being dispatched.

## Meshy MCP integration (Kiro)

Kiro connects to the official Meshy MCP server ([`@meshy-ai/meshy-mcp-server`](https://github.com/meshy-dev/meshy-mcp-server)) through the workspace config in `.kiro/settings/mcp.json`. The server exposes 28 tools for 3D generation, post-processing, task management and account information.

### Setup

1. Run `npm install`. The server is a root devDependency pinned to version 0.6.13, so everyone runs the same version.
2. Create a Meshy API key on the API Keys page of the Meshy Developer Platform.
3. Add the key to a `.env` file in the repository root. `.env` is gitignored, so never commit it.

   ```bash
   MESHY_API_KEY=your-key-here
   ```

4. Open the workspace in Kiro IDE. Kiro reads `.kiro/settings/mcp.json` and starts the server automatically.
5. In the Kiro panel, open the MCP Servers view. `meshy` should show as connected with 28 tools.

### How it works

`.kiro/settings/mcp.json` runs `node scripts/mcp/meshy-mcp.mjs`. That launcher exists because Kiro only expands `${VAR}` references from its own process environment, not from `.env`. The launcher:

- reads only `MESHY_API_KEY` from the root `.env`, or uses `MESHY_API_KEY` if it is already exported (for example in CI)
- never prints the key and never writes to stdout, which carries the MCP JSON-RPC stream
- starts the server in stdio mode with a minimal environment
- runs it in the gitignored `.meshy/` folder, so the server's own `.env` lookup finds nothing and downloads go to `.meshy/meshy_output/`, outside the source tree

If the server doesn't connect, check the MCP output log in Kiro. A missing key is reported as `[meshy-mcp launcher] MESHY_API_KEY is not set`, and a missing package as `@meshy-ai/meshy-mcp-server is not installed`.

### Approvals and credits

No Meshy tools are auto-approved (`"autoApprove": []`), so Kiro asks before every call. Many tools spend Meshy credits, including `meshy_text_to_3d`, `meshy_text_to_3d_refine`, `meshy_image_to_3d`, `meshy_retexture`, `meshy_remesh`, `meshy_rig` and `meshy_animate`. To check the connection for free, use `meshy_check_balance`, `meshy_list_tasks` or `meshy_list_models`.

The `storybook-analyst` custom agent cannot use Meshy or any other MCP server: it has `tools: []`, `includeMcpJson: false` and a deny rule for the `mcp` capability.

## Known limitations

- **Dependency audit:** `npm audit` reports 7 findings. Two were introduced with the Meshy MCP server: `@meshy-ai/meshy-mcp-server` and its dependency `zod` (high severity: memory exhaustion when validating oversized constrained input), with no fix available yet. The other five (2 critical, 1 high, 2 moderate) are earlier findings in the Vite and Vitest dev tooling (`vite`, `vite-node`, `vitest`, `tinypool`, `esbuild`). These affect local development tools, not the deployed XR runtime, and have not been upgraded yet.
- **Server working folder:** the relative launcher path in `.kiro/settings/mcp.json` assumes Kiro starts MCP servers from the workspace root. Kiro's documentation doesn't state this, though it works in practice.
- **Generated asset rights:** `apps/xr-runtime/public/assets/generated/orange-kitten.glb` was generated with Meshy. It is committed so the tests are reproducible, but its public redistribution rights must be verified before the repository is made public.
- **Live CLI test:** the end-to-end Kiro CLI story-analysis test is opt-in (`WONDERPAGES_LIVE_CLI=1`) because each run spends Kiro credits.
