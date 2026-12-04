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

- [Node.js](https://nodejs.org/?utm_source=chatgpt.com) 24 (tested version)

- [Kiro CLI](https://kiro.dev?utm_source=chatgpt.com) and Kiro Crew `kirocrew setup`)

- Meta Quest 3S, USB data cable and [Android Platform Tools (ADB)](https://developer.android.com/tools/releases/platform-tools?utm_source=chatgpt.com)

- API keys for [Meshy](https://www.meshy.ai?utm_source=chatgpt.com), [ElevenLabs](https://elevenlabs.io?utm_source=chatgpt.com) and [Google Gemini](https://ai.google.dev?utm_source=chatgpt.com) 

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

1. **Create it on your phone.** Scan the QR code, accept the certificate warning, then scan or upload a page and follow the steps to generate it.

2. **Connect the Quest.** Plug it in by USB and run `adb reverse tcp:5173 tcp:5173`.

3. **Enter the story.** In Quest Browser, open `https://localhost:5173/`, tap **Open your story**, then **Enter XR**.

There is no wireless launch yet. Generation uses real credits on Meshy, ElevenLabs and Kiro, and the companion shows an estimate first.

## The Frankenstein Fusion

Seven technology domains, stitched into one pipeline that goes from a photo of a page to a hand-tracked 3D world.

| Domain | How it contributes |
|---|---|
| **Multimodal AI & Vision**<br/>Gemini | Reads the printed text and illustration details from a page photo. |
| **Semantic Scene Construction**<br/>Scene Graphs, ECS | Turns each sentence into a validated scene graph. The runtime builds it as entities and systems. |
| **Generative 3D & Geometry**<br/>Meshy AI, glTF | Generates a glTF model for each character and object. Letters for word building are procedural geometry. |
| **Mixed Reality & Spatial Computing**<br/>IWSDK, WebXR | Runs the experience in the Quest 3S browser with hand tracking, grabbing and placement. |
| **Speech & Generative Audio**<br/>ElevenLabs, Gemini | Creates sound effects, narration and character voices, tracks the child's reading aloud, and answers questions in character. |
| **NLP & Semantic Understanding** | Extracts entities, actions, relationships and vocabulary from the story, so each word links to a thing the child can see and touch. |
| **Multi-Agent Orchestration**<br/>Kiro Crew, MCP | A conductor coordinates specialist agents and guarded generation tools to build the whole experience. |

### Kiro Crew as the generation engine

Kiro Crew is built to coordinate coding work. We repurposed its conductor-worker architecture as the engine that generates the experience itself.

<p align="center">
  <img src="docs/images/kiro-crew-generation.png" alt="Kiro Crew generation screen: the Kiro Conductor at 81% coordinating five agents, with Storybook Analyst, Scene Architect and Asset Generator done, Sound Designer active and Persona Designer queued" width="750" />
</p>

- **Six agents.** One conductor and five specialized workers: Storybook Analyst, Scene Architect, Asset Generator, Sound Designer and Persona Designer.

- **Dynamic delegation.** The conductor reads a queue of requirements for the page and dispatches workers as needed, with a work ledger tracking completion.

- **Plan, then generate.** Crew plans first with no provider spend. After the parent approves the estimate, it generates models, sounds and narration.

- **Agents propose, code decides.** Agents return structured output that deterministic code validates. Code owns all coordinates and child-facing text.

### How each service is integrated

| Integration | How it connects | Role |
|---|---|---|
| **Meshy** | The official Meshy MCP server, called through an MCP client | 3D model generation |
| **Custom MCP server** | Our own server, `wonderpages-generation`, built on the MCP SDK | Gives each Crew worker only the tools for its role. Paid steps behind it run through a ledger with budgets, approvals and a cache, so nothing is paid for twice. |
| **Gemini** | Direct REST calls from the backend | Page reading and live character replies |
| **ElevenLabs** | Direct REST calls from the backend, plus a browser speech connection using a short-lived token | Sound effects, narration, voices and speech recognition |

## Built with Kiro

| Kiro feature | How we used it |
|---|---|
| **11 feature specs** | Each spec in `.kiro/specs/`](.kiro/specs/) has requirements, design and tasks, from the XR runtime to parent flashcards. |
| **Steering documents** | [Product, structure and tech steering](.kiro/steering/) kept every session within the product's scope and constraints. |
| **Property-based testing** | fast-check properties cover validators, placement, reading and answer matching. Run `npx vitest run`. |
| **MCP integrations** | The official Meshy MCP server in `.kiro/settings/mcp.json`](.kiro/settings/mcp.json), plus our custom MCP server for Crew workers. |
| **Kiro CLI, headless** | Custom agents in `.kiro/agents/`](.kiro/agents/) run through `kiro-cli` for story analysis and scene planning. |
| **Kiro Crew orchestration** | A conductor and five workers generate each experience end to end. |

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

The API binds to loopback and requires a pairing token. Generated files and vocabulary progress stay in the gitignored `.generation/` folder.

## Documentation

- [Technical reference](docs/technical-reference.md): CLI commands, budgets, runtime details and known limitations

- [Feature specs](.kiro/specs/) and [steering documents](.kiro/steering/)

### Troubleshooting

| Problem | Fix |
|---|---|
| `npm run stack` reports a port is in use | The message names the process holding the port. Stop it and run again. The stack never stops other processes. |
| `CREW_NOT_INSTALLED` | Run `kirocrew setup`, then `npm run generation -- install-agents`. |
| Meshy MCP server does not connect in Kiro | Check the MCP output log. See "Meshy MCP integration" in the [technical reference](docs/technical-reference.md). |
| Page photos are not read | Set `GEMINI_API_KEY` in `.env`. Typed text works without it. |
| Quest cannot open the page | Reconnect USB and run `adb reverse tcp:5173 tcp:5173` again. |

## License

Read2Reality is open source under the [MIT License](LICENSE).
