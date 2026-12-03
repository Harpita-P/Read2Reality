# Requirements Document

## Introduction

Spec 7 adds interactive vocabulary activities to the Quest 3S runtime. After Read & Explore, a child can run up to four activity categories in a fixed order: Spatial Placement & Grouping, 3D Word Building, Listen & Identify and Color & Paint. See & Speak is dropped as a standalone activity for new plans; Read & Explore speech is unchanged. The Scene Architect, shared schema, validator and compiler gain Color & Paint. The existing farm package is moved to the new plan by recompiling the fixture intent and repackaging from cache, with no new Meshy or ElevenLabs calls.

TTS, pronunciation assessment, new AI agents, paid generation, mobile AR and the Spec 8 and 9 features are out of scope.

## Glossary

- **Planner**: The Scene Architect agent, the plan validator and the plan compiler in `packages/generation-engine`.
- **Color_And_Paint_Activity**: A planned activity naming an entity, a correct color, 2 to 4 distractor colors and a question.
- **Palette**: The fixed basic colors red, blue, green, yellow, orange, purple, black, white, brown, pink and gray.
- **Color_Grounding**: One of `story-text`, `illustration` or `appearance-recall`, stating why the correct color is true.
- **Legacy_Plan**: A stored plan containing a `see-and-speak` activity.
- **Activity_Runner**: The runtime component in `apps/xr-runtime/src/activities/` that runs the available activities in order.
- **Activity_Sequencer**: The pure logic in `packages/xr-behaviors/src/activities/` for order, progress, attempts and results.
- **Activity_Panel**: The in-scene panel showing the question, progress and navigation, styled like SentencePanel.
- **Activity_Result**: The shared record of one vocabulary word's performance in one activity.
- **Farm_Package**: The existing package `experiences/farm-fixture/page-1`.
- **Requirement_Key**: The asset cache key `<bookId>:<kind>:<hash(prompt+height)>`.
- **Runtime**: The WebXR application in `apps/xr-runtime`.

## Requirements

### Requirement 1: Planning contracts

**User Story:** As a parent, I want activities chosen from the page content, so that each page offers fitting practice.

#### Acceptance Criteria

1. THE Planner SHALL exclude `see-and-speak` from the activity categories that the Scene Architect instructions allow in new outputs.
2. WHEN the validator receives a new Scene Architect output containing a `see-and-speak` activity, THE Planner SHALL reject the output with a descriptive error.
3. WHEN the compiler receives a Legacy_Plan, THE Planner SHALL compile the legacy activity without error and THE Runtime SHALL skip it.
4. THE Planner SHALL accept a `color-and-paint` activity with an entity slug, a correct color, 2 to 4 distractor colors, a Color_Grounding and a question template.
5. IF a `color-and-paint` activity uses a color outside the Palette, repeats a color between the correct color and the distractors, or lists fewer than 2 or more than 4 distractors, THEN THE Planner SHALL reject the activity.
6. WHERE Color_Grounding is `story-text`, THE Planner SHALL require the correct color word to appear in the sentence text and to describe the named entity.
7. WHERE Color_Grounding is `illustration`, THE Planner SHALL require that the analysis carries that color for the named entity.
8. WHERE Color_Grounding is `appearance-recall`, THE Planner SHALL require the question to refer to the generated model's appearance and the correct color to appear in that entity's asset prompt.
9. IF a `color-and-paint` activity fits none of the three groundings, THEN THE Planner SHALL reject the activity.
10. THE Planner SHALL allow up to three `word-building` activities per page and SHALL require no category on any page.

### Requirement 2: Farm package migration

**User Story:** As a founder, I want the existing farm package on the new plan without paying for generation, so that I can validate on the Quest right away.

#### Acceptance Criteria

1. THE farm fixture intent SHALL replace the `see-and-speak` activity on the bat in sentence s3 with a `color-and-paint` activity grounded in the text "little black bats", with correct color black and distractors that differ from black and from each other.
2. WHEN the updated intent is compiled and recorded, THE backend SHALL write the new plan to `.generation/farm-fixture/pages/page-1/plan.json`.
3. WHEN Direct mode runs on the farm book with approvals off, THE backend SHALL reuse every succeeded asset and sound from cache and make no provider call.
4. THE updated intent SHALL keep every entity asset prompt and height byte-identical, so that the set of Requirement_Keys is unchanged.
5. IF repackaging would create a Requirement_Key that is not already succeeded in the ledger, THEN THE backend SHALL leave the Farm_Package unchanged and report the key.
6. THE documentation SHALL list the exact commands for recompiling, recording and repackaging.

### Requirement 3: Activity progression

**User Story:** As a child, I want to move through activities at my own pace, so that I do not need to read every word aloud first.

#### Acceptance Criteria

1. WHEN Read & Explore finishes the last sentence of the page, THE Runtime SHALL show a reading-complete panel with a "Start Activities" button.
2. WHILE the Runtime is in Read & Explore, THE navigation controls SHALL offer a control that enters the activities at any time.
3. WHEN the activities start, THE Activity_Runner SHALL run the available activities in the order Spatial Placement & Grouping, 3D Word Building, Listen & Identify, Color & Paint.
4. WHILE an activity runs, THE Activity_Panel SHALL show the question, the progress as "Activity N of M", and the controls Back, Skip/Next and Restart.
5. WHEN a child gives a wrong answer, THE Activity_Panel SHALL show gentle feedback and allow another attempt without restarting.
6. WHEN the last activity ends, THE Runtime SHALL show a positive page-complete screen.
7. THE Activity_Sequencer SHALL contain the ordering, progress, attempt and result logic with no dependency on rendering or on a device type.
8. THE Runtime SHALL reuse SceneDirector, SentenceStage, the GLB loader, InteractionSystem, PillButton and SoundPlayer.

### Requirement 4: Spatial Placement & Grouping

**User Story:** As a child, I want to move the objects to where they belong, so that I learn position words by doing.

#### Acceptance Criteria

1. WHEN a spatial activity starts, THE Runtime SHALL show the planned subject and reference instances and make each subject instance grabbable.
2. WHILE a subject is held and when it is released, THE Activity_Sequencer SHALL judge the planned relation (on, inside, next to or grouped with) from the world positions and bounding boxes of the instances, using a forgiving contact or proximity tolerance (at least 5 cm, 0.4 × the smaller object's largest dimension) and 1.5× that for directional relations.
3. WHEN a subject is recognised as correctly placed, THE Runtime SHALL release it, snap it to the target position at once and show positive feedback.
4. WHERE the plan has several subject instances and several reference instances, THE Activity_Sequencer SHALL accept a placement only when each reference instance holds at most one subject.
5. WHEN a placement is incorrect, THE Runtime SHALL leave the object where released and allow another try.
6. THE Runtime SHALL take the question text and the entities from the compiled plan data.

### Requirement 5: 3D Word Building

**User Story:** As a child, I want to build a word from letter blocks, so that I connect the spelling with the object.

#### Acceptance Criteria

1. WHEN a word-building activity starts, THE Runtime SHALL show the word's generated model as a reference, one word at a time.
2. THE Runtime SHALL show scrambled, grabbable, rounded 3D letter blocks with a letter on the faces, and empty slots for the word.
3. WHEN a block is released near an empty slot, THE Runtime SHALL snap the block into the slot, turn the slot green and show positive feedback if the letter is right.
4. IF a block is placed in a slot that expects a different letter, THEN THE Runtime SHALL mark the slot soft red and allow the block to be picked out and moved again.
5. WHERE a word repeats a letter, THE Activity_Sequencer SHALL judge slots by letter, so repeated letters are interchangeable.
6. WHEN every slot holds its correct letter, THE Runtime SHALL show positive feedback and move to the next word.

### Requirement 6: Listen & Identify

**User Story:** As a child, I want to hear a sound and pick the matching object, so that I link sounds with words.

#### Acceptance Criteria

1. WHEN a hear-and-find activity starts, THE Runtime SHALL show the planned question, all model options and one Listen button.
2. WHEN the child presses Listen, THE Runtime SHALL play the planned sound through SoundPlayer.
3. WHEN the child touches the correct model, THE Runtime SHALL turn the model green and show positive feedback.
4. WHEN the child touches an incorrect model, THE Runtime SHALL show gentle retry feedback.
5. WHILE the activity runs, THE Runtime SHALL hide per-model Listen buttons and show no indication of the answer before the child chooses.

### Requirement 7: Color & Paint

**User Story:** As a child, I want to pick a color and paint an object, so that I learn color words.

#### Acceptance Criteria

1. WHEN a Color_And_Paint_Activity starts, THE Runtime SHALL show the entity with a neutral light material that keeps the geometry and shading.
2. THE Runtime SHALL give each shown instance its own cloned materials and leave shared GLB materials and other instances unmodified.
3. THE Runtime SHALL show a painter's palette with one paint blob for the correct color and each distractor color.
4. WHEN the child touches a paint blob, THE Runtime SHALL select it and show a paintbrush in that color on the index fingertip of the nearest hand.
5. WHEN the child touches the model with a selected color, THE Runtime SHALL tint the model to that color with a short fade and a painting effect.
6. WHEN the selected color is correct, THE Runtime SHALL fade in the original textured materials and show positive feedback.
7. WHEN the selected color is incorrect, THE Runtime SHALL show gentle feedback, restore the neutral material and allow another selection.
8. WHEN the activity ends or restarts, THE Runtime SHALL restore the original materials.

### Requirement 8: Vocabulary performance results

**User Story:** As a parent, I want activity results recorded, so that later specs can show progress.

#### Acceptance Criteria

1. THE shared package SHALL define `ActivityResult` with target vocabulary, activity type, attempts, completed, assistance used (skips, hints, replays), and start and end timestamps.
2. WHEN a child finishes or skips an activity item, THE Activity_Sequencer SHALL record one Activity_Result in memory for that session.
3. THE Runtime SHALL expose the session results on `window.__wonderpages.activities`.
4. WHEN a result is recorded, THE Runtime SHALL write the latest page session to localStorage.
5. WHEN a stored page session cannot be parsed, THE Runtime SHALL discard it and start an empty session.

## Addendum: per-page limits and vocabulary expansion
One page carries at most one Talk to the Story character, one sound-effect character, one Word Discovery (three facts and visuals) and five Word Building spellings in total. Story characters and objects in the reading scenes are never capped. Deterministic code enforces the limits (`planning/pageCaps.ts`, `planning/extraWords.ts`, `talkCandidates`, `DISCOVERY_CONFIG.maxPerPage`, `PAGE_EXTRA_LIMITS` in `packages/shared`), so they hold even if an agent over-produces, in Direct and Crew modes alike. Older packages and stored progress load unchanged.
Word Building also takes up to two extra verb/adjective words per sentence (analyst `partOfSpeech`, exact surface form such as `pecked` or `golden`). They are never given new models, animations or sounds: the activity reuses a relevant sentence entity's model plus a sentence cue with the word blanked (`cue`, `wordType` on the compiled activity), or is text-only. Function words and words outside 3-8 letters are filtered. At most five spellings per page, noun spellings included. Sound effects are generated for one character per page.
