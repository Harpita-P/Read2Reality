<div align="center">

# Read2Reality

### Helping parents bring any story to life for neurodivergent children through multisensory spatial experiences that spark curiosity.

<img src="docs/images/thumbnail.png" alt="Read2Reality: dynamic mixed reality learning experiences, built with Kiro" width="720" />

*Built for **Kiroween 2026** in the **Frankenstein** category.*

[Quick Start](#quick-start---3-step-setup) · [What Can You Do?](#what-can-you-do) · [The Frankenstein Fusion](#the-frankenstein-fusion) · [Built with Kiro](#built-with-kiro) · [Architecture](#architecture) · [Documentation](#documentation) · [License](#license)

</div>

---

**Read2Reality** transforms physical storybooks into interactive, multisensory learning experiences on the Meta Quest 3S. Parents simply capture storybook pages, and a multi-agent generation pipeline brings their content to life through 3D visualizations, characters, audio and vocabulary activities.

Designed to support neurodivergent learners, Read2Reality bridges the gap between reading words and understanding their meaning. By seeing, hearing and interacting with the concepts they encounter, learners can explore semantic associations in an engaging spatial environment.

Unlike conventional AR storybooks that rely on predefined content, Read2Reality dynamically generates unique, custom spatial learning experiences from any storybook, enabling parents to personalize and enrich everyday reading.

## **What Can You Do?**

### **For Parents**

- **Capture storybook content.** Photograph a page, upload an image or enter text, and review the content before generation.
- **Customize learning experiences.** Select narration, vocabulary discoveries, interactive activities and character conversations.
- **Track learning progress.** Monitor vocabulary mastery, review learning activity and identify words that require additional practice.
- **Manage learning content.** Access and organize personalized learning experiences through the companion web app.

### **For Learners**

- **Read & explore.** Experience sentences through interactive 3D scenes, synchronized narration and highlighted words.
- **Engage through multiple senses.** Interact with 3D visualizations using hand tracking, hear word pronunciations and discover associated sounds.
- **Practice vocabulary.** Complete interactive activities involving spelling, colors, spatial relationships and object recognition.
- **Discover and converse.** Explore interesting facts and engage in real-time conversations with storybook characters, grounded in the story's context.
- **Practice reading aloud.** Receive real-time feedback to support reading and pronunciation.

## Quick Start - 3 Step Setup

### Requirements

- macOS, the only supported platform for now
- [Node.js](https://nodejs.org/) 24 (tested version)
- [Kiro CLI](https://kiro.dev) and Kiro Crew, set up once with `kirocrew setup`
- Meta Quest 3S, USB data cable and [Android Platform Tools (ADB)](https://developer.android.com/tools/releases/platform-tools)
- API keys for [Meshy](https://www.meshy.ai), [ElevenLabs](https://elevenlabs.io) and [Google Gemini](https://ai.google.dev)

### 1. Install Read2Reality

```bash
git clone https://github.com/Harpita-P/Read2Reality.git
cd Read2Reality
npm install
cp .env.example .env
```

Open `.env` (gitignored) and add your keys:

```bash
MESHY_API_KEY=your-meshy-key
ELEVENLABS_API_KEY=your-elevenlabs-key
GEMINI_API_KEY=your-gemini-key
```

Install the Crew agent specs once:

```bash
npm run generation -- install-agents
```

### 2. Launch Read2Reality

```bash
npm run stack
```

The terminal prints the companion app URL and a pairing QR code. The companion app runs on `https://<your-LAN-IP>:5174` and the Quest runtime on `https://localhost:5173`.

<p align="center">
  <img src="docs/images/quest-pairing.png" alt="Read2Reality companion app Ready screen for the Big Red Barn story, showing the pairing QR code, the Quest address https://localhost:5173 and the experience features: Read Aloud, Word Discovery, Talk to the Story and Interactive Activities" width="650" />
</p>

### 3. Create and Explore a Story

1. **Create it on your phone.** Scan the QR code, then scan or upload a storybook page and follow the steps to generate your experience.
2. **Launch it on Quest.** Open Quest Browser, go to the address shown on the app's Ready screen, tap **Open your story**, then **Enter XR**. First-time Quest setup is covered in the [technical reference](docs/technical-reference.md#getting-started).

## The Frankenstein Fusion

Seven technology domains, stitched into one pipeline that goes from a photo of a page to a hand-tracked 3D world.

| Domain | How it contributes |
|---|---|
| **Multimodal AI & Vision**<br/>Gemini | One `generateContent` call per page photo sends the image inline with a JSON response schema. It returns the printed sentences and a structured visual model of the illustration: each subject typed as character, object or environment, with color, size and feature attributes, a setting and a 0 to 1 confidence. A deterministic validator caps and sanitizes the result, the parent confirms or edits it, and it enters the Storybook Analyst as an escaped, delimited `<illustration_context>` data block. The same confirmed attributes ground Meshy prompts and Color & Paint answers, so the 3D world matches the book's art. Story content never comes from the image. |
| **Semantic Scene Construction**<br/>Scene Graphs, ECS | The plan is spatial from the start. Each sentence compiles into a metric stage with named floor anchors, a reach box in meters and a height limit. The Scene Architect only proposes entities, anchors and relations (near, beside, inside, on, under, above, below, in front of, behind, give to). A deterministic compiler resolves them to coordinates, checks footprints and relation validity, and enforces per-page caps with `enforcePageCaps`, rejecting a plan that does not fit instead of guessing. The validated scene graph loads in the Quest runtime as IWSDK ECS entities tagged by slug, driven by systems for interaction, challenges and stage motion. |
| **Generative 3D & Geometry**<br/>Meshy AI, glTF | Each new entity gets a Meshy preview pass and a refine pass (30 credits per model) through the official Meshy MCP server, called from a guarded TypeScript step. The GLB is validated, and files over 50 MB are optimized (dedup and prune, 2048 px JPEG textures, meshopt simplification toward 30 MB) before they are rejected. Models are cached by book and entity hash, so a character is generated once and reused across sentences, pages and sessions. Word-building letters and paint palettes are procedural Three.js geometry, never Meshy. |
| **Mixed Reality & Spatial Computing**<br/>IWSDK, WebXR | An IWSDK `World` runs in Quest Browser as a WebXR AR passthrough session with hand tracking enabled on Three.js. `InteractionSystem` turns hand input into poke and grab events on grabbable entities and handles hand-tracking loss. The activity controllers then evaluate those events against the scene graph: placement relations for Place & Group, sound-to-entity matches for Listen & Identify, letters in slots for 3D Word Building, and the chosen color for Color & Paint. |
| **Speech & Generative Audio**<br/>ElevenLabs, Gemini | ElevenLabs produces three audio types through guarded steps: sound effects from text, sentence narration (`eleven_multilingual_v2`) whose timestamp alignment drives word-by-word highlighting, and one name clip per entity for touch-to-hear. Persona voices are ranked from a deterministic character profile. In the headset, ElevenLabs Scribe realtime streams the child's reading over a single-use token, and a pure `ReadingTracker` matches the transcript to the sentence word by word. Talk to the Story sends a question to Gemini with a JSON schema and a 25-word cap, validates the answer, falls back to a pregenerated line on any failure, and speaks the reply in the character's voice. |
| **NLP & Semantic Understanding** | The Storybook Analyst returns a schema-bound analysis of each page: entities with kind and character eligibility, actions, relationships, and vocabulary tagged with part of speech and the exact surface form, such as "pecked". A discovery mode adds three distinct facts for up to two words per page. Deterministic validators check every field and phrasing rule, and the same analysis drives asset requirements, spelling activities and which characters may talk. Nothing reaches the child unvalidated. |
| **Multi-Agent Orchestration**<br/>Kiro Crew, MCP | The `wonderpages-conductor` (the installed Crew conductor plus an overlay) runs a plan phase, then a generate phase after approval. Seed tools return the exact text to dispatch, and submit tools reject any difference. Each worker sees only its own slice of the 17 tools in our custom MCP server, split across conductor, asset and sound roles. Paid steps take a file lock, reserve budget, record a `submitting` state and cache the result, and ambiguous outcomes are never retried automatically. At most two workers run at once. |

### Kiro Crew as the generation engine

Kiro Crew is built to coordinate coding work. We repurposed its conductor-worker architecture as the engine that generates the experience itself.

<p align="center">
  <img src="docs/images/kiro-crew-generation.png" alt="Kiro Crew generation screen: the Kiro Conductor at 81% coordinating five agents, with Storybook Analyst, Scene Architect and Asset Generator done, Sound Designer active and Persona Designer queued" width="750" />
</p>

- **Six agents.** One conductor and five specialized workers: Storybook Analyst, Scene Architect, Asset Generator, Sound Designer and Persona Designer.
- **Dynamic delegation.** The conductor reads a queue of requirements for the page and dispatches workers as needed, with a work ledger tracking completion.
- **Plan, then generate.** Crew plans first with no provider spend. After the parent approves the estimate, it generates models, sounds and narration.
- **Agents propose, code decides.** Agents return structured output that deterministic code validates. Code owns all coordinates and child-facing text.

## Built with Kiro

| Kiro feature | How we used it |
|---|---|
| **11 feature specs** | Requirements-first specs in [`.kiro/specs/`](.kiro/specs/) cover the whole product, from the XR runtime and scene planner to Crew generation, live speech, Talk to the Story and parent flashcards. Together they hold about 100 requirements and 346 completed tasks, with design documents that define correctness properties. |
| **Steering documents** | Three [steering documents](.kiro/steering/) (product, structure and tech) fixed the scope, package boundaries and hard constraints for every session, such as per-page limits, asset caching and "deterministic code over LLM calls". |
| **Property-based testing** | 91 fast-check properties across 34 test files verify scene-plan validators, placement rules, package validation, the reading tracker and spoken-answer matching. Run `npx vitest run`. |
| **MCP integrations** | The official Meshy MCP server ([`.kiro/settings/mcp.json`](.kiro/settings/mcp.json)) generates 3D models through an MCP client. Our custom MCP server, `wonderpages-generation`, exposes 17 role-scoped tools to the conductor, asset and sound workers. Paid steps behind it run through a ledger with budgets, approvals and a cache. Gemini and ElevenLabs are called by direct REST from the backend. |
| **Kiro CLI, headless** | Custom agents in [`.kiro/agents/`](.kiro/agents/) run through `kiro-cli` with no tools and no MCP access. They return JSON only, which deterministic code validates and compiles into scene graphs, activities and asset requirements. |
| **Kiro Crew orchestration** | We repurposed Crew as the generation engine itself. The conductor dispatches five specialist workers in rounds from a requirement queue, tracks them in a work ledger, plans first with no provider spend, then generates after approval. Finished work is cached, so re-runs make no provider calls. |

## Architecture

<p align="center">
  <img src="docs/images/architecture.png" alt="Read2Reality architecture: Kiro Crew conductor and five workers generating a validated experience package for the Quest 3S runtime" width="900" />
</p>

| Path | Contents |
|---|---|
| `apps/companion` | Parent web app: scan, review, generate, progress, flashcards |
| `apps/xr-runtime` | Quest 3S mixed reality experience |
| `packages/shared` | Shared types and constants |
| `packages/generation-engine` | Story analysis and scene planning |
| `packages/xr-behaviors` | Pure, tested runtime logic |
| `services/backend` | API, generation steps, custom MCP server and Crew adapter |

## Documentation

- [Technical reference](docs/technical-reference.md): CLI commands, budgets, runtime details and known limitations
- [Feature specs](.kiro/specs/) and [steering documents](.kiro/steering/)

## License

Read2Reality is open source under the [MIT License](LICENSE).
