# Design Document

## Overview

Mic audio goes from Quest Browser directly to ElevenLabs Scribe realtime over a single-use token minted by the backend. Transcripts feed a pure `ReadingTracker`, whose events drive a green/red Reading_Layer on the Sentence_Panel and auto-advance through the existing SceneDirector. Source facts come from the [ElevenLabs client-side streaming guide](https://elevenlabs.io/docs/eleven-api/guides/how-to/speech-to-text/realtime/client-side-streaming): model `scribe_v3_live`, `Scribe.connect({ token, modelId, microphone })` from `@elevenlabs/client`, events SESSION_STARTED, PARTIAL_TRANSCRIPT, COMMITTED_TRANSCRIPT, ERROR, OPEN, CLOSE, tokens single-use and valid 15 minutes.

Decisions:
- Token endpoint mounted as Vite dev middleware next to `/api/experiences` (same HTTPS origin, no CORS, key never in the browser).
- Matching is exact after normalization (lowercase, strip punctuation and apostrophe variants). No fuzzy, number-word or contraction expansion.
- The tracker is pure and lives in `xr-behaviors`; the runtime only wires.

## Architecture

```mermaid
flowchart LR
  Mic[Mic_Button] --> SR[ScribeRecognizer]
  SR -- token --> TE[POST /api/speech/token]
  TE -- single-use token --> EL[(ElevenLabs)]
  SR <-- audio/transcripts --> EL
  SR -- partial/committed + epoch --> RP[readingProgression]
  RP --> RT[ReadingTracker]
  RT -- matched/mismatch/complete --> RP
  RP --> SP[SentencePanel reading layer]
  RP -- after 1.2s --> SD[SceneDirector next]
  SD -- sentence-ready --> RP
```

## Components and Interfaces

**Backend `createSpeechTokenHandler(opts)`**, `services/backend/src/serving/speechToken.ts`, exported from `@wonderpages/backend/serving`. POST only (405 otherwise). Reads `ELEVENLABS_API_KEY` with `requireSecret(root, ...)`, calls `POST https://api.elevenlabs.io/v1/single-use-token/realtime_scribe` with `xi-api-key`, returns `{ token }` with `Cache-Control: no-store`. Errors pass through `scrub(message, [key])` and map to `{ error: { code, message } }` (`MISSING_CREDENTIAL` 503, `SPEECH_UNAVAILABLE` 502). The implementer confirms the REST path once against the API reference (the JS SDK equivalent is `tokens.singleUse.create("realtime_scribe")`). `apps/xr-runtime/vite.config.ts` mounts it with the same lazy `ssrLoadModule` pattern as `experienceServing`.

**`SpeechRecognizer`** (`apps/xr-runtime/src/speech/SpeechRecognizer.ts`):

```ts
type SpeechState = 'idle' | 'connecting' | 'listening' | 'unavailable';
interface TranscriptEvent { segmentId: string; text: string; committed: boolean }
interface SpeechRecognizer {
  start(): Promise<void>; stop(): void; readonly state: SpeechState;
  on(event: 'partial' | 'committed', l: (e: TranscriptEvent) => void): () => void;
  on(event: 'error', l: (e: { code: string }) => void): () => void;
  on(event: 'state', l: (s: SpeechState) => void): () => void;
}
```

**`ScribeRecognizer`** (`speech/ScribeRecognizer.ts`) implements it: fetch token, `Scribe.connect({ token, modelId: 'scribe_v3_live', microphone: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } })`, map PARTIAL/COMMITTED events, `close()` on stop. A new segment id is generated at the first partial after each commit. No keyterms or prompt text are sent. `stop()` is idempotent and also releases the microphone.

**`ReadingTracker`** (`packages/xr-behaviors/src/reading/readingTracker.ts`, exported from the package index):

```ts
interface ExpectedWord { norm: string; start: number; end: number }   // spans over original text
type WordState = 'pending' | 'matched' | 'mismatch';
interface ReadingTracker {
  feed(input: { text: string; segmentId: string; final: boolean }): { events: ReadingEvent[] };
  snapshot(): { words; currentIndex: number; complete: boolean };
}
type ReadingEvent = { type: 'matched'|'mismatch'; index: number } | { type: 'complete' };
createReadingTracker(sentenceText: string): ReadingTracker
```

Per segment it stores the count of spoken words already judged. `feed` normalizes the spoken text into tokens, takes the stable prefix (all tokens on commit, all but the last otherwise), and judges tokens beyond the consumed count only. A token equal to the word at `position` marks it matched and advances. Otherwise the word is marked mismatch (a repeated wrong token does not emit again). A committed segment is closed; later feeds of its id are ignored. Calling `feed` with a shorter partial than already consumed changes nothing.

**`readingProgression`** (`apps/xr-runtime/src/experience/readingProgression.ts`): subscribes to director `sentence-ready`/`sentence-will-change`, creates a tracker per sentence, increments the epoch, and stamps each incoming transcript with the epoch current when the recognizer produced it (the recognizer listener captures the epoch at event time; results queued before a sentence change are dropped by comparing against the epoch at delivery). Applies events to the panel's reading layer, shows a "Listening…" status, runs the 1.2 s completion timer (cleared on sentence change, restart and teardown) then calls `director.next()`, and shows a completion message after the last sentence. Stops the recognizer on disable, teardown, XR `end` and `visibilitychange` hidden. Speech failures show "Let's keep exploring!" and leave controls untouched.

**Panel and mic button**: `SentencePanel` gains `setReadingMarks(marks: {start,end,status:'correct'|'incorrect'|'current'}[])` and `setStatus(text?)`, drawn under the yellow interaction layer so both coexist (the current word to read is soft violet `#E4D9FA` while listening) (the existing `speech` highlight source is not used for this). A mic `PillButton` (microphone icon, pressed state while listening) sits with the nav controls; a small red dot plus "Listening…" is the streaming indicator. The sound from a Listen button could be picked up by the microphone; judgment is not paused for this unless `SoundPlayer` exposes a trivial playing signal.

## Data Models

`TranscriptEvent`, `SpeechState`, `ExpectedWord`, `WordState`, `ReadingEvent` as above. No persistence; no audio stored.

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system-essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

### Property 1: No advance without a match

For any sentence and any sequence of partial and committed transcripts, the tracker position increases only when a judged spoken token equals the expected word at that position, and a `complete` event occurs only when every word is matched.

**Validates: Requirements 3.3, 3.4, 3.5, 3.10**

### Property 2: Replay is idempotent

For any sentence and any transcript sequence, feeding the sequence and then feeding every transcript in it again leaves word states and position identical to the single pass.

**Validates: Requirements 3.6, 3.7, 3.8**

## Error Handling

- Token route: missing key, upstream non-2xx or network error give scrubbed `{ error }` bodies; the browser sees no key.
- Recognizer: any failure sets `unavailable`, emits `error`, closes the mic. The panel shows a neutral message; manual exploration is unaffected.
- Stale results: transcripts with an older epoch are discarded; the completion timer is cancelled on any sentence change.

## Testing Strategy

PBT applies to the tracker (pure function over strings) and uses fast-check with at least 100 runs per property, tagged `Feature: live-speech-reading, Property N`. Essential unit tests cover the tracker examples (their/they, punctuation and case, partial revisions) and the token handler (method limit, key scrubbed from errors, `no-store`) with a mocked fetch. The recognizer, panel and wiring are checked with typecheck, build and live validation on the Quest 3S, not by extensive mocks.
