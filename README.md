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
| **Multimodal AI & Vision**<br/>Gemini | Gemini reads each page photo in one schema-constrained call and returns two things: the printed sentences, and a typed description of the illustration (characters, objects and settings, with colors, size and features). The parent confirms or edits that description before it reaches the Storybook Analyst as quoted data, so generated models match the book's art. The story itself comes only from the text, never from the image. |
| **Semantic Scene Construction**<br/>Scene Graphs, ECS | We treat the page as a physical space. Each sentence compiles to a metric stage with named anchors, a reach box and a height limit, so everything lands where a child can touch it. The Scene Architect only proposes entities and relations like on, under or behind. A compiler resolves the coordinates, checks footprints and enforces per-page caps, and it rejects a plan that doesn't fit instead of guessing. The validated graph loads in the headset as ECS entities and systems. |
| **Generative 3D & Geometry**<br/>Meshy AI, glTF | Each new character or object gets a Meshy preview and refine pass, run through the official Meshy MCP server from a guarded step. Generation is the expensive part, so models are cached by book and entity and reused across sentences, pages and sessions. Oversized GLBs are optimized before they are rejected. Letters and paint palettes are simple enough to build as procedural Three.js geometry, so they never cost a Meshy credit. |
| **Mixed Reality & Spatial Computing**<br/>IWSDK, WebXR | An IWSDK world runs in Quest Browser as a WebXR passthrough session with hand tracking, so a child works with the story using bare hands. One interaction system turns hands into poke and grab events and recovers from tracking loss. Each activity then judges those events against the scene graph: placement relations, sound-to-entity matches, letters in slots or a chosen color. |
| **Speech & Generative Audio**<br/>ElevenLabs, Gemini | ElevenLabs covers sound effects, narration and character voices. Narration timestamps drive word-by-word highlighting, and each entity gets a short name clip for touch-to-hear. Live reading uses Scribe realtime with a single-use token, and a small pure tracker matches the transcript to the sentence. Characters answer through Gemini with a short, schema-bound reply that is validated first, with a pregenerated fallback line so a child never sees an error. |
| **NLP & Semantic Understanding** | The Storybook Analyst turns each page into a schema-bound analysis: entities, actions, relationships and vocabulary with part of speech and exact surface form, such as "pecked". That one analysis drives everything downstream, including which assets to generate, which words to spell and which characters can talk. Validators check every field first, so nothing unvalidated reaches the child. |
| **Multi-Agent Orchestration**<br/>Kiro Crew, MCP | A Crew conductor runs a plan phase with no spend, then generates after the parent approves. Seed tools hand it the exact text to dispatch and submit tools reject any deviation, which keeps the agents on script. Each worker gets only its own slice of our custom MCP server's tools. Paid steps reserve budget under a file lock and cache their results, and an uncertain outcome is never retried automatically, so a page is never paid for twice. Up to two workers run at once. |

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
| **Steering documents** | Three [steering documents](.kiro/steering/) (product, structure and tech) fixed the scope, package boundaries and hard constraints for every session, such as per-page limits and asset caching. |
| **Property-based testing** | 91 fast-check properties across 34 test files verify scene-plan validators, placement rules, package validation, the reading tracker and spoken-answer matching. Run `npx vitest run`. |
| **MCP integrations** | The official Meshy MCP server ([`.kiro/settings/mcp.json`](.kiro/settings/mcp.json)) generates 3D models through an MCP client. Our custom MCP server, `wonderpages-generation`, exposes 17 role-scoped tools to the conductor, asset and sound workers. Paid steps behind it run through a ledger with budgets, approvals and a cache. |
| **Kiro CLI, headless** | Custom agents in [`.kiro/agents/`](.kiro/agents/) run headlessly through `kiro-cli` for story analysis, scene planning and character personas. They return structured JSON that is validated and compiled into scene graphs, activities and asset requirements. |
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
