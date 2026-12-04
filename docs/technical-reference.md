
# Read2Reality — Technical Reference

Read2Reality is an agentic mixed reality platform that dynamically generates interactive spatial learning experiences through multimodal intelligence, semantic scene construction, generative 3D, speech processing and multi-agent orchestration.

## 1. System Architecture

![Read2Reality Architecture](images/architecture.png)

The architecture separates agentic experience generation from deterministic spatial compilation and mixed reality execution.

| Component | Responsibility |
| :--- | :--- |
| Parent Companion | Content capture, experience customization, generation management and learning analytics |
| Multimodal Intelligence | Storybook content extraction and visual context analysis |
| Agentic Orchestration Engine | Kiro Crew-based coordination of specialized generation agents |
| Semantic Scene Compiler | Structured scene construction, geometric validation and spatial reasoning |
| Multimodal Generation Engine | Contextual 3D assets, narration, pronunciation, sound effects and character personas |
| Experience Packaging | Asset manifests, scene configurations and runtime-ready experience packages |
| XR Runtime | Mixed reality rendering, hand tracking, spatial interactions and learning activities |

## 2. Technology Stack

| Technology | Application |
| :--- | :--- |
| Kiro IDE | Spec-driven development, steering, MCP and property-based testing |
| Kiro CLI | Headless execution and custom agent integration |
| Kiro Crew | Multi-agent spatial experience generation |
| Gemini | Multimodal content analysis and conversational intelligence |
| Meshy AI | Generative 3D asset creation |
| ElevenLabs | Speech recognition, voice synthesis, narration and sound generation |
| IWSDK | Interactive mixed reality development |
| WebXR | Browser-based immersive XR execution |
| Three.js | 3D rendering and scene management |
| glTF / GLB | 3D asset representation |
| TypeScript | Application and generation infrastructure |
| React | Parent companion interface |
| Node.js | Backend services and generation execution |
| Vite | Development servers and application tooling |
| Vitest & fast-check | Unit, integration and property-based testing |

## 3. Repository Structure

Read2Reality uses a modular TypeScript monorepo with npm workspaces.

| Directory | Contents |
| :--- | :--- |
| `apps/companion/` | Parent companion web application |
| `apps/xr-runtime/` | Meta Quest 3S mixed reality runtime |
| `packages/shared/` | Shared types, contracts, schemas and constants |
| `packages/generation-engine/` | Semantic analysis, scene planning and deterministic compilation |
| `packages/xr-behaviors/` | Device-independent interaction and runtime logic |
| `services/backend/` | API, generation services, MCP server and Crew adapter |
| `.kiro/agents/` | Custom Kiro agent configurations |
| `.kiro/specs/` | Feature requirements, technical designs and implementation tasks |
| `.kiro/steering/` | Product, technology and architectural steering documents |
| `.kiro/settings/` | MCP configurations |
| `scripts/` | Development and generation utilities |
| `docs/` | Technical documentation and architecture diagrams |
| `site/` | Public-facing project website |

## 4. Getting Started

### Prerequisites

- Node.js 24 (tested on macOS)
- Kiro CLI and Kiro Crew
- Meta Quest 3S
- USB data cable
- Android Platform Tools (ADB)
- Meshy API key
- ElevenLabs API key
- Google Gemini API key

### Step 1 — Install and Configure

```bash
git clone https://github.com/Harpita-P/Read2Reality.git
cd Read2Reality

npm install
cp .env.example .env
```

Configure your API keys in the root `.env` file:

```dotenv
MESHY_API_KEY=your-meshy-key
ELEVENLABS_API_KEY=your-elevenlabs-key
GEMINI_API_KEY=your-gemini-key
```

Initialize Kiro Crew and install the Read2Reality agent configurations:

```bash
kirocrew setup
npm run generation -- install-agents
```

Keep API credentials private. The `.env` file is excluded from version control.

### Step 2 — Launch Read2Reality

```bash
npm run stack
```

This launches the complete local application stack.

| Service | Address |
| :--- | :--- |
| Backend API | `127.0.0.1:8787` |
| Parent Companion | `https://<LAN-IP>:5174` |
| XR Runtime | `https://localhost:5173` |

The terminal displays the companion URL and pairing QR code. Connect your phone to the same local network and scan the QR code to access the companion application.

Accept the local development certificate when prompted.

### Step 3 — Connect Your Headset

Enable developer mode and USB debugging on your Meta Quest 3S, connect it to your computer and run:

```bash
adb devices
adb reverse tcp:5173 tcp:5173
```

Open the following address in Quest Browser:

```text
https://localhost:5173/
```

Accept the local development certificate if prompted.

Generate an experience through the companion application, select **Open your story** in the Quest lobby and enter the mixed reality experience.

![Read2Reality Headset Pairing](images/quest-pairing.png)

## 5. Multimodal Content Processing

The parent companion accepts photographed storybook pages, uploaded images and manually entered text.

Gemini performs structured multimodal analysis to extract:

- Story text and sentence boundaries
- Illustration attributes
- Visual context
- Relevant objects and characters

Parents can review and edit the extracted content before generation.

Confirmed visual context informs downstream semantic analysis, asset generation and spatial planning.

## 6. Agentic Orchestration with Kiro Crew

Read2Reality integrates Kiro Crew directly into its generation architecture, repurposing its conductor-worker model for end-to-end spatial experience generation.

![Kiro Crew Generation](images/kiro-crew-generation.png)

### Agent Responsibilities

| Agent | Responsibility |
| :--- | :--- |
| Conductor | Dynamic delegation, requirement coordination and experience packaging |
| Storybook Analyst | Semantic analysis, vocabulary extraction and contextual relationships |
| Scene Architect | Spatial scene planning and interactive activity construction |
| Asset Generator | Contextual 3D asset generation and reuse |
| Sound Designer | Narration, contextual sounds and pronunciation generation |
| Persona Designer | Context-grounded character persona generation |

### Two-Phase Execution

**Phase 1 — Planning**

- Storybook analysis
- Semantic entity extraction
- Scene and interaction planning
- Asset and audio requirement identification
- Word discovery and character persona planning
- Generation requirement estimation

**Phase 2 — Generation**

- Contextual 3D asset generation
- Narration and sound generation
- Character speech preparation
- Structured output validation
- Experience packaging

Kiro Crew coordinates specialized workers through dynamic delegation and its work ledger.

The underlying TypeScript generation services maintain a separate execution ledger, provider budgets, asset caching and validated generation outputs.

### Custom Agents & Headless Execution

Read2Reality also leverages Kiro CLI's headless execution capabilities for programmatic agent invocation and structured semantic outputs.

Workspace agent configurations are located in `.kiro/agents/`, while Crew-specific configurations are maintained in `services/backend/crew-agents/`.

## 7. Semantic Scene Construction

The semantic generation pipeline transforms natural language into structured spatial representations.

The Storybook Analyst identifies entities, actions, vocabulary and contextual relationships. The Scene Architect then proposes scene composition, entity attributes, spatial relationships and interaction requirements.

Deterministic compilation translates these structured outputs into metric spatial layouts.

The compiler manages:

- Entity coordinates and dimensions
- Relative spatial relationships
- Geometric constraints
- Scene boundaries
- Entity relevance
- Interaction requirements
- Learner-facing activity prompts

This architecture combines agentic semantic intelligence with deterministic geometric validation.

## 8. Generative 3D & Geometry

Read2Reality integrates Meshy for contextual 3D asset generation.

The generation pipeline supports:

- Context-aware asset prompts
- GLB model generation
- Model refinement and optimization
- Contextual asset caching
- Asset reuse across sentences
- Procedural geometry for interactive activities
- Asset manifest generation

Generated models are validated and packaged before being loaded into the XR runtime.

Procedural geometry complements generated assets for interactive letter blocks, spatial markers and learning activities.

## 9. Speech & Generative Audio

ElevenLabs powers the application's multisensory audio capabilities.

| Feature | Implementation |
| :--- | :--- |
| Read Aloud | Sentence narration with synchronized word-level highlighting |
| Word Pronunciation | Generated pronunciation clips associated with individual entities |
| Contextual Audio | Sound effects associated with storybook objects and characters |
| Reading Practice | Real-time speech recognition through ElevenLabs Scribe |
| Character Conversations | Speech recognition and character-specific voice synthesis |

Audio assets are generated, cached and packaged through the multimodal generation pipeline.

The runtime coordinates audio playback, narration and microphone state to maintain consistent interactions.

## 10. Character Conversations

Eligible storybook characters receive dynamically generated AI personas based on the semantic context of the story.

Kiro participates in persona generation, Gemini handles live conversational responses, and ElevenLabs provides speech recognition and voice synthesis.

The conversation architecture incorporates:

- Character-specific persona definitions
- Story-grounded conversational context
- Voice selection
- Structured response validation
- Conversation turn limits
- Parent-controlled enablement
- Pregenerated fallback responses

AI-generated facts and responses should be reviewed by parents. Conversational guardrails support contextual consistency but do not guarantee accuracy.

## 11. Mixed Reality Runtime

The XR runtime is built using IWSDK and WebXR, enabling browser-based immersive passthrough and optical hand tracking on Meta Quest 3S.

### Runtime Components

| Component | Responsibility |
| :--- | :--- |
| SceneDirector | Sentence navigation and scene lifecycle management |
| SentenceStage | Construction and presentation of sentence-specific entities |
| GlbLoader | 3D asset loading and resource management |
| InteractionSystem | Hand-tracked object interactions |
| SoundPlayer | Contextual audio playback |
| SpeechRecognizer | Provider-independent speech recognition interface |
| ChallengeSystem | Interactive activity evaluation |
| PerformanceSystem | Runtime performance monitoring |

An Entity Component System (ECS) manages spatial entities and their interaction behaviors.

### Immersive Reading

The runtime presents sentence-specific 3D scenes alongside narration and word highlighting. Learners can touch, grab and explore generated objects, hear associated pronunciations and discover contextual sounds.

### Interactive Vocabulary Activities

| Activity | Interaction |
| :--- | :--- |
| Spatial Placement & Grouping | Position objects according to spatial relationships |
| 3D Word Building | Assemble interactive letter blocks to form words |
| Listen & Identify | Identify an object through its associated sound |
| Color & Paint | Select and apply colors to generated 3D objects |

Activities are selected dynamically based on the semantic context of the reading material.

### Reading Practice

Live speech transcripts are normalized and matched against the current sentence, providing immediate word-level reading feedback.

## 12. Parent Companion & Learning Analytics

The companion web application provides a unified interface for managing personalized learning experiences.

Its primary capabilities include:

- Storybook content capture
- Content review and editing
- Experience customization
- Live generation progress
- Headset pairing
- Experience management
- Vocabulary tracking
- Learning activity summaries
- Per-skill progress visualization

Learning activity results are stored locally and used to identify vocabulary requiring further practice.

The dashboard provides a practice overview rather than a formal educational assessment.

## 13. Backend Architecture

The backend coordinates the application stack through a local API service.

Core responsibilities include:

- Multimodal content processing
- Generation job management
- Crew orchestration
- Provider integrations
- Experience package serving
- Speech token generation
- Character conversation services
- Learning progress storage

Generation progress is communicated through Server-Sent Events (SSE), combining Crew work-ledger events and generation state updates.

The companion and XR runtime communicate with the backend through same-origin Vite API proxies.

Pairing tokens, request validation, rate limits and guarded provider execution support controlled access within the local development environment.

## 14. MCP Integrations

### Meshy MCP

Read2Reality uses the official Meshy MCP integration for generative 3D prototyping and asset generation.

The workspace configuration is located at:

`.kiro/settings/mcp.json`

After installing dependencies and configuring the Meshy API key, open the repository in Kiro IDE to access the integration.

### Custom Generation MCP Server

Read2Reality implements a custom MCP server exposing 17 role-scoped generation tools.

These tools provide controlled access to:

- Semantic analysis submission
- Scene planning submission
- Generation requirement management
- 3D asset generation
- Audio generation
- Narration generation
- Experience packaging

Provider execution is handled through guarded TypeScript services, separating agent reasoning from external API execution.

## 15. Experience Packaging & Storage

Generated experiences are packaged into structured runtime-ready representations containing:

- Scene configurations
- Semantic entity definitions
- Interactive activity specifications
- 3D asset manifests
- Audio manifests
- Character personas
- Experience metadata

Generated experiences are stored locally under `experiences/`.

Generation ledgers, caches and learning activity data are stored under `.generation/`.

These directories are excluded from version control because their contents are generated locally.

## 16. Development with Kiro

Read2Reality was engineered using Kiro's spec-driven development environment, persistent steering context, custom agents, MCP integrations and property-based testing.

| Development Capability | Implementation |
| :--- | :--- |
| Feature Specifications | 11 comprehensive specs |
| Structured Requirements | Approximately 100 requirements |
| Implementation Tasks | 346 completed tasks |
| Steering Documents | 3 persistent documents |
| Property-Based Testing | 91 fast-check properties across 34 test files |
| Custom MCP | 17 role-scoped tools |

Explore the implementation:

- [Feature Specifications](../.kiro/specs/)
- [Steering Documents](../.kiro/steering/)
- [Custom Agents](../.kiro/agents/)
- [MCP Configuration](../.kiro/settings/mcp.json)

## 17. Development Commands

| Command | Purpose |
| :--- | :--- |
| `npm install` | Install dependencies |
| `npm run stack` | Launch the complete application |
| `npm run api` | Launch the backend independently |
| `npm run build` | Build TypeScript workspaces |
| `npm run test` | Run automated tests |
| `npm run test:watch` | Run tests in watch mode |
| `npm run typecheck` | Validate TypeScript types |
| `npm run typecheck:tests` | Validate test types |
| `npm run generation -- install-agents` | Install Crew agent configurations |

### XR Runtime Development

```bash
npm --workspace=apps/xr-runtime run dev
```

### XR Production Build

```bash
npm --workspace=apps/xr-runtime run build
```

### Open a Generated Experience

```text
https://localhost:5173/?book=<bookId>&page=<pageId>
```

### Open the XR Test Scene

```text
https://localhost:5173/?testscene=1
```

## 18. Operational Notes

Read2Reality runs as a local application stack. Experience generation requires configured provider accounts, API credentials, network access and sufficient generation allowances.

Generated content is produced dynamically and may require parental review. Page content and speech requests are processed by the applicable external AI providers. Obtain appropriate permissions and parental consent before using the application with children.

Keep API credentials and local pairing tokens private, and operate the development stack within a trusted network.

Read2Reality is a learning support application, not a clinical intervention or formal educational assessment.

## License

Read2Reality is open source under the [MIT License](../LICENSE). Third-party libraries, content and generated assets may be subject to separate terms.
