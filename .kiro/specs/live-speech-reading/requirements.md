# Requirements Document

## Introduction

Spec 6 adds live speech recognition to the Quest 3S Read & Explore experience. The child reads the current sentence aloud. The Speech_Service transcribes it with ElevenLabs Scribe realtime, the Reading_Tracker compares the transcript with the sentence word by word, the Sentence_Panel shows green and red word feedback, and the experience advances to the next sentence when the sentence is complete. Text-to-speech, pronunciation assessment, additional AI agents, mobile AR and the Spec 7 vocabulary activities are out of scope.

## Glossary

- **Speech_Service**: The runtime module that streams microphone audio to ElevenLabs Scribe realtime and emits transcripts, implemented as `ScribeRecognizer` behind the `SpeechRecognizer` interface.
- **SpeechRecognizer**: The provider-neutral interface with start, stop, state and the events partial, committed, error and state.
- **Token_Endpoint**: The backend route `POST /api/speech/token` that returns a single-use Scribe token.
- **Reading_Tracker**: The pure, deterministic state machine in `packages/xr-behaviors` that compares transcript words with the expected sentence words.
- **Sentence_Panel**: The existing runtime panel that displays the current sentence.
- **Reading_Layer**: The Sentence_Panel highlight layer for green (matched) and red (current mismatch) words, separate from the yellow interaction layer.
- **Mic_Button**: The PillButton that turns listening on and off.
- **Reading_Progression**: The runtime wiring that connects SceneDirector events, Reading_Tracker, Reading_Layer, Mic_Button and auto-advance.
- **Sentence_Epoch**: A counter that increments on every sentence change and tags transcripts so delayed results cannot affect another sentence.
- **Segment**: One utterance, identified by a segment id, whose partial transcripts are revisions of one another until it is committed.
- **API_Key**: `ELEVENLABS_API_KEY` from the gitignored `.env`.

## Requirements

### Requirement 1: Token endpoint

**User Story:** As a parent, I want the speech key kept on the server, so that the permanent key never reaches the headset.

#### Acceptance Criteria

1. WHEN a POST request arrives at the Token_Endpoint, THE Token_Endpoint SHALL request a single-use realtime Scribe token from ElevenLabs using the API_Key and return `{ token }` with `Cache-Control: no-store`.
2. THE Token_Endpoint SHALL read the API_Key through the existing backend env loader and SHALL be served on the dev server's own HTTPS origin.
3. THE Token_Endpoint SHALL keep the API_Key out of every response body, log line and error message.
4. IF the request method is not POST, THEN THE Token_Endpoint SHALL respond 405 with a `{ error: { code, message } }` body.
5. IF the API_Key is missing or ElevenLabs rejects the request, THEN THE Token_Endpoint SHALL respond with an error body containing a code and a message free of secrets.

### Requirement 2: Speech recognition

**User Story:** As a child, I want my reading voice to be heard, so that the story responds as I read.

#### Acceptance Criteria

1. THE Speech_Service SHALL use ElevenLabs Scribe realtime with model `scribe_v3_live` as its only recognition provider.
2. WHEN listening starts, THE Speech_Service SHALL fetch a token from the Token_Endpoint and open a Scribe connection with microphone capture in Quest Browser.
3. WHILE listening, THE Speech_Service SHALL emit partial and committed transcripts, each with a Segment id.
4. THE Speech_Service SHALL NOT bias recognition toward the expected sentence text.
5. THE SpeechRecognizer interface SHALL be reusable by Spec 7 See & Speak without changes to its event contract.
6. IF the token request, microphone permission or connection fails, THEN THE Speech_Service SHALL emit an error event and enter the `unavailable` state.

### Requirement 3: Word-by-word tracking

**User Story:** As a parent, I want each spoken word checked against the sentence in order, so that the child sees what was read correctly.

#### Acceptance Criteria

1. THE Reading_Tracker SHALL derive the expected words and their character spans from the original sentence text.
2. THE Reading_Tracker SHALL compare words ignoring case and punctuation.
3. WHEN the next spoken word equals the current expected word, THE Reading_Tracker SHALL mark that word matched and advance to the following word.
4. WHEN the next spoken word differs from the current expected word, THE Reading_Tracker SHALL mark the current expected word mismatched and stay on it.
5. WHEN a later spoken word equals the mismatched expected word, THE Reading_Tracker SHALL mark it matched and continue (for example, expected "their", said "they" gives red, then "their" gives green).
6. WHILE a Segment is partial, THE Reading_Tracker SHALL judge only the words that precede the last partial word.
7. WHEN a Segment is committed, THE Reading_Tracker SHALL judge all of its remaining words.
8. THE Reading_Tracker SHALL judge each word of a Segment once and SHALL track the consumed word count per Segment.
9. WHEN no speech is received, THE Reading_Tracker SHALL keep its state unchanged.
10. WHEN every expected word is matched, THE Reading_Tracker SHALL emit a complete event.
11. THE Reading_Tracker SHALL be pure and deterministic and SHALL use no LLM.

### Requirement 4: Sentence panel and mic button

**User Story:** As a child, I want to see my progress on the sentence, so that I know what to read next.

#### Acceptance Criteria

1. THE Sentence_Panel SHALL show matched words on a green background and the current mismatched word on a red background in the Reading_Layer.
2. THE Sentence_Panel SHALL keep the yellow interaction highlights unchanged and SHALL NOT overwrite Reading_Layer marks with them.
3. THE Mic_Button SHALL show a microphone icon and toggle listening on and off with the existing PillButton press feedback.
4. WHILE listening, THE Sentence_Panel SHALL display the status "Listening…".

### Requirement 5: Privacy and consent

**User Story:** As a parent, I want control over the microphone, so that audio is only streamed when I allow it.

#### Acceptance Criteria

1. THE Speech_Service SHALL start microphone capture only after an explicit press of the Mic_Button.
2. WHILE audio is streamed to ElevenLabs, THE Sentence_Panel SHALL show a visible streaming indicator.
3. WHEN listening is disabled, the experience ends or is torn down, the XR session ends, or the page is hidden, THE Speech_Service SHALL stop microphone capture and close the connection.
4. THE runtime SHALL NOT persist raw audio.
5. THE README SHALL tell the parent to check ElevenLabs audio retention and zero-retention settings and to obtain parental consent before testing with children.

### Requirement 6: Reading progression

**User Story:** As a child, I want the story to move on when I finish a sentence, so that reading feels continuous.

#### Acceptance Criteria

1. WHEN the Reading_Tracker emits complete, THE Reading_Progression SHALL show the full green sentence for 1.2 seconds and then advance through the SceneDirector.
2. WHEN the sentence changes, THE Reading_Progression SHALL reset the Reading_Tracker and increment the Sentence_Epoch.
3. IF a transcript carries a Sentence_Epoch older than the current one, THEN THE Reading_Progression SHALL discard it.
4. WHEN the final sentence completes, THE Reading_Progression SHALL show a positive completion state.
5. THE Back, Next and Restart controls SHALL keep working while listening.
6. IF the Speech_Service is unavailable, THEN THE Reading_Progression SHALL show a neutral message and keep manual exploration working without showing a failure to the child.
