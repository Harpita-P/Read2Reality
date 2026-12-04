# Read2Reality: Technical Reference

Detailed implementation notes, CLI usage and per-spec limitations. For an overview, see the [README](../README.md).

A generative mixed reality reading companion for Meta Quest 3S. A parent scans a storybook page, and the pipeline turns each sentence into 3D characters, objects and interactive vocabulary challenges.

This is a TypeScript npm-workspaces monorepo:

| Path | Contents |
|---|---|
| `apps/xr-runtime` | IWSDK (WebXR) mixed reality runtime for Quest 3S: sentence stage, scene director, sound player, reading UI and the experience loader |
| `packages/shared` | Shared TypeScript types, no runtime dependencies |
| `packages/generation-engine` | Story segmentation and analysis (`analyzeStory`), and the Scene & Interaction Planner (`planScene`), both through Kiro CLI custom agents |
| `services/backend` | Multimodal generation module (ledger, Meshy and ElevenLabs steps, Crew adapter, packaging), the `npm run generation` CLI and the experience serving route |
| `packages/xr-behaviors` | Pure, device-independent logic: experience package validation, placement, reading (text spans, highlights, relevance) and spoken-answer matching |
| `.kiro/` | Kiro steering, specs, custom agents and workspace MCP config |

## Getting started

Tested on Node.js 24 on macOS.

```bash
npm install
npx vitest run                                # unit, integration and property-based tests
npx tsc --build                               # TypeScript build
npm run stack                                 # API + companion (5174) + XR runtime (5173), see Parent Companion
npm --workspace=apps/xr-runtime run dev       # XR dev server only, on https://localhost:5173 (needs the API running: npm run api)
npm --workspace=apps/xr-runtime run build     # production build
```

To open the dev server on a Quest 3S over USB, run `adb reverse tcp:5173 tcp:5173`, then browse to `https://localhost:5173/` in Quest Browser and accept the self-signed certificate warning. The bare URL opens the Lobby, which lists generated stories (newest highlighted); the original test scene is at `https://localhost:5173/?testscene=1`. The `/api/*` routes are proxied to the separate API process (`npm run api`, or `npm run stack`).

## Scene & Interaction Planner

`planScene(analysis)` turns a validated `StorybookAnalysis` into a plan of per-sentence 3D scenes and vocabulary activities. It runs the `scene-architect` custom agent (`.kiro/agents/scene-architect.json`, same restrictions as `storybook-analyst`: no tools, no MCP, deny rules) through Kiro CLI V3, then validates and compiles its output. The agent only chooses entities, sizes, named anchors or relations, activities, and generation prompts for assets and sounds. Deterministic code owns all coordinates, sentence text and every child-facing prompt.

The plan supports four activities, run in this order:

1. **Spatial Placement & Grouping:** grab entities and place them relative to another (near, inside, on, under, give-to and more). Relations the reference can't support are rejected, never substituted.
2. **3D Word Building:** spell a word with procedural letters, which the runtime builds (at most 3 per page).
3. **Listen & Identify:** hear a sound and find the entity that makes it.
4. **Color & Paint:** paint a neutral model and choose its colour.

See & Speak is retired for new outputs; the compiler still accepts legacy plans that contain it and the runtime skips it.

Activities are chosen across the whole page, only when the content fits: for example one spatial comprehension question (such as "Where do the hens sleep?"), one hear-and-find sound, up to three spellings (prompt: "Can you spell this word?", the target word is never revealed) and one colour question. Entities can have several identical instances that share one asset. A placement activity is rejected if its goal is already met at the start.

The representative fixtures in `packages/generation-engine/test/fixtures/scene-interaction-planner/` (`storyFixture.ts`, kitten story; `farmFixture.ts`, hens, roosters and bats page) exercise the planner.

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

- **Direct_Mode** (`direct`): development/debug only. TypeScript runs analysis, planning and the generation steps itself, calling the agents through `kiro-cli`. No Crew. Reachable through the CLI (`npm run generation -- direct ...`) and, for the API, only with `WONDERPAGES_ALLOW_DIRECT=1` on the API process; the companion never offers it and never falls back to it.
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

## Dynamic XR scene integration / Read & Explore (Spec 5)

The runtime loads a generated experience package (Spec 4 output) and lets a child read it sentence by sentence on Quest 3S, touching and grabbing the models. The four vocabulary activities are not run yet; the plan's interaction types are kept unchanged for them.

### Opening a package

- `https://localhost:5173/?book=<bookId>&page=<pageId>` loads `experiences/<bookId>/<pageId>/`. Add `&sentence=<n>` to start at a sentence.
- `?experience=1` opens the package picker. `reducedMotion=1` reduces stage motion.
- `controls=1` is no longer needed: the Back / Next / Restart buttons show by default.

### Launch steps

```bash
npm run stack                                 # API + companion + runtime (or `npm run api` plus the runtime dev server)
adb reverse tcp:5173 tcp:5173                 # Quest connected over USB
# then open https://localhost:5173/?book=<bookId>&page=<pageId> in Quest Browser
```

A stale Vite process from another project on port 5173 can intercept `https://localhost:5173`. Stop it before testing.

### Serving: `/api/experiences`

`services/backend/src/serving/experienceServer.ts` is mounted in the loopback API process, and the Vite dev servers proxy `/api` to it, so packages are served same-origin over HTTPS (no CORS, no mixed content). The old in-Vite middleware was removed in Spec 8. It reads from the gitignored `experiences/` folder. A request is checked in this order: method, id format, name decoding, manifest allowlist (only files named in the package's asset and sound manifests; `experience.json` is not served as a file), then realpath containment. `experience.json` is read server-side, validated, and returned with resolved URLs only through the package route `GET /api/experiences/<book>/<page>`; the list route is `GET /api/experiences/`. It is not part of the production build.

### SceneDirector API (for Spec 6)

`createSceneDirector` (`apps/xr-runtime/src/director/SceneDirector.ts`) owns the loaded package and the current sentence.

| Member | Behavior |
|---|---|
| `load(pkg, startIndex?)` | Replaces any previous package and shows `startIndex`. |
| `goTo(index)` | Out-of-range or non-integer returns `OUT_OF_RANGE` and changes nothing. |
| `next()` / `previous()` | Relative to the last accepted request, so rapid presses accumulate. `next()` on the last sentence emits `end-reached`. `previous()` on the first stays at 0. |
| `restart()` | Rebuilds sentence 0 even if it is shown. |
| `getState()` / `getSentence()` | Current status (`idle`, `loading`, `ready`, `ended`, `error`), index, and the sentence's entities and sound ids. |
| `on(event, handler)` | Returns an unsubscribe function. A throwing handler never breaks the director. |
| `dispose()` | Idempotent. Hides the sentence, discards prepared ones and clears subscriptions. |

Navigation returns `{ ok: true, index }` or `{ ok: false, code }` (`OUT_OF_RANGE`, `NOT_LOADED`, `SUPERSEDED`, `DISPOSED`, `PREPARE_FAILED`). Events: `state-changed`, `sentence-will-change`, `sentence-ready`, `end-reached`, `error`.

### SentenceStage and interaction mode

`SentenceStage` (`apps/xr-runtime/src/stage/`) builds, shows and removes one sentence's entities as a unit. Background prefetch is done by `SceneDirector` (`apps/xr-runtime/src/director/SceneDirector.ts`), which calls `stage.prepare` for index±1 once a sentence is ready, keeps only that window, and prepares make-before-break. Models are loaded through `GlbLoader`, with reference counts so shared assets are loaded once. `interactionMode` is a runtime setting: `explore` (default) makes every model grabbable and touchable, and `plan` keeps the interaction types from the ScenePlan. The plan itself is never changed.

### SoundPlayer

`SoundPlayer` (`apps/xr-runtime/src/audio/`) plays one sound at a time: starting a sound fades out the current one, gain is clamped to a safe range (default 0.6) and playback is replayable. Autoplay-blocked and missing sounds return `blocked` / `unavailable` and never show an error to the child.

### Reading features

- **Sentence panel:** large text with a progress indicator, placed so it does not cover the book or the models.
- **Word highlighting:** touching or grabbing a model highlights its word in the sentence (soft yellow, gentle fade). The matcher handles plurals and multi-word phrases. `SentencePanel.highlight(span, source)` is the hook for Spec 6: `source` is `'interaction'` or `'speech'`, so speech recognition can highlight the spoken word the same way.
- **Relevant entities only:** only entities mentioned in the current sentence are shown. Distractors stay in the plan and are hidden.
- **Listen button:** appears beside an entity that has a sound and follows it when moved.
- **Back / Next / Restart:** labelled buttons under the panel.
- **Press feedback:** a pressed button turns dark charcoal and returns on release.

### Device-independent logic

`packages/xr-behaviors` holds the logic that does not need a headset, each part tested with Vitest and fast-check:

- `experience/`: experience package validation, and placement (stage pose and instance layout).
- `reading/`: word forms and phrase spans, relevant-entity selection, sound association, text wrapping and the highlight model.

### Grab-release fix

Entities with both poke and grab interaction could stay attached to the hand after the pinch was released, because the touch pointer captured the grab. `InteractionSystem` now force-releases when a touch pointer takes the grab, and releases when the holder is not a hand grab pointer or the pinch has been inactive for more than 0.2 s. Verified on the headset.

### Live speech reading (Spec 6)

Press the mic button and read the sentence aloud. Each spoken word is checked against the current sentence.

- **Token route:** `POST /api/speech/token` (API process) mints a single-use ElevenLabs realtime Scribe token with the key from `.env`. The browser only ever sees the token; the permanent key never leaves the backend and is scrubbed from errors.
- **Model:** `scribe_v3_live` through `@elevenlabs/client`, with a 1.2 s VAD commit. No keyterm or prompt biasing is sent.
- **Word matching:** exact after normalization (lowercase, punctuation stripped, apostrophes removed). Only the stable part of a partial transcript is judged (all but the last word); a commit judges everything. A wrong word turns red and can still be corrected by a later correct word.
- **Progression:** when the last word is read, the next sentence opens after 1.2 s and the mic stays on. On the last sentence a completion message is shown. An epoch counter, bumped on every sentence change, drops late transcripts from the previous sentence. Transcripts during or just after a Listen sound are ignored.
- **`SpeechRecognizer`:** provider-agnostic interface in `apps/xr-runtime/src/speech/SpeechRecognizer.ts` (`start`, `stop`, `state`, and `partial`, `committed`, `error`, `state` events). It is kept for later speech activities.
- **Mic button:** beside the navigation row. "Your turn" (blue) is off; "Listening…" with an amber dot is connecting and with a red dot is streaming.
- **Colours:** violet = current word, green = read correctly, red = needs another try, yellow = a touched or grabbed model.
- **Debug hook:** `window.__wonderpages.speech.start()`, `.stop()` and `.state`.

Privacy and consent:
- Capture starts only after an explicit press, with a visible streaming indicator.
- Capture stops on mic off, XR session end, page hide and teardown.
- The app persists no raw audio.
- Before testing with children, review ElevenLabs audio and data retention settings (and zero-retention mode where your plan offers it) and obtain parental consent.

Known limitations:
- A slight recognition delay.
- Matching is exact after normalization: numbers written as digits and homophones are not handled.
- The violet current-word highlight is not yet validated on the headset.


## Interactive vocabulary activities (Spec 7)

After Read & Explore, a child can run the page's activities in the order Spatial, Word Building, Listen & Identify, Color & Paint. The Read & Explore stage is suspended (`director.suspend()`) while they run and restored afterwards (`resume()`).

**Entering:** when the last sentence is read, a "You read the whole page!" panel offers the activities. An "Activities" pill in the navigation row starts them at any time. Each activity shows its question with "Activity N of M" and Back, Skip and Restart buttons. The page-complete panel appears after the last one, with a way back to reading.

**Results:** each item produces an `ActivityResult` (`packages/shared/src/activity-result.ts`: activity id and type, sentence, target word, attempts, completed, assistance counts for skips, hints and replays, start and end times). Results are kept in memory, saved to `localStorage` under `wonderpages.activities.<book>.<page>` (latest session only; a corrupt entry is discarded), and exposed live as `window.__wonderpages.activities`.

**Interaction models:**
- **Spatial:** grab a subject and bring it to the reference. Association is by contact or proximity, checked every frame while held: tolerance is max(5 cm, 0.4 × the smaller object's largest dimension), and directional relations (above, below, in front of, behind) allow 1.5× that. On recognition the grab is released, the object snaps to its final pose, locks and glows green. Nothing is rejected.
- **Word Building:** the word's model stands as the reference, with empty slot pads and scrambled letter blocks. Releasing a block near an empty slot snaps it in: the pad turns green for the right letter, soft red for a wrong one. Placed blocks can be picked out and moved. The word is complete when every slot holds its correct letter. A hint glows the right block after repeated wrong placements. Block size adapts to the word length (9.5 cm nominal, 6 cm minimum), with all layout dimensions and the snap radius scaled to it.
- **Listen & Identify:** a Listen button plays the sound (replays count as assistance). Poke the model that makes it. A wrong choice wobbles gently; the right one glows green.
- **Color & Paint:** the model appears in a neutral material. Poke a paint blob on the painter's palette, and a brush appears on the nearest hand's index fingertip. Touch the model to paint it. A correct colour restores the original textures; a wrong one fades back to neutral.

**Color & Paint grounding:** the planner only asks a colour question it can justify: `story-text` (the colour word is in the sentence next to the entity), `appearance-recall` ("what colour was...", the colour is in the entity's asset prompt), or `illustration` (rejected until the analysis carries colour data).

**Repackaging the farm fixture from cache** (no provider calls; fails if any requirement key is not already cached):

```bash
npm run generation -- recompile-plan --book farm-fixture --page page-1 --intent packages/generation-engine/test/fixtures/live-pipeline/farm-intent.json
npm run generation -- status --book farm-fixture --page page-1
npm run generation -- direct --book farm-fixture --page page-1
```

Known limitations:
- The larger, adaptive Word Building blocks are not yet validated on the headset.
- Illustration colour grounding is not supported yet.
- Word Building has no tile swapping: a block is picked out and moved, not exchanged with another.
- The brush goes on the hand whose fingertip is nearest the poked blob.


## Word Discovery and Read Aloud (Spec 7B)
### Word Discovery
Grabbing or poking an entity that has a discovery shows a word label with an **Explore** pill. The pill is pokeable only after the object is released. Pressing it opens the Discovery view: the reference model stands stationary at the centre, three pastel fact cards (each with its own 3D visual) are curved at the back, and one fact object is in the foreground. Swipe with a hand or use the arrow controls to move between facts. **Back to Story** (at the side) closes the view and restores the reading stage, controls and mic state. There is no scoring, timer or wrong answer.
- **Events:** `DiscoveryEvent` (`opened`, `interacted` with a fact or object target, `exited`) is stored in `localStorage` under `wonderpages.discovery.<book>.<page>`.
- **Hook:** `window.__wonderpages.discovery` has `events()`, `open(slug)`, `close()` and `state`.
- **Compatibility:** packages without discoveries behave as before. A missing visual shows the card without its model.
### Agent workflow
- **Analyst and architect:** `storybook-analyst` has a discovery mode (three short, distinct facts per entity, at most 3 discoveries per page, each with a visual concept). `scene-architect` has a discovery mode that receives the compiled plan and returns discovery visuals only. Deterministic validators check form and phrasing; the compiler keeps **discovery-only entities** (`d-` ids) out of scene configurations, relevance, `toSceneGraph` and activities, so story output is unchanged.
- **`plan-discoveries`:**
  ```bash
  npm run generation -- plan-discoveries --book <id> --page <id>
  ```
  It runs both agents in discovery mode, merges, recompiles, checks the story output is byte-identical and prints a cost report (new, reused and procedural visuals, 30 Meshy credits per generated asset, sound count). It makes no paid call. It uses Kiro inference, whose credits the runner does not report.
- **Generation:** discovery and narration requirements use the existing keys, cache, dedup, budget and approvals. In Crew mode the conductor reads them from `requirement_queue` through the `wonderpages-generation` MCP server. The `asset-generator` worker runs `generate_asset` for discovery visuals and the `sound-designer` worker runs `generate_sound` and `generate_narration`. Meshy is reached through its MCP server, as an MCP client from the TypeScript steps.
### Read Aloud
- **Plan:** `npm run generation -- plan-narration --book <id> --page <id> [--voice <id>] [--model <id>] [--speed 0.7-1.2]` adds one `narration` requirement per sentence and prints a free character-cost report.
- **Touch-to-hear names:** touching or grabbing an entity shows its name panel (nothing plays). Poking the speaker button beside the word plays a short pronunciation of its name in the narrator's voice (the button is hidden when the entity has no clip, during assessed activities and while held) (`voice_settings.speed` 0.8). One clip per distinct name is generated after narration (guarded by the narration approval and budget, cached by book + word + voice + settings, packaged in `pronunciations/`). For an existing book: `npm run generation -- pronunciations --book <id> [--page page-1] --dry-run` lists the entities, characters and estimated credits with no network call; without `--dry-run` it generates only the missing clips and adds only the `pronunciations` field and files to the package.
- **Voice:** `NARRATION_DEFAULTS` in `packages/shared/src/generation.ts`: Jessica (`cgSgspJ2msm6clMCkdW9`), `eleven_multilingual_v2`, `mp3_44100_128`, `voice_settings.speed` 0.75 (range 0.7 to 1.2). Runtime playback stays at 1.0. Override per book in `run.json` (`narration`).
- **Approval and budget:** narration has its own flag and a cumulative character budget (1 credit per character on multilingual_v2):
  ```bash
  npm run generation -- budget --book <id> --narration-characters 276
  npm run generation -- approve --book <id> --narration
  ```
- **Runtime:** a Read Aloud button plays the current sentence. Words highlight lavender progressively from the with-timestamps alignment. Playback suspends the mic and restores it afterwards, and it stops with Listen sounds (and the reverse). The mic button reads **"Your turn"**.
- **Hook:** `window.__wonderpages.narration` has `play()`, `stop()` and `state`.
### Performance notes
Grab handles ignore touch pointers on poke+grab objects; Discovery writes each transform once; the SentencePanel draws highlight quads instead of redrawing the canvas; BVH building is skipped for high-poly models; follow bounds are cached. Add `?perf=1` to the URL for a once-per-second console line (fps, frame times, draw stats, interactable counts), readable through `chrome://inspect`. It costs nothing when absent.
### Facts disclaimer for parents
Discovery facts are generated by an AI model and screened only by automatic checks on length, wording and hedging. They are **not verified against any source**. Please read them before your child does and treat them as conversation starters.
### Known limitations
- Crew-mode generation of discovery assets and narration is implemented and unit-tested but only Direct mode was live-tested.
- Discovery content varies between runs, and the dry run's output is not reused.
- Illustration colour grounding is not supported.
- If a sentence was already complete on entering Discovery, auto-advance is not restored.
- The Meshy models list cannot be fetched (the key lacks `models_read`).
- Budgets are cumulative per book, so size approvals to total spend.
- Large discovery GLBs (8 to 36 MB) add load time and memory. Frame rate and load times were not recorded.
## Known limitations

- Press feedback is implemented and passes the automated checks, but has not been validated on the headset.
- Frame rate, per-sentence load times, the forced-failure page check, the no-reload network check and reduced motion were not recorded. The recenter hook was not recorded either.
- Recenter is a console hook only (`window.__wonderpages.recenter()`), with no in-headset control.
- The serving route is dev-only.


## Known limitations

- **Dependency audit:** `npm audit` reports 7 findings. Two were introduced with the Meshy MCP server: `@meshy-ai/meshy-mcp-server` and its dependency `zod` (high severity: memory exhaustion when validating oversized constrained input), with no fix available yet. The other five (2 critical, 1 high, 2 moderate) are earlier findings in the Vite and Vitest dev tooling (`vite`, `vite-node`, `vitest`, `tinypool`, `esbuild`). These affect local development tools, not the deployed XR runtime, and have not been upgraded yet.
- **Server working folder:** the relative launcher path in `.kiro/settings/mcp.json` assumes Kiro starts MCP servers from the workspace root. Kiro's documentation doesn't state this, though it works in practice.
- **Generated asset rights:** `apps/xr-runtime/public/assets/generated/orange-kitten.glb` was generated with Meshy. It is committed so the tests are reproducible, but its public redistribution rights must be verified before the repository is made public.
- **Live CLI test:** the end-to-end Kiro CLI story-analysis test is opt-in (`WONDERPAGES_LIVE_CLI=1`) because each run spends Kiro credits.

## Talk to the Story (Spec 7C)
Children can talk to eligible story characters in Word Discovery on the Quest 3S.

- **Eligibility:** the analyst flags `characterEligibility` (humans, animals, creatures, objects portrayed as characters). Objects, places and scenery never talk. Older analyses without flags fall back to `kind=character`.
- **Architecture:** Kiro Crew handles multi-agent content generation and orchestration (including the `character-persona-designer` persona agent, no tools, no file access). Live replies (one answer of at most 25 words) come from the Gemini API (`services/backend/src/conversation/geminiRunner.ts`, default `gemini-3.5-flash-lite`, override with `CONVERSATION_MODEL`, key `GEMINI_API_KEY`), validated by the same deterministic checks, with the pregenerated fallback line on any error or timeout. ElevenLabs handles speech (STT, TTS, word timings). Cost per turn is Gemini tokens (about $0.30 / $2.50 per 1M input / output tokens for `gemini-3.5-flash-lite`, per the [Gemini API pricing page](https://ai.google.dev/gemini-api/docs/pricing); roughly 1k input and 40 output tokens per turn) plus the answer's TTS characters. The `character-conversation` agent file is a legacy reference and is no longer invoked. Restart the API after pulling this change.
- **Plan personas:** `npm run generation -- plan-personas --book <id> --page <id> [--only <slug>] [--voice-for <slug>=<voiceId>] [--dry-run]` prints characters, greeting characters and an estimated cost with no paid call. `--voice-for` swaps a planned persona's voice without inference.
- **Conversation controls:**
  - Budget: `budget --book <id> --conversation-characters N --conversation-turns-session N --conversation-turns-character N`
  - Approve generation spend: `approve --book <id> --conversation` (only pregenerating greetings and fallbacks; revoked automatically after each generate run)
  - Revoke it: `approve --book <id> --conversation --revoke` (does not stop runtime talking)
  - Runtime switch: `conversation --book <id> --page <id> --enable`; the parent's off switch is `--disable`
  - Runtime access = `conversation.enabled` + the page in `enabledPages` + remaining `maxConversationTtsCharacters` (combined with greeting and fallback characters) and the turn caps. All of these survive approval revocation.
- **Turn endpoint:** `POST /api/conversation/turn` (API process). It re-checks `run.json` enablement (not the generation approval), budgets, validates the answer, falls back to a pregenerated answer on any failure, and caches answer audio by answer hash.
- **Runtime flow:** Talk to Me, greeting (first time only), listening, Ask, question panel, "Thinking…", spoken answer with speech bubble and bobbing, follow-ups, Back to Story. A star toggle below Back to Story shows or hides the fun facts (headset validation pending).
- **Future voice preferences:** new character voices are chosen per character, not by a blanket cartoon preference. A deterministic profile of the selected Talk to Me character (kind, age band, gender only when the story establishes it, tone, narrative role; `characterVoiceProfile` in `generation-engine`) ranks the ElevenLabs catalog from voice metadata only (name, description, gender, age, accent, use case, descriptive labels). The Persona Designer receives the profile and a shortlist of the best 16 voices (best first, narrator excluded, a few other-gender voices added when gender is unknown), and picks one at speed 0.75. Parent voice overrides still validate against the full account list. New narration defaults to speed 0.70 with a warm, expressive female storybook voice; narrator and character voices differ. Existing books keep their recorded configs.
- **Privacy and safety:** questions are processed by external AI services (Kiro inference for the answer, ElevenLabs for speech-to-text and text-to-speech). The child's voice and questions are not persisted; only the character's answer text and audio are cached. A parent must enable conversations per page. Persona and fact content is AI-generated and should be reviewed by a parent. Safety checks are heuristics.
- **Limitations:** latency is about 5 to 6 s per turn; Crew integration was unit-tested only in 7C (paid Crew generation was later live-validated in Spec 8); the speech bubble may cover the active card; the existing bat greeting is plural; the Fun Facts toggle is not yet headset-validated.


## Per-page limits and vocabulary expansion

Each page has at most one Talk to the Story character, one character with generated sound effects, up to two Word Discoveries (three facts and visuals each) and five Word Building spellings (nouns included). Story characters and objects in the reading scenes are not capped. The limits live in `PAGE_EXTRA_LIMITS` (`packages/shared`) and are enforced in code, not only in agent prompts, for Direct and Crew generation alike: `compileScenePlan(..., { enforcePageCaps: true })` trims extra sounds and spellings, `talkCandidates` picks the single persona, and discovery validators keep the first two discoveries.

Creative direction and richer pages: `POST /api/jobs` (bearer) accepts `creativeDirection` (text, at most 4000 characters, control characters stripped); the CLI takes `--direction-file <path>` on `plan` and `crew`. It is stored in the page's `features.json` and passed as an escaped `<creative_direction>` data block to the analyst, architect, discovery and persona prompts and the Crew seeds (Direct and Crew build identical prompts); it never overrides rules, schemas or caps. The architect intent may add `featureAssignments: { talk?, sound?, discovery?: [slug] }` (validated; invalid hints fall back to automatic selection), per-entity `instanceCount` (1-3, at most 10 instances per page), `instanceVariants` (one look/pose text per instance; each distinct text is its own generated model from the entity's prompt plus the text, equal texts share one) and `effects: ["sleeping-z"]` (procedural floating Zs, free). All fields are optional, old packages keep working.

The Storybook Analyst may tag vocabulary with optional `partOfSpeech` and the exact surface form (`pecked`, `golden`). The compiler adds up to two verb/adjective spellings per sentence (3-8 letters, no function words, five spellings per page including nouns). They reuse a relevant existing model plus a sentence cue with the word blanked, or are text-only, and never trigger new asset, animation or sound generation. The surface form is the Spelling word key, so `peck` and `pecked` are separate words in progress, the dashboard and the flashcards. Existing packages and stored progress are unchanged; the new fields are optional.
Deferred to the final end-to-end test: live agent output (real Analyst, Architect and persona runs tagging `partOfSpeech` / `surfaceForm`) and Quest 3S headset validation of the new spelling activities (verbs/adjectives, text-only cues). Until then this is covered by unit tests only.

## Parent Companion (Spec 8)
A phone web app (`apps/companion`) lets a parent turn one page into a Quest 3S experience: scan or upload a page photo (or type the text), review and edit the extracted sentences and illustration notes, choose features, approve the cost, watch Kiro Crew generate it, then open it from the headset lobby.
### Start
```bash
npm run stack      # API (127.0.0.1:8787), companion (https://<LAN-IP>:5174) and XR runtime (https://localhost:5173)
```
The stack prints the companion LAN URL, a pairing QR code and the pairing token. Scan the QR on the phone (or open the URL and paste the token) and accept the self-signed certificate once. The pairing is kept in the browser's `localStorage`. Put `GEMINI_API_KEY` in the gitignored `.env` for page photos; text input works without it. `GET /api/page-reader/status` reports whether it is configured.
Quest steps: connect the Quest by USB, run `adb reverse tcp:5173 tcp:5173`, open `https://localhost:5173/` in Quest Browser (the Lobby), tap "Open your story", then Enter XR. There is no wireless launch.
### Architecture
- **API process** (`services/backend/src/server/`, bundled to `.generation/bin/server.mjs`, `npm run api`): binds to loopback only, with a random pairing token (Bearer auth on every write, every job route and previews), an Origin/Host allowlist, body-size and rate limits, and a per-job approval nonce. The token is printed in the terminal; treat it as a password.
- **Proxies:** both Vite dev servers (companion 5174, runtime 5173) proxy `/api` to the API process.
- **Previews:** models, audio and images reach the browser through short-lived signed URLs.
- **Jobs:** each phase runs as a detached child process with a state file, so a job survives an API restart and a closed tab. The home screen's "Resume your experience" card and `/generate?job=<id>` restore a job.
- **Events:** the event normalizer turns real Crew work-ledger, generation ledger and job-state data into typed events, served as SSE at `GET /api/jobs/:id/events` (with `Last-Event-ID` resume). The visualization shows only what actually happened.
### Two-phase Crew workflow
Plan phase (Kiro Crew, no provider spend): analysis, scene planning, discovery rounds, personas and the narration plan, ending in a cost report. Generate phase (after approval): Meshy models, sound, narration, greetings and fallbacks, packaging. `run.json` `budget.maxConcurrency` is honoured; with 1 the conductor dispatches one item at a time. Kiro Crew is the only user-facing mode. If Crew cannot start or the conductor errors, the job fails with a plain message and Retry resumes on the same ledger (finished requirements are never paid twice); there is no automatic switch to Direct.
### PageReader and visual context
`GeminiPageReader` (default model `gemini-3.8-flash`, override with `PAGE_READER_MODEL`) makes one request per page photo and returns sentences plus factual illustration notes. A deterministic validator caps sentence count and lengths. The parent edits the result; confirmed illustration notes (`visualContext.json`) may inform model prompts and colours, never the story content itself. Without a `visualContext.json`, requirement keys are unchanged.
### Cost report, caps and approval
The plan phase ends with a cost report: new Meshy models (30 credits each), cache hits, sounds, narration, greeting and conversation characters, estimated time. The parent can lower the Meshy and ElevenLabs caps (budgets are cumulative per book; an approval writes already-spent plus the cap) and the cost is informational. There is no approval screen: after planning, the job manager grants the approvals itself (assets, sounds, narration, personas, cover) and writes `run.json` budgets of already-spent plus estimate x 1.5. The server safety ceiling `AUTO_APPROVAL_CEILING` (`packages/shared/src/jobs.ts`) fails the job with a clear message instead of spending when a new-spend estimate exceeds 600 Meshy credits (20 models), 20,000 narration characters, 20 sounds, 10,000 character-speech characters or 0.25 USD for the cover. Per-run, per-step and per-page caps, caching, the ledger and cancel are unchanged. Agents never write `run.json`; the CLI `approve` and `POST /api/jobs/:id/approve` remain for development/debug.
### Retry and resume
Retry or Resume of a generate job re-prices only what is left, grants the approvals again under the same ceiling and resumes. A job left in `awaiting-approval` by an older version is continued the same way when its Resume button (or the Generate screen) calls retry. Cancelled generate jobs can be resumed. Uncertain (`ambiguous`) ledger entries are never retried automatically; the companion offers "mark as not made".
### GLB optimization, `recover` and `package`
A downloaded GLB over 50 MB is optimized locally (dedup/prune, 2048 px JPEG textures, meshopt simplification, 30 MB target) before it is rejected. 
```bash
npm run generation -- recover --book <id> --page <id>   # re-download and optimize finished Meshy tasks whose GLB was rejected (no new submission, no credits)
npm run generation -- package --book <id> --page <id>   # deterministic packaging only; no Crew, no spend
```
### Runtime conversation flags
`npm run generation -- conversation --book <id> --page <id> --enable` (or `--disable`) is the runtime switch. Runtime answers need `conversation.enabled`, the page in `enabledPages` and remaining TTS allowance; they survive revoking approvals. `approve --conversation` only allows pregenerating greetings and fallbacks. Conversations are off by default.
### External processing and parental review
Page photos go to the vision provider (Google Gemini). Story text, page context and children's questions go to Kiro inference. Speech is produced and recognized by ElevenLabs (text-to-speech and speech-to-text). 3D models come from Meshy. Generated content (sentences read from a photo, descriptions, facts, character answers) is model output and can be wrong: review it before a child uses it. Safety checks are heuristics.
### Privacy
Uploads are stored only under the gitignored `.generation/<book>/pages/<page>/` (metadata stripped, 8 MB limit); the companion has a delete control that removes the stored image. Keys are read from `.env` on the server and never sent to the browser. Nothing is persisted by the companion beyond the pairing token, job ids and choices in `localStorage`.
### Limitations
- The Customize activities toggle has no effect yet.
- Reconcile offers only "mark as not made".
- The Review screen does not show the source image after a refresh.
- Meshy takes about 3 minutes per model; a page with several new models takes a while.
- Crew goal matching in the event normalizer was validated only by the live run.
- Large models may be simplified (the live chick kept about a quarter of its triangles).
- Conversation answers can mention details that are not in the story (prompt grounding is a follow-up).
- No wireless launch; the pairing token appears in the terminal.

## Vocabulary tracking and parent flashcards (Spec 9)
Every experience stands on a decorative procedural grass terrain (`apps/xr-runtime/src/environment/`); opt out with `environment.terrain: false` in the package or `?terrain=0` in the runtime URL. Pinch the terrain rim (one or two hands) to move the whole scene and turn it left or right; it stays upright.

The Quest records how the child does in each vocabulary activity, and the companion shows it to the parent as a Learning Dashboard at `/progress` (overview metrics, skill-composition donut, per-skill mastery bars, simple insights, and a word collection with 3D previews and flashcards for words that need practice). No AI calls, accounts or cloud database are involved; words and skills are derived at read time from each package's `experience.json` plan.
### API routes
- `POST /api/progress/:book/:page`: Quest outcomes. Open (the headset has no token), but behind the Origin/Host allowlist, a per-IP rate limit, a 16 KB body limit and strict validation against the stored plan; one invalid item rejects the whole batch.
- Bearer-token routes: `GET /api/progress` (per-page counts), `GET /api/progress/:book/:page`, `DELETE /api/progress/:book/:page`, `GET /api/progress/words` (practiced words across parent-generated experiences) and `DELETE /api/progress/words`.
### Storage
Append-only JSON Lines at `.generation/<book>/progress/<page>.jsonl` (gitignored, local to the machine running the API).
### Mastery rules
A word and skill is `mastered` when the first attempt of its activity item, in the most recent session that has an attempt, is correct; otherwise it is `needs-practice`; unattempted pairs are `not-practiced`. The latest session decides, so a word can move back to needs practice. Percentages use distinct practiced word-skill pairs, not attempts.
### Not a clinical tool
The dashboard is a practice overview for parents. It is not a formal learning assessment or a clinical intervention.
### Privacy
Progress stays on your machine in the gitignored `.generation/` folder and is never shared with third parties. "Clear practice history" on the dashboard deletes the progress files of parent-generated pages (`DELETE /api/progress/words`), and a single page's file can be deleted with `DELETE /api/progress/:book/:page`.
### Limitations
- The Quest `POST` is unauthenticated (accepted for the MVP). Another device on the same LAN that can reach the API could post fake outcomes. They are validated against the plan, so they can only change labels on that page, and the parent can delete a page's progress at any time.
- Progress is local only; there is no cross-device sync or cross-book analytics.
