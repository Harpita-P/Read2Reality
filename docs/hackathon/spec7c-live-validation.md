# Spec 7C live validation: Talk to the Story

Date: 2026-12-01. Book: farm-fixture, page-1, character: the bat (Liam).

## Validated by the user on the Quest 3S
Talk to the Story works well. The Talk to Me flow in Word Discovery was checked end to end: Liam's greeting, listening and Ask, the question panel, "Thinking…", answer audio with speech bubble and bobbing, follow-ups skipping the greeting, cancel and Back to Story.

## Deferred
The Fun Facts star toggle (below Back to Story) is implemented and builds, but has not been tried on the headset. Physical validation is deferred to the next headset session.

## Implemented, not headset-relevant (unit-tested only)
- Future-only voice and pacing defaults: character voices prefer playful, cartoon or animation voices with speed 0.75 forced; narration default speed 0.70 with a ranking for warm, expressive, animated female storybook voices; narrator and character voices must differ in both directions.
- Singular greeting rule and stronger grounding prompts.
- Combined conversation TTS budget helper.
- Existing books keep their recorded configs: zero new pending items; ledger and all asset and audio sha256 values unchanged.

## Direct vs Crew
Only Direct mode ran live. Crew integration (`persona_seed`, `submit_personas`, sound-designer greetings) is implemented and unit-tested, not live-tested.

## Provider spend (ElevenLabs, not Kiro credits)
| Item | Characters | Approx. credits |
|---|---|---|
| Greeting + fallback, bat (Liam) | 161 | ~161 |
| Runtime answers during testing (includes the 88-character smoke turn "What do you eat?") | 511 | ~511 |
| Total | 672 | ~672 (multilingual_v2) |

No Meshy spend and no new narration. ElevenLabs STT usage was not measured. The conversation budget was 2161 characters, so about 1489 remained.

## Kiro inference
3 plan-personas runs (2 dry, 1 recorded), 1 direct latency probe (4545 ms), the smoke turn (about 5.5 s server latency) and the headset turns. The runner does not report credits, so Kiro credits were not measured; IDE credits were not measured either.

## Latency
About 5 to 6 s per turn, dominated by the agent call.

## Limitations
- Persona and fact content is model-generated and needs parent review.
- Safety checks are heuristics.
- The bat's greeting uses the plural "We are…", generated before the singular rule.
- The older analysis has no `characterEligibility` flags, so eligibility falls back to kind=character.
- Old pending greeting and fallback variants remain unused in the ledger.
- Crew is not live-tested.
- The speech bubble may cover the active card.
- The Fun Facts toggle is not yet headset-validated.
