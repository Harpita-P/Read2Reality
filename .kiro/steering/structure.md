# WonderPages XR — Repository Structure

## Monorepo Layout

```
wonderpages-xr/
├── apps/
│   ├── companion/          # Mobile web app — page scanning, parent dashboard, flashcard review
│   └── xr-runtime/         # Meta Quest 3S WebXR experience — Three.js scenes, hand tracking, speech
├── packages/
│   ├── shared/             # Types, constants, and utilities used across apps and services
│   ├── generation-engine/  # OCR extraction, multimodal AI, scene graph construction, Meshy orchestration
│   └── xr-behaviors/       # Validated, reusable behavior commands consumed by xr-runtime
├── services/
│   └── backend/            # Node.js API — session management, asset caching, Supabase sync
├── .kiro/
│   ├── steering/           # Product, tech, and structure steering documents
│   ├── specs/              # Feature specs (created per feature, not upfront)
│   ├── agents/             # Custom CLI V3 agents (headless generation, validation)
│   ├── hooks/              # Kiro IDE hooks (JSON, managed via Kiro hook tooling)
│   └── settings/           # MCP configuration
└── docs/
    └── hackathon/          # Kiro usage log and submission notes
```

## Package Responsibilities

**`apps/companion`** — React PWA. Handles camera capture, OCR submission, session creation, vocabulary progress display, and flashcard export. Communicates with the backend over REST and Supabase Realtime.

**`apps/xr-runtime`** — React + Three.js WebXR app targeting Meta Quest 3S via the Meta Immersive Web SDK. Receives a validated scene graph from the generation engine, renders 3D assets, drives animations, and handles hand-tracked word interactions and speech recognition.

**`packages/shared`** — TypeScript types for the scene graph, vocabulary entries, session state, and API contracts. No runtime dependencies. Imported by all other packages.

**`packages/generation-engine`** — Stateless pipeline: page scan → OCR → sentence segmentation → entity extraction → scene graph → Meshy asset requests → cached asset resolution. Exposes a single `generateScene(page)` function.

**`packages/xr-behaviors`** — Discrete, testable behavior commands (appear, animate, highlight, speak, reward). Each command has a defined input schema and is validated with Vitest + fast-check before the runtime consumes it.

**`services/backend`** — Node.js Express (or Hono) service. Owns asset caching (keyed on book + entity hash, shared across sentences and pages), session persistence, Supabase writes, and Meshy MCP proxy.

**`.kiro/agents/`** — Custom CLI V3 agent definitions. All Kiro agent artifacts live here under official Kiro config paths.

**`.kiro/hooks/`** — Kiro IDE hook JSON files. Created and managed via Kiro hook tooling, not by hand.

## Conventions

- Shared types are the source of truth for cross-package contracts; never duplicate them.
- Asset generation is always routed through the backend cache layer — apps never call Meshy directly.
- Cached assets are keyed on book + entity hash and are reused across any sentence or page that references the same entity.
- Behavior commands in `xr-behaviors` must have passing property-based tests before they are used in `xr-runtime`.
- Specs in `.kiro/specs/` are written per feature as work begins, not upfront.
- The `docs/hackathon/` Kiro usage log is updated whenever a Kiro feature is used in a meaningful way.
