# Read2Reality — Repository Structure

## Monorepo Layout

```
Read2Reality/
├── apps/
│   ├── companion/          # Mobile web app — page scanning, parent dashboard, flashcard review
│   └── xr-runtime/         # Meta Quest 3S WebXR experience — Three.js scenes, hand tracking, speech
├── packages/
│   ├── shared/             # Types, constants, and utilities used across apps and services
│   ├── generation-engine/  # Story analysis, scene & interaction planning (Kiro CLI agents), later OCR and asset generation
│   └── xr-behaviors/       # Validated, pure runtime helpers (e.g. spoken-answer matching) consumed by xr-runtime
├── services/
│   └── backend/            # Node.js API — session management, asset caching, Supabase sync
├── .kiro/
│   ├── steering/           # Product, tech, and structure steering documents
│   ├── specs/              # Feature specs (created per feature, not upfront)
│   ├── agents/             # Custom CLI V3 agents (headless generation, validation)
│   ├── hooks/              # Kiro IDE hooks (JSON, managed via Kiro hook tooling)
│   └── settings/           # MCP configuration
└── docs/
    ├── images/             # README thumbnail and architecture diagram
    └── technical-reference.md  # CLI usage, generation modes and per-feature notes
```

## Package Responsibilities

**`apps/companion`** — React PWA. Handles camera capture, OCR submission, session creation, vocabulary progress display, and flashcard export. Communicates with the backend over REST and Supabase Realtime.

**`apps/xr-runtime`** — React + Three.js WebXR app targeting Meta Quest 3S via the Meta Immersive Web SDK. Receives a validated scene graph from the generation engine, loads generated experience packages and renders them sentence by sentence (`stage/`, `director/`, `audio/`, `ui/`, `experience/`) in Read & Explore mode with hand tracking. The four vocabulary activities and speech recognition are later specs. No character animation in the MVP.

**`packages/shared`** — TypeScript types for the scene graph, vocabulary entries, session state, and API contracts. No runtime dependencies. Imported by all other packages.

**`packages/generation-engine`** — Stateless pipeline: story text → deterministic segmentation → `analyzeStory` (`storybook-analyst` agent) → `planScene` (`scene-architect` agent: validated intent → deterministic compiler → per-sentence scene configurations, activities, asset and sound requirements) → `toSceneGraph`. OCR is a later step. Asset and sound generation (Meshy, ElevenLabs) live in `services/backend/src/generation/` and are driven by `npm run generation`; working state goes to the gitignored `.generation/` and `experiences/` folders.

**`packages/xr-behaviors`** — Discrete, pure, testable runtime helpers, currently `matchesSpokenAnswer` for See & Speak (word identification, rejects negated answers such as "that's not a cat"), plus the experience logic (package validation, placement) and reading logic (text spans, highlights, relevance). Each helper is validated with Vitest + fast-check before the runtime consumes it.

**`services/backend`** — Currently the generation module (`src/generation/`), crew agent templates (`crew-agents/`), the `npm run generation` CLI and the dev experience serving route (`src/serving/`, `/api/experiences`). Planned: Node.js Express (or Hono) service. Owns asset caching (keyed on book + entity hash, shared across sentences and pages), session persistence, Supabase writes, and Meshy MCP proxy.

**`.kiro/agents/`** — Custom CLI V3 agent definitions. All Kiro agent artifacts live here under official Kiro config paths.

**`.kiro/hooks/`** — Kiro IDE hook JSON files. Created and managed via Kiro hook tooling, not by hand.

## Conventions

- Per-page extras (one talk character, one sound character, two discoveries, five spellings) are capped in `packages/generation-engine` (`planning/pageCaps.ts`, `planning/extraWords.ts`, `conversation/personas.ts`), not in the apps.
- Shared types are the source of truth for cross-package contracts; never duplicate them.
- Asset generation is always routed through the backend cache layer — apps never call Meshy directly.
- Cached assets are keyed on book + entity hash and are reused across any sentence or page that references the same entity.
- Behavior commands in `xr-behaviors` need essential tests or a typecheck before `xr-runtime` uses them; add property-based tests where genuinely valuable.
- Specs in `.kiro/specs/` are written per feature as work begins, not upfront.
- Keep the Kiro usage record outside the public repository; track meaningful Kiro feature use for the submission writeup.
