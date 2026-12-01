# Spec 5 live validation (dynamic-xr-scene-integration, task 10)

Device: Meta Quest 3S, physical headset, served over `https://localhost:5173`. Package: `experiences/farm-fixture/page-1/`, served from the gitignored folder and not modified. No regeneration and no paid calls (Meshy, ElevenLabs, Kiro inference) were made. The farm page is a test fixture only. No credential, absolute user path or session id appears here. Everything below was confirmed by the user on the headset unless marked otherwise.

## 1. First headset session

Passed:
- All three sentence scenes render correctly.
- Asset sizing and placement look good.
- Hens can be grabbed.
- Sound playback works.
- All navigation buttons work.

## 2. Explore-mode override

All generated models are grabbable in Read & Explore mode through a runtime `interactionMode` (`explore` by default). The planned ScenePlan interaction types are kept unchanged for Spec 7. Verified as part of the next session.

## 3. Read & Explore polish session

Verified on the headset:
- Sentence panel with large text, a progress indicator and a placement that does not block the book or the models.
- Word highlighting on touch and on grab: soft yellow, gentle fade, generic matcher with plural and multi-word support.
- Only sentence-relevant entities are shown. Sentence 2 shows only the rooster; bat and barn stay in the plan as distractors.
- Contextual Listen button beside the rooster; it follows the rooster when it is moved.
- Audio playback.
- Asset sizing, placement, grabbing and sentence navigation.
- Labelled Back / Next / Restart buttons integrated under the panel.

| Sentence | Shown entities (highlight) | Hidden distractors | Listen |
|---|---|---|---|
| s1 "The hens were sleeping on their nests." | hen ("hens"), nest ("nests") | none | none |
| s2 "Even the roosters took a rest." | rooster ("roosters") | bat, barn | rooster |
| s3 "The little black bats flew away out of the barn at the end of the day." | bat ("little black bats"), barn ("barn") | none | none |

## 4. Grab-release issue (resolved, verified on the headset)

- **Symptom:** a model, mostly the rooster, stayed attached after the pinch was released.
- **Root cause:** on entities with both `PokeInteractable` and `OneHandGrabbable`, the IWSDK touch pointer (2 cm down radius) pressed first and the `@pmndrs/handle` store captured it (`multitouch: false`). The pinch release went only to the grab pointer, so the touch pointer never lifted and the model followed the finger. Occasional cases on other models came from a dropped single-frame pinch-end during a hand-tracking blip.
- **Fix, in `InteractionSystem`:**
  - A touch guard calls `GrabSystem.forceRelease` when a touch pointer takes the grab.
  - A safety release fires when the holder is not a hand grab pointer, or the pinch has been inactive for more than 0.2 s.
  - Highlighting stays intact on touch and on grab.

## 5. Implemented, awaiting physical validation

Button press feedback, in the shared `PillButton` (used by Back, Next, Restart and Listen): the background turns dark charcoal (`#23262b`) while a finger presses the button and returns on release. A dimmed (disabled) button keeps its disabled look and shows no press colour. The face is redrawn only when the pressed state changes. Press and release come from the existing `onInteraction` / `onInteractionEnd` streams, so what triggers the action is unchanged. Checked only by `npx tsc --build`, the xr-runtime test typecheck and the xr-runtime Vitest suite (204 tests passed); not yet seen on the headset.

## 6. Not measured or not recorded

From the Task 10 checklist, not explicitly reported and so not recorded:
- Frame rate: not recorded.
- Per-sentence load times: not recorded.
- Forced-failure page check: not recorded.
- No-reload network check: not recorded.
- Reduced motion: not recorded.
- Recenter console hook: not recorded.

## 7. Operational note

A stale Vite process from another local project on port 5173 can intercept `https://localhost:5173`. Stop it before testing.
