# Spec 6 live validation (live-speech-reading, task 5.2)

Device: Meta Quest 3S, physical headset, Quest Browser, served over `https://localhost:5173`. Test page: the farm fixture package. No credential, absolute user path or session id appears here. Everything below was confirmed by the user on the headset unless marked otherwise.

## 1. Confirmed on the headset

- Live ElevenLabs Scribe recognition (`scribe_v3_live`) works in Quest Browser. The backend mints single-use tokens; the permanent API key never reaches the browser.
- Word-by-word reading against the current ScenePlan sentence works, with green feedback for correctly read words and red for words that need another try.
- Auto-advance to the next sentence works, as does the completion state.
- A slight recognition delay was observed. It feels natural enough and no tuning is needed for now. The VAD commit silence is 1.2 s.

## 2. Implemented, awaiting physical validation

The soft violet (`#E4D9FA`) current-word highlight. It is shown on the next expected word while the mic is listening, the sentence is incomplete and the word is not red. It is presentation only (no change to the recognizer, token route or tracker). Checked only by `npx tsc --build` and the xr-runtime test typecheck. To be verified on the headset together with Spec 7.

## 3. Not recorded

- Frame rate during streaming: not recorded.
- Measured recognition latency in milliseconds: not recorded.
- Behaviour with a noisy room or a child's voice: not recorded.
- Mic release on page hide and XR session end on the headset: not recorded.
- Behaviour when the token route fails (forced failure): not recorded.

## 4. ElevenLabs usage

Normal speech-to-text usage during development and validation, plus the single-use token checks. Provider usage, not Kiro credits. No Meshy calls and no Kiro CLI or Crew inference.
