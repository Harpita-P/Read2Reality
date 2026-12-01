# WonderPages XR — Technology

## Stack

| Layer | Technology |
|---|---|
| Language | TypeScript throughout |
| UI framework | React |
| Backend runtime | Node.js |
| XR rendering | Three.js, WebXR Device API, Meta Immersive Web SDK |
| 3D asset generation | Meshy API via MCP |
| Procedural geometry | Three.js (simple objects that don't warrant Meshy) |
| OCR + multimodal AI | Vision-capable LLM (page scan extraction) |
| Speech | Web Speech API (recognition + synthesis) — **unverified on Quest Browser**; cloud speech-to-text (e.g. Whisper via backend) is the fallback. Needed for See & Speak; not yet integrated |
| Sound effects | ElevenLabs Text-to-Sound Effects via REST from a TypeScript step (key from `.env`), separate from planning |
| Generation orchestration | Direct_Mode (TypeScript) or Crew_Mode (`wonderpages-conductor`); run with `npm run generation`; budgets and approvals in `.generation/<bookId>/run.json` |
| 3D letters | Three.js procedural geometry (never Meshy) |
| Persistence & sync | Supabase (Postgres + Realtime) |
| Testing | Vitest, fast-check (property-based) |

## Kiro Integration

- **IDE**: spec-driven development, steering documents, hooks, Powers, property-based test generation.
- **CLI V3**: headless experience generation pipelines and specialized custom agents.
- **Crew**: persistent multi-agent orchestration for long-running generation and sync tasks.
- **MCP**: Meshy 3D asset generation, discovery, and XR experience validation tooling.

## Key Constraints

- Verify untested third-party integrations (Meshy, Meta Immersive Web SDK, Web Speech API on Quest Browser) with minimal spikes before building on them.
- Minimize unnecessary agent credit consumption; prefer deterministic code over LLM calls where behavior is fully predictable.
- Asset caching is mandatory — cache by entity ID so the same asset is reused across sentences, pages, and sessions. Never regenerate an asset that is already cached for the same book and entity hash.
- Character continuity: once a character asset is generated for a session, reuse it for all subsequent appearances regardless of which sentence or page references it.
- Dynamic generation, not authoring: no book-specific hand-crafted content anywhere in the codebase.
