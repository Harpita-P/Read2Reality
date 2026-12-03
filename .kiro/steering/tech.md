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
| Conversational inference | Gemini API (`generateContent`, `gemini-3.5-flash-lite` by default, `CONVERSATION_MODEL` override, `GEMINI_API_KEY`) for live Talk to the Story replies: low latency per turn, no per-turn process spawn. Kiro Crew stays the multi-agent content generation and orchestration layer; ElevenLabs stays speech. Fallback line on any Gemini error |
| Generation orchestration | Crew_Mode (`wonderpages-conductor`) is the only user-facing mode; Direct_Mode (TypeScript) is development/debug only (CLI, or API with `WONDERPAGES_ALLOW_DIRECT=1`) and is never an automatic fallback; no manual approval screen, the job manager grants approvals server-side under `AUTO_APPROVAL_CEILING`; run with `npm run generation`; budgets and approvals in `.generation/<bookId>/run.json` |
| Touch-to-hear | One narrator-voice name clip per distinct entity name (ElevenLabs TTS via the narration step, `voice_settings.speed` 0.8), generated deterministically after narration, counted in the narration character cap and the auto-approval ceiling; runtime plays it on a fingertip poke through a single-voice lock (never over narration, conversation, sound effects or listening; off during assessed activities) |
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
- Per-page caps (talk, sound, discovery, spelling) are enforced by deterministic code shared by Direct and Crew modes (`PAGE_EXTRA_LIMITS`, `compileScenePlan` with `enforcePageCaps`), never only by agent instructions.
- Dynamic generation, not authoring: no book-specific hand-crafted content anywhere in the codebase.

## Development approach (implementation-first)

The primary objective is a fully functional, high-quality, end-to-end product. This applies to all remaining specs and tasks, and covers orchestration and testing only. The Kiro Crew generation architecture and all product integrations (Meshy, ElevenLabs, Supabase, IWSDK and so on) are unchanged.

- Keep requirements, design and tasks concise and implementation-oriented. Group work into a few meaningful functional tasks.
- Prefer direct implementation over repeatedly dispatching spec-task-execution sub-agents.
- Prioritize complete functionality, correct implementation, architecture, integration quality and polished UX. Reuse existing components and infrastructure.
- Do not investigate hypothetical edge cases at length, write elaborate mocks, build testing infrastructure, or write extensive test suites for every feature or minor change.
- During implementation use quick typechecks, builds and essential smoke checks. Keep property-based testing selective; substantial PBT evidence and 733 passing tests already exist.
- The founders do most functional validation on the Quest 3S and in the companion app. Prioritize debugging real issues found there.
- Run the full regression suite before finalizing a milestone, not after each change.
- Avoid unnecessary feasibility experiments and redundant validation. Keep summaries and documentation concise.
- Commit and push completed milestones to GitHub.
