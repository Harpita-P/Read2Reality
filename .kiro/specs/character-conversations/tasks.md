# Implementation Plan: Character Conversations

## Overview

Five grouped tasks: contracts and agents, generation integration, backend turn service, runtime, and live BAT validation with two stops. At most two tasks run in parallel.

## Tasks

- [x] 1. Contracts, agents and validators
  - [x] 1.1 Add shared types and `CONVERSATION_CONFIG`; add the optional `characterEligibility` flag to the analysis types, validator, `analyzeStory` and `.kiro/agents/storybook-analyst.json`; create `.kiro/agents/character-persona-designer.json` and `.kiro/agents/character-conversation.json`; add `planPersonas`, `validatePersonas` and the pure `validateAnswer`; export from `browser.ts` where needed
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 2.1, 2.2, 2.3, 2.4, 2.5, 6.1, 6.4, 6.5, 6.6_
  - [x]* 1.2 Write essential unit tests for the eligibility, persona and greeting validators and `validateAnswer`
    - _Requirements: 1.4, 2.4, 6.5_
  - [x]* 1.3 Write the property test
    - **Property 1: Accepted answers are safe and short**
    - **Validates: Requirements 6.5, 6.6**

- [x] 2. Generation integration
  - [x] 2.1 Add `personas.ts` (voice list, `planPersonasForPage`), the `plan-personas` and `conversation --enable|--disable` CLI commands with the cost report, the `conversation` section of `run.json` with its separate approval and budgets, greeting and fallback narration requirements, ledger and Direct_Mode integration, and `ExperiencePackage.characters` in `packaging.ts` and `validateExperiencePackage`
    - _Requirements: 2.6, 2.7, 3.1, 3.2, 3.3, 3.4, 3.5, 3.6_
  - [x] 2.2 Add Crew integration: `WORKER_AGENTS.personas`, `installAgents`, `persona_seed` and `submit_personas` with exact-seed transcript verification, `conductorSeed` and `requirement_queue` updates for greetings through the sound-designer
    - _Requirements: 2.8, 3.3_

- [x] 3. Backend conversation turn service
  - [x] 3.1 Add `services/backend/src/conversation` with `buildTurnMessage`, the restricted agent runner (20 s timeout, output caps, latency log), `createTurnService` (enable check, budgets, validation, fallback, TTS with timestamps, cache by answer hash) and `createConversationHandler` (body validation, size limit, rate limit, JSON errors, key scrubbing); mount at `POST /api/conversation/turn` in `apps/xr-runtime/vite.config.ts`
    - _Requirements: 6.2, 6.3, 6.7, 6.8, 7.1, 7.2, 7.3, 7.4, 7.5, 8.1, 8.2, 8.3, 8.4, 8.5, 8.6_
  - [x]* 3.2 Write essential tests with a fake runner and fake TTS: success, fallback, cache hit, budget exceeded, disabled
    - _Requirements: 6.7, 7.2, 7.4, 8.4_

- [x] 4. Runtime Talk to Me
  - [x] 4.1 Add `ConversationController` (state machine, epochs, AbortController, history, events, `window.__wonderpages.conversation`), the conversation Scribe session with Ask commit and fallback, conversation audio playback, mic and audio suspend and restore, and cancellation hooks for Back to Story, carousel exit, experience change and XR end
    - _Requirements: 5.1, 5.2, 5.3, 5.4, 5.5, 9.1, 9.2, 9.3, 9.4, 9.6, 9.7_
  - [x] 4.2 Add the Talk_Pill, listening indicator, Ask_Pill, question panel, "Thinking…" state, speech bubble, parent-enabled indicator and bobbing (model transform) to `DiscoveryView`, wired to the controller and to `package.characters`; keep packages without characters working
    - _Requirements: 4.1, 4.2, 4.3, 4.4, 4.5, 4.6, 4.7, 4.8, 4.9, 9.5, 9.8_

- [x] 5. Live BAT validation and release
  - [x] 5.1 Run `plan-personas --book farm-fixture --page page-1 --only bat` with Kiro inference (reusing all assets), then STOP and report the voice, Greeting, character count and a proposed conversation budget; make no TTS call
    - _Requirements: 11.1, 11.2_
  - [x] 5.2 After approval only: approve the `conversation` budget, generate the BAT greeting and fallback, repackage, enable conversations for the page, then run typecheck and build; STOP and ask the user to validate questions on the Quest 3S (for example "Where do you live?", "Why do you hang upside down?", "What do you eat?"), Back to Story and restored reading
    - _Requirements: 11.3, 9.2, 9.3_
  - [x] 5.3 After user confirmation: add the README Spec 7C and privacy section, update `docs/hackathon/kiro-usage-log.md`, run the full regression suite once, then commit and push
    - _Requirements: 10.1_

## Notes
- Validation status: Talk to the Story was validated on the Quest 3S. The Fun Facts star toggle is implemented but its headset validation is PENDING (next headset session). Crew integration (2.2) is unit-tested only, not live-tested.

- Tasks marked with `*` are optional.
- Tasks 5.2 and 5.3 run only after the user confirms at the preceding stop.
- Never read `.env`; the backend reads keys through `env.ts`.
- No Supabase, auth, database, library, skeletal animation or continuous conversation.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1"] },
    { "id": 1, "tasks": ["1.2", "1.3", "2.1"] },
    { "id": 2, "tasks": ["2.2", "3.1"] },
    { "id": 3, "tasks": ["3.2", "4.1"] },
    { "id": 4, "tasks": ["4.2"] },
    { "id": 5, "tasks": ["5.1"] },
    { "id": 6, "tasks": ["5.2"] },
    { "id": 7, "tasks": ["5.3"] }
  ]
}
```
