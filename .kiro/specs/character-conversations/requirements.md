# Requirements Document

## Introduction

Spec 7C, Talk to the Story. A child can ask an eligible storybook character a question inside Word Discovery and hear a short answer in that character's voice. Eligibility and personas are planned by Kiro agents at generation time. Each answer is produced at run time by a restricted Kiro CLI agent behind a same-origin backend endpoint, validated deterministically, and spoken with ElevenLabs TTS. Conversations are turn-based, off unless a parent enables them, and persist no child audio or transcripts. Out of scope: Supabase, auth, a database, a library, Spec 8, skeletal animation, continuous conversation.

## Glossary

- **Analyst**: the `storybook-analyst` agent.
- **Persona_Designer**: the new `character-persona-designer` agent.
- **Conversation_Agent**: the new `character-conversation` agent, invoked per question.
- **Eligible_Character**: an entity the Analyst flags `characterEligibility.eligible` and the Persona_Designer confirms. Candidates are humans, animals and other living characters, fictional creatures, and objects explicitly portrayed as characters. Objects, locations, structures, scenery, abstract concepts, actions and descriptive words are never eligible.
- **Persona**: the validated `CharacterPersona` record for one Eligible_Character.
- **Greeting**: the Persona's spoken opening, at most 25 words.
- **Pipeline**: the generation code in `packages/generation-engine` and `services/backend/src/generation`.
- **Validator**: deterministic code that accepts or rejects agent output.
- **Turn_Service**: the backend service behind `POST /api/conversation/turn`.
- **Conversation_Endpoint**: the same-origin dev middleware that exposes the Turn_Service.
- **Conversation_Config**: the `conversation` section of `run.json` (enable flag, budgets, approval).
- **Conversation_Controller**: the runtime state machine in `apps/xr-runtime`.
- **Discovery_View**: the existing Word Discovery view.
- **Talk_Pill** and **Ask_Pill**: the "Talk to Me" and "Ask" buttons.
- **Turn_Epoch**: a counter that increments on every start and cancel, used to ignore stale results.
- **Fallback_Answer**: a fixed safe answer, "That's a great question! Let's ask a grown-up together.", with pregenerated audio.

## Requirements

### Requirement 1: Eligibility

**User Story:** As a parent, I want only real characters to talk, so that the child never talks to a nest or a barn.

#### Acceptance Criteria

1. THE Analyst SHALL add an optional `characterEligibility` object `{ eligible, reason }` to each entity, with a reason of at most 15 words.
2. THE Analysis Validator SHALL accept analyses without `characterEligibility` and reject an entity whose flag is malformed.
3. WHEN the Persona_Designer receives an entity flagged not eligible, THE Persona_Designer SHALL output no persona for that entity.
4. IF a persona is returned for an entity that does not exist or is not flagged eligible, THEN THE Persona Validator SHALL reject the persona.
5. THE Pipeline SHALL decide eligibility without hardcoded entity lists, and without requiring a name or story dialogue.

### Requirement 2: Persona Designer

**User Story:** As a parent, I want each character to have a consistent, story-faithful personality and voice, so that conversations feel like the book.

#### Acceptance Criteria

1. THE Persona_Designer SHALL be defined in `.kiro/agents/character-persona-designer.json` with no tools, the same deny rules as the Analyst, `includeMcpJson: false` and structured JSON output.
2. THE Persona_Designer SHALL output per eligible character: `entityRef`, `name` (only when the story gives one), story context and attributes drawn from the analysis, personality and conversational style, knowledge domains and educational boundaries, a voice configuration, and a Greeting.
3. THE Persona_Designer SHALL receive the analysis and the account's available voice list as input and choose `voiceId`, `modelId` and settings from them.
4. THE Persona Validator SHALL reject a persona whose Greeting exceeds 25 words, whose name does not appear in the story text, whose text contains banned terms, whose voiceId is not in the voice list, or whose speed is outside 0.7 to 1.2 or other settings outside 0 to 1.
5. WHEN two personas on a page share a voiceId and an unused voice is available, THE Persona Validator SHALL reject the later persona.
6. THE Pipeline SHALL feed the Analyst's structured output to the Persona_Designer in both Direct_Mode and Crew_Mode.
7. WHEN `plan-personas --book --page [--only <slug>] [--dry-run]` is run, THE CLI SHALL plan personas, write them to the page, and print a cost report of characters, greeting characters and estimated credits, with no paid call.
8. WHERE Crew_Mode is used, THE conductor SHALL dispatch the Persona_Designer as a worker, using a `persona_seed` tool and a `submit_personas` tool that verifies the worker transcript against the exact seed.

### Requirement 3: Voices and Greetings

**User Story:** As a parent, I want greetings generated once, reviewed and reused, so that cost and content stay under my control.

#### Acceptance Criteria

1. THE Pipeline SHALL represent each Greeting and Fallback_Answer as a narration requirement with `role: 'greeting' | 'fallback'` and a `characterId`.
2. THE requirement key SHALL hash text, voiceId, modelId, output format and settings.
3. THE Pipeline SHALL run these requirements through the existing ledger, cache, dedup and Direct_Mode and Crew_Mode steps, and in Crew_Mode through the sound-designer.
4. THE Pipeline SHALL gate these requirements on a separate `conversation` approval and a `maxConversationTtsCharacters` budget in `run.json`.
5. THE Packager SHALL store `ExperiencePackage.characters` with each Persona, its voice configuration, and the Greeting and Fallback_Answer audio with word timings.
6. THE default voice speed SHALL be between 0.9 and 1.0, and THE runtime SHALL NOT change playback speed.

### Requirement 4: Talk to Me interaction

**User Story:** As a child, I want to press a button and ask the character a question, so that I can chat with the story.

#### Acceptance Criteria

1. WHEN the Discovery_View shows an Eligible_Character with conversations enabled, THE Discovery_View SHALL show a Talk_Pill beside that character, clear of the character, fact objects, cards and controls.
2. WHEN the Talk_Pill is pressed for the first time in a session for a character, THE Conversation_Controller SHALL play the Greeting and start listening when the Greeting ends.
3. WHEN the Talk_Pill is pressed again for that character, THE Conversation_Controller SHALL start listening without the Greeting.
4. WHILE listening, THE Discovery_View SHALL show a listening indicator and the Ask_Pill.
5. WHEN the Ask_Pill is pressed, THE Conversation_Controller SHALL finalize recognition and submit the question.
6. WHEN a question is submitted, THE Discovery_View SHALL show the recognized question in a spatial panel, then "Thinking…" until the answer is ready.
7. WHEN the answer audio is ready, THE Conversation_Controller SHALL play it in the character's voice with a speech bubble and bobbing or rocking, then restore the Talk_Pill.
8. THE Conversation_Controller SHALL use turn-based interaction and SHALL NOT listen while the character speaks.
9. WHERE a character is not eligible or conversations are off, THE Discovery_View SHALL show no Talk_Pill.

### Requirement 5: Question capture

**User Story:** As a child, I want my natural question recognized, so that I can speak normally.

#### Acceptance Criteria

1. THE Conversation_Controller SHALL capture the question through a conversation session of `ScribeRecognizer`, separate from reading progression and the tracker.
2. WHEN Ask is pressed, THE recognizer session SHALL commit, wait up to 1500 ms for the committed text, and fall back to the last partial text.
3. IF the final question is empty, or equals the previous submitted question within the same turn, THEN THE Conversation_Controller SHALL return to idle without submitting.
4. WHEN a question is submitted, cancelled or 15 s of listening elapse, THE Conversation_Controller SHALL stop the recognizer session.
5. IF microphone permission, connection or transcription fails, THEN THE Conversation_Controller SHALL show a friendly message and restore the Talk_Pill.

### Requirement 6: Conversation agent and answer validation

**User Story:** As a parent, I want short, safe, in-character answers, so that I can trust what my child hears.

#### Acceptance Criteria

1. THE Conversation_Agent SHALL be defined in `.kiro/agents/character-conversation.json` with no tools, deny rules for filesystem, shell, network, MCP and subagents, `includeMcpJson: false` and structured output.
2. WHEN a question is received, THE Turn_Service SHALL invoke the Conversation_Agent through the restricted CLI invoker with a 20 s timeout and output caps.
3. THE Turn_Service SHALL pass the persona, story context, relevant discovery facts, the last 4 turns and the question, with the question delimited and labelled as untrusted data.
4. THE Conversation_Agent SHALL return `{ answer, onTopic }`.
5. THE Answer Validator SHALL accept an answer only if it is non-empty, at most 25 words, in first person, free of banned terms, URLs and requests for personal information.
6. IF an answer exceeds 25 words, THEN THE Answer Validator SHALL truncate at the last sentence boundary within 25 words, and otherwise reject it.
7. IF the answer is rejected, the agent fails or times out, or `onTopic` is false, THEN THE Turn_Service SHALL return the Fallback_Answer with its pregenerated audio.
8. THE Turn_Service SHALL log the Kiro CLI latency of each call.

### Requirement 7: Dynamic response audio and budgets

**User Story:** As a parent, I want bounded cost per session, so that conversation spend stays predictable.

#### Acceptance Criteria

1. THE Turn_Service SHALL synthesize validated answers through ElevenLabs TTS with timestamps, in the character's voice, and SHALL NOT synthesize more than 25 words.
2. THE Turn_Service SHALL cache audio under `.generation/` keyed `<bookId>:conversation:<hash(text+voice+model+settings)>` and reuse it for identical answers.
3. THE Conversation_Config SHALL define `maxConversationTurnsPerSession`, `maxConversationTurnsPerCharacter` and `maxConversationTtsCharacters`.
4. IF a budget is exhausted, THEN THE Turn_Service SHALL return a friendly neutral limit message and SHALL NOT invoke the agent or TTS.
5. THE Turn_Service SHALL keep the ElevenLabs key on the server.

### Requirement 8: Conversation endpoint

**User Story:** As a developer, I want a safe same-origin endpoint, so that the headset never holds secrets.

#### Acceptance Criteria

1. THE Conversation_Endpoint SHALL serve `POST /api/conversation/turn`, mounted like the speech token handler in `apps/xr-runtime/vite.config.ts`.
2. THE Conversation_Endpoint SHALL accept `{ bookId, pageId, characterId, question, history[] }`, validate types, ids, a question of at most 300 characters, at most 4 history turns and a body of at most 8 KB.
3. THE Conversation_Endpoint SHALL rate limit requests to 1 turn per 2 s and 1 in-flight turn per client.
4. IF conversations are not enabled for the book and page, THEN THE Conversation_Endpoint SHALL return `CONVERSATION_DISABLED`.
5. THE Conversation_Endpoint SHALL return `{ answer, audioUrl, words, durationSeconds, cached, fallback }`.
6. THE Turn_Service SHALL NOT persist child audio or question text, and SHALL log questions only to a dev console log that an environment flag disables.

### Requirement 9: Runtime state and safety

**User Story:** As a child, I want the story to keep working around a conversation, so that nothing breaks.

#### Acceptance Criteria

1. THE Conversation_Controller SHALL move through idle, greeting, listening, thinking, speaking and back to idle, plus cancelled, error and timeout.
2. WHEN a conversation starts, THE Conversation_Controller SHALL suspend Read Aloud, Listen sounds and the reading mic, and SHALL restore them when it returns to idle.
3. WHEN the child presses Back to Story, leaves the carousel, the experience changes or the XR session ends, THE Conversation_Controller SHALL cancel recording, abort the pending request and stop playback.
4. THE Conversation_Controller SHALL ignore any response whose Turn_Epoch is stale.
5. WHILE the character is speaking, THE Discovery_View SHALL bob or rock the character model (its transform, no wrapper), with no skeletal animation, and SHALL NOT write that transform while the character is held.
6. THE Conversation_Controller SHALL keep history in memory for the session only.
7. THE Conversation_Controller SHALL record `ConversationEvent` entries (turn started, completed, fallback, error) with no transcript text.
8. THE Discovery_View SHALL show a parent-enabled indicator while conversations are on.

### Requirement 10: Privacy documentation

**User Story:** As a parent, I want to know what is processed and where, so that I can decide whether to enable it.

#### Acceptance Criteria

1. THE README SHALL document external processing (Kiro inference, ElevenLabs STT and TTS), parental review of AI content, no persistence of voice or questions, the cached answer text, and the parent-enable step.

### Requirement 11: Live validation

**User Story:** As a founder, I want to validate with the BAT on the farm page before paying for audio.

#### Acceptance Criteria

1. WHEN validating live, THE Pipeline SHALL run `plan-personas --only bat` on farm-fixture with Kiro inference and reuse all existing assets.
2. WHEN personas are planned, THE team SHALL stop and report the voice, Greeting, character count and a proposed conversation budget before any TTS call.
3. WHEN the user approves, THE Pipeline SHALL generate the Greeting and Fallback_Answer and enable conversations for the page.

## Addendum: refinements after headset testing
1. Fun Facts toggle: a star pill below Back to Story shows or hides the fact cards, fact objects and arrows (300 ms fade). It never affects the reference model or a conversation. Headset validation is pending.
2. Future voice preferences (new personas and new narration only): character voices prefer playful, cartoon or animation voices with speed 0.75 forced; narration defaults to speed 0.70 and prefers warm, expressive, animated female storybook voices; narrator and character voices must be distinct in both directions.
3. Greetings are singular ("I am…"), and the agent prompts have stronger grounding rules.
4. A combined conversation TTS budget helper covers greeting, fallback and runtime answers.
5. Compatibility: existing books keep their recorded configs. The ledger and all asset and audio hashes are unchanged.

## Addendum: per-page limits and vocabulary expansion
One page carries at most one Talk to the Story character, one sound-effect character, one Word Discovery (three facts and visuals) and five Word Building spellings in total. Story characters and objects in the reading scenes are never capped. Deterministic code enforces the limits (`planning/pageCaps.ts`, `planning/extraWords.ts`, `talkCandidates`, `DISCOVERY_CONFIG.maxPerPage`, `PAGE_EXTRA_LIMITS` in `packages/shared`), so they hold even if an agent over-produces, in Direct and Crew modes alike. Older packages and stored progress load unchanged.
Talk to the Story: one persona per page, chosen deterministically (most sentences, then a character over an object, then story order). Greeting and fallback are generated for that character only.
