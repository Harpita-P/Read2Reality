# Spec 8 live validation: Parent Companion and OCR
Date: 2026-12-02. Book: `story-b817`, page-1, created through the companion app.
## Validated by the user on a Meta Quest 3S plus phone
Spec 8 works end to end, including live character conversations. Flow: scanned or uploaded page photo, Gemini page reader, review, plan phase (Kiro Crew), cost report and parent approval, generate phase under Kiro Crew, packaging, Ready screen, headset lobby, then the experience on the Quest 3S with Read Aloud, Word Discovery and Talk to Me.
## Fixes made during the live validation
1. **Sequential Crew execution.** `run.json` `budget.maxConcurrency` is honoured. The conductor seeds (plan, generate, default) use `min(2, maxConcurrency)`; with a cap of 1 they say to dispatch strictly one item at a time. The time estimate scales with the cap. This run used a cap of 1.
2. **Retry and resume approval.** After approvals are revoked at the end of a run, Retry or Resume of a generate-phase job re-prices only the remaining work and returns to the approval screen with a fresh nonce, instead of silently restarting Crew. A resumed in-flight Meshy entry is priced for its remaining phase only, with no double-counted reservations. A defensive `APPROVAL_REQUIRED` guard stops Crew workers from being spawned when they could only skip. Cancelled generate-phase jobs are resumable. Greeting, fallback and narration requirements are queued by what was planned, not by approval state.
3. **Pairing persistence and job recovery.** The pairing token and job ids live in `localStorage`, validated through `GET /api/session`. One stray 401 no longer wipes the pairing. The home screen shows a "Resume your experience" card for interrupted, cancelled, failed or in-progress jobs, and `/generate?job=` restores a job.
4. **GLB optimization.** A downloaded GLB over 50 MB is optimized locally before it is rejected: dedup and prune, texture downscale to 2048 px JPEG, then meshopt-simplifier triangle reduction (no required extensions, runtime-compatible), toward 30 MB. A recoverable failed entry (INVALID_GLB with a recorded refine task) is re-downloaded and optimized without a new submission or credits (`recover`); `package` is a deterministic packaging-only command, and a packaging-only retry no longer runs Crew. Live: the d-chick-under-wing asset was 59.1 MB (about 2.0M triangles) and was recovered at 9.4 MB (about 250k triangles) with no extra Meshy spend.
5. **Runtime conversation authorization.** Generation-time spend approval is separate from the parent's runtime authorization. `conversation.enabled`, `enabledPages` and the TTS allowance authorize runtime answers and survive `--revoke-approvals-after`. `approved` and `approvals.conversation` gate only pregenerating greetings and fallbacks. The runtime shows clear refusal messages, and refusals are logged as code and status only, never question text. Validated live: a hen turn ("Why do you have feathers?") returned a 19-word spoken answer in about 6.8 s (Kiro CLI plus TTS) using 100 TTS characters; the user saw 1,900 of the 2,285-character allowance remaining.
## Built in this spec
Separate loopback Node API process (pairing token, Bearer auth, Origin/Host allowlist, nonces, signed preview URLs); Vite proxies for the companion (5174, HTTPS) and the runtime (5173); `npm run stack` launcher; xr-runtime lobby; PageReader (Gemini 3.8 Flash) with visual-context grounding; two-phase Plan/Generate Crew workflow with discovery rounds; real-event SSE visualization.
## Direct vs Crew
Earlier specs ran paid generation only in Direct mode. In this run the paid generate phase (Meshy, ElevenLabs sound, narration, greetings and fallbacks, packaging) ran under Kiro Crew, started from the companion workflow, so Crew paid generation is now live-validated. Direct mode remains the fallback ("Continue in Direct mode"); it was not exercised in this run.
## Provider spend (real numbers from the book's own records, not Kiro credits)
Sources: `ledger.json`, `run.json`, `cost-report-page-1.json` and `conversation/usage.json` for `story-b817`.
| Item | Amount |
|---|---|
| Meshy, 5 new models (hen, calf, fence, d-chick-under-wing, d-cut-apple), 20 preview + 10 refine each | 150 credits (matches the cap and the cost report) |
| ElevenLabs sound effect (calf moo), 1 sound | 1 sound; provider-reported cost 20 |
| ElevenLabs story narration, 2 lines (42 + 42 characters) | 84 characters |
| ElevenLabs greetings and fallbacks (hen 84 + 55, calf 91 + 55) | 285 characters |
| ElevenLabs generation total (cost report) | 369 characters |
| Conversation runtime TTS (`usage.json`, 3 cached answers) | 308 characters |
Notes: the ledger holds six speech entries totalling 369 characters (84 + 55 + 91 + 55 + 42 + 42); the cost report splits that into 84 narration characters and 285 greeting and fallback characters. `usage.json` currently reads 308 characters; the 1,900-of-2,285 remaining figure the user saw during the headset test also counted the 285 greeting and fallback characters, which is consistent with 100 runtime characters at that moment (2,285 - 285 - 100 = 1,900). After the later turns, `usage.json` implies about 1,692 remaining. ElevenLabs speech-to-text usage was not measured. Gemini page reader: model `gemini-3.8-flash`; tokens and cost not measured.
## Kiro credits (Crew), from the job run log
| Run | Credits |
|---|---|
| Plan, first attempt (gateway not running, `CREW_NO_GATEWAY`) | 0 |
| Plan, failed attempt (`CREW_ERROR`, exit 1) | 1.0903 |
| Plan, successful (`DONE`) | 10.3826 |
| Generate, stopped with `APPROVAL_REQUIRED` after approvals were revoked | 3.6455 |
| Generate, successful (`DONE`) | 14.9177 |
| Total recorded | 30.0361 |
The `APPROVAL_REQUIRED` generate run and the failed plan attempt spent Kiro credits without producing new work, so some credits were wasted; how much of the 3.6455 and 1.0903 was wasted is not measured. The conductor, worker and inference credits of the headset conversation turns were not reported by the runner (not measured). IDE credits were not measured.
## Known limitations
- The Customize activities toggle has no effect on generation.
- Reconcile in the companion offers only "mark as not made".
- The Review screen does not show the source image after a page refresh.
- Meshy generation takes about 3 minutes per asset.
- The Crew goal matching in the event normalizer was validated only by this live run; no extra fixtures were added beyond the existing unit tests.
- The chick was simplified to about a quarter of its triangles (about 2.0M to about 250k).
- The hen's answer mentioned colours that are not in the story (model invention). Prompt grounding for conversations is a documented follow-up.
- The Gemini page read worked in this run. The request shape was checked against the Gemini docs when the adapter was written (see the comment in `gemini.ts`); whether it changed during validation is not recorded here.
- No wireless launch: the Quest connects through `adb reverse` over USB.
- The pairing token appears in the terminal output (and in the QR code).
