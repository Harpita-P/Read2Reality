<div align="center">

# Read2Reality

### Helping parents bring any story to life for neurodivergent children through multisensory spatial experiences that spark curiosity.

<img src="docs/images/thumbnail.png" alt="Read2Reality: dynamic mixed reality learning experiences, built with Kiro" width="720" />

*Built for **Kiroween 2026** in the **Frankenstein** category.*

[Quick Start](#quick-start---3-step-setup) · [What Can You Do?](#what-can-you-do) · [The Frankenstein Fusion](#the-frankenstein-fusion) · [Built with Kiro](#built-with-kiro) · [Technical Architecture & Experimentation](#technical-architecture--experimentation) · [Documentation](#documentation) · [License](#license)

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

**How do you combine spatial computing, multimodal intelligence, generative 3D and agentic orchestration to transform ordinary storybooks into interactive mixed reality experiences?**

Read2Reality brings together seven distinct technological domains within a unified, dynamically orchestrated generation pipeline, bridging digital content, semantic understanding and physical interaction.

| Technology Domain | Technical Implementation |
|---|---|
| **Mixed Reality & Spatial Computing** — IWSDK, WebXR | Browser-based mixed reality runtime with immersive passthrough, optical hand tracking, spatial interactions and real-time activity evaluation. |
| **Multimodal AI & Vision** — Gemini | Schema-constrained multimodal analysis extracts textual content and visual attributes from storybook pages, preserving the visual context for downstream generation. |
| **NLP & Semantic Understanding** | Structured semantic analysis identifies entities, actions, relationships and vocabulary, establishing the contextual foundation for spatial generation and interactive learning activities. Real-time speech understanding normalizes live transcripts and tracks the child's reading against the sentence word by word, giving immediate word-level pronunciation feedback. |
| **Semantic Scene Construction** — Scene Graphs, ECS | Semantic relationships are compiled into metric spatial layouts through deterministic validation, geometric constraints and spatial reasoning, with runtime entities managed through an Entity Component System. |
| **Generative 3D & Geometry** — Meshy AI, glTF | MCP-integrated generative 3D pipeline incorporating model refinement, asset optimization, contextual caching and procedural geometry for interactive spatial content. |
| **Speech & Generative Audio** — ElevenLabs, Gemini | Multisensory audio pipeline integrating synchronized narration, contextual sound effects, real-time speech recognition and story-grounded character conversations with agent guardrails. |
| **Multi-Agent Orchestration** — Kiro Crew, MCP | Unconventional repurposing of Kiro Crew’s conductor-worker architecture for autonomous spatial experience generation, leveraging dynamic delegation, specialized agents, role-scoped MCP tools and deterministic execution guardrails. |

### Kiro Crew as the generation engine

Kiro Crew is built to coordinate coding work. We repurposed its conductor-worker architecture as the engine that generates the experience itself.

<p align="center">
  <img src="docs/images/kiro-crew-generation.png" alt="Kiro Crew generation screen: the Kiro Conductor at 81% coordinating five agents, with Storybook Analyst, Scene Architect and Asset Generator done, Sound Designer active and Persona Designer queued" width="750" />
</p>

- **Conductor–Worker Architecture:** One conductor orchestrates five specialized workers — Storybook Analyst, Scene Architect, Asset Generator, Sound Designer and Persona Designer.
- **Dynamic Delegation:** Requirement-driven task allocation with a shared work ledger tracking execution and completion.
- **Two-Phase Execution:** Structured planning followed by guarded asset and audio generation.
- **Deterministic Compilation:** Agent-generated structured outputs are validated and compiled into spatial layouts, with deterministic control over coordinates and learner-facing content.

## **Built with Kiro**

Kiro’s spec-driven development environment enabled us to accelerate the engineering of Read2Reality through structured feature specifications, persistent architectural context, automated correctness testing and MCP integrations, maintaining technical consistency across a complex, multi-technology codebase.

| **Kiro Feature** | **How We Leveraged It** |
|---|---|
| **Spec-Driven Development** | [11 comprehensive feature specs](.kiro/specs/), approximately 100 requirements and 346 completed implementation tasks, with structured technical designs and correctness properties driving modular development. |
| **Steering Documents** | Three persistent [steering documents](.kiro/steering/) defining product requirements, architectural boundaries, technology standards and engineering constraints across development sessions. |
| **Property-Based Testing** | 91 fast-check properties across 34 test files validating spatial placement, semantic scene construction, experience packaging, reading feedback and interaction logic. |
| **MCP Integrations** | Official [Meshy MCP integration](.kiro/settings/mcp.json) for generative 3D prototyping, alongside a custom MCP server exposing 17 role-scoped tools with guarded execution, budget controls and asset caching. |
| **Kiro CLI — Headless Execution** | [Custom agent configurations](.kiro/agents/) enabling programmatic execution for semantic analysis, spatial planning and character persona generation through schema-validated structured outputs. |
| **Kiro Crew — Multi-Agent Orchestration** | Unconventional repurposing of Crew's conductor-worker architecture for end-to-end spatial experience generation, leveraging dynamic delegation, specialized workers, work-ledger coordination and two-phase execution. |

## Technical Architecture & Experimentation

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
