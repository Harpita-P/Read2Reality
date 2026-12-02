# Spec 7B live validation (word-discovery)
Device: Meta Quest 3S, physical headset, Quest Browser, served over `https://localhost:5173`. Test page: the farm fixture package. No credential, absolute user path or session id appears here. Everything below was confirmed by the user on the headset unless marked otherwise.
## 1. Validated on the headset
- **Word Discovery:** Explore label and carousel. Cards are curved at the back, the reference model is stationary at the centre, one foreground fact object is shown, swipe and arrow controls work, Back to Story sits at the side, and the cards are pastel.
- **Spelling prompt:** "Can you spell this word?" is always shown and the target word is never revealed.
- **Hand-interaction performance fixes:**
  - grab handles ignore touch pointers on poke+grab objects
  - no double transform writes in Discovery
  - the SentencePanel uses highlight quads instead of full canvas redraws
  - BVH building is skipped for high-poly models
  - the `?perf=1` logger
  - cached follow bounds, with the Explore pill made pokeable only after release
- **Read Aloud with ElevenLabs narration:** Jessica, `eleven_multilingual_v2`, `voice_settings.speed` 0.75, runtime playback 1.0, lavender progressive word highlighting from the with-timestamps alignment, mic suspend and restore, mutual stop with Listen sounds, and the mic button renamed "Your turn". Voice, speed and highlighting were satisfactory.
## 2. Narration durations
| Sentence | Duration |
|---|---|
| s1 | 2.8 s |
| s2 | 2.4 s |
| s3 | 4.7 s |
## 3. Provider spend
| Provider | What | Amount |
|---|---|---|
| Meshy | 4 discovery GLBs, 30 credits each (20 preview + 10 refine) | 120 credits |
| Meshy | Ledger cumulative for the book (5 story models + 4 discovery models) | 270 credits |
| ElevenLabs TTS | Narration, first generation at speed 1.0 | 138 characters |
| ElevenLabs TTS | Narration, regeneration at speed 0.75 | 138 characters |
| ElevenLabs TTS | Total narration | 276 characters, about 276 credits (1 per character on multilingual_v2) |
| ElevenLabs STT | Use during testing | normal provider usage, not measured |
| ElevenLabs sound effects | none | 0 |
| Kiro CLI | 2 live `plan-discoveries` inference runs (dry run, then recording run) | credits not measured (the runner did not report them) |
| Kiro IDE | spec-task-execution and spec-authoring sub-agents | not measured |
| Kiro Crew | none in Spec 7B | 0 |

The Meshy cap counts cumulative ledger spend, so the first 250 cap blocked the fourth asset. It was raised to 270 within the user's approval. The narration character budget is cumulative too and was set to 276. No rooster or story regeneration happened.
## 4. Meshy task ids (from the ledger)
| Asset | Preview | Refine |
|---|---|---|
| d-moth | 01a2338c-a6fe-7193-a181-b43b4b46e0c4 | 01a2338d-5a85-71ec-bda1-f0b52e4a9df4 |
| d-bat-wing | 01a2338c-a6fd-76b3-ae9f-ab20523047e8 | 01a2338d-5a11-7029-83c0-f449664d2987 |
| d-tree-hole | 01a2338e-60de-727b-adb4-151907963f7b | 01a2338f-f833-7354-85db-3273a1c96b64 |
| d-eggs-in-nest | 01a23395-639e-71ae-b910-42ff947a0a98 | 01a23398-97c7-7593-a23e-ea21a9801fc4 |
## 5. Direct mode vs Crew mode
Only **Direct mode** was live-tested for discovery assets and narration. **Crew mode** (discovery assets and narration through `requirement_queue`, the sound-designer's `generate_narration` tool and the conductor seed) is implemented and unit-tested but has not been run live.
## 6. Limitations
- **Facts are not verified.** Discovery facts are model-generated and screened only by deterministic form and phrasing heuristics. Parents should review them.
- **Discovery content varies between runs.** The dry run's output is not reused by the recording run.
- **Illustration colour grounding** is still unsupported.
- **Auto-advance after Discovery:** if a sentence was already complete on entering Discovery, auto-advance is not restored.
- **Models list:** it could not be fetched, because the Meshy key lacks `models_read`.
- **Cumulative budgets:** caps are cumulative per book, so approvals must be sized to total spend, not to one run.
- **Large discovery GLBs (8-36 MB)** add load time and memory.
- **Not recorded:** frame rate and load-time numbers.
