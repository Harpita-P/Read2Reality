# Requirements Document

## Introduction

Spec 9 (Vocabulary Tracking and Parent Flashcards) gives a parent a simple overview of which vocabulary words a child has mastered and which need more practice, grouped by the skill shown in the Read2Reality (WonderPages-XR) activities on the Meta Quest 3S. Progress is stored by the existing backend, shown in the companion app, and turned into simple flashcards for words that need practice. Words and skills are derived at read time from the existing `experience.json` plan, so existing packages, jobs and the Ready screen keep working. No AI calls, accounts, cloud database or charts are added. The stable checkpoint is commit d1030f0.

The labels describe activity performance only. They are not a clinical or formal educational assessment.

Several mappings are ambiguous (word identity, spelling attempts, spatial credit, sessions). Each has a recommended default listed in "Open questions and ambiguous mappings" in design.md. The requirements below assume those defaults.

## Glossary

- **Tracker**: The progress capture, storage and derivation feature as a whole.
- **XR_Runtime**: The Quest 3S app in `apps/xr-runtime`.
- **Backend**: The Node.js service in `services/backend`.
- **Companion**: The parent web app in `apps/companion`.
- **Skill**: One of Spelling (`word-building`), Auditory-Semantic Association (`sound-association` in `hear-and-find` mode), Color Recognition (`color-and-paint`), Spatial Understanding (`spatial-placement`).
- **Word_Key**: The lowercase normalised identifier of a word within one book (design.md, open question 1).
- **Submitted_Attempt**: One judged answer reported by an activity controller through `onAttempt(correct)`. Grabs, touches without a choice, sound replays, hints and movement are not submitted attempts.
- **Attempt_Outcome**: A record of one Submitted_Attempt: activity id, skill, Word_Key, `correct`, time.
- **Word_Skill_Status**: `mastered`, `needs-practice` or `not-practiced` for one word and one skill.
- **Progress_Store**: The Backend's file-based store of Attempt_Outcomes per book and page.
- **Reporter**: The XR_Runtime module that sends outcomes to the Backend with a retry queue.
- **Flashcard**: A parent-led study card for one word and one skill, shown in the Companion.
- **Pairing_Token**: The Bearer token the Companion uses for parent routes.

## Requirements

### Requirement 1: Capture submitted attempts

**User Story:** As a parent, I want only real answers counted, so that the overview reflects what my child actually did.

#### Acceptance Criteria

1. WHEN an activity controller calls `onAttempt(correct)`, THE XR_Runtime SHALL record one Attempt_Outcome carrying the `correct` value.
2. THE XR_Runtime SHALL record Spelling attempts only for letter placements judged by the word controller.
3. THE XR_Runtime SHALL record Auditory-Semantic Association attempts only for a chosen entity in `hear-and-find` mode, credited to the entity that owns the sound.
4. THE XR_Runtime SHALL record Color Recognition attempts only when a colour is applied, and SHALL NOT record a touch made with no colour selected.
5. THE XR_Runtime SHALL record Spatial Understanding attempts only when a subject is released near a reference and judged (correct snap or near miss).
6. THE XR_Runtime SHALL NOT record grabs, moves, hints, sound replays, skips or Back navigation as attempts.
7. WHEN the sequencer restarts a page session, THE XR_Runtime SHALL start a new session identifier and keep earlier sessions' outcomes unchanged.
8. THE XR_Runtime SHALL keep the existing `ActivityResult` fields and add only optional fields.

### Requirement 2: Derive status

**User Story:** As a parent, I want a clear status per word and skill, so that I know what to practise.

#### Acceptance Criteria

1. THE Tracker SHALL derive Word_Skill_Status from the plan in `experience.json` plus the stored Attempt_Outcomes, with no separate stored status.
2. WHEN the first Submitted_Attempt of a word's item in the latest session that has an attempt is correct, THE Tracker SHALL derive `mastered`.
3. WHEN that first Submitted_Attempt is incorrect, THE Tracker SHALL derive `needs-practice`, including when the item is completed later in the same session.
4. WHEN a word has an applicable activity for a skill and no stored outcome, THE Tracker SHALL derive `not-practiced`.
5. THE Tracker SHALL derive each word's status independently for each applicable skill.
6. WHEN a skill has no activity for a word in the plan, THE Tracker SHALL omit that skill for that word.
7. WHEN a Spelling item has no completion in a session, THE Tracker SHALL derive the status from that session's outcomes only if it has an incorrect first placement, and otherwise treat the session as not counted.

### Requirement 3: Persist and deliver

**User Story:** As a parent, I want Quest results on my phone after restarts, so that I can review them anywhere on my network.

#### Acceptance Criteria

1. WHEN the XR_Runtime records an Attempt_Outcome, THE Reporter SHALL send it to the Backend in an idempotent batch.
2. IF the Backend is unreachable, THEN THE Reporter SHALL keep the outcomes in a localStorage queue and retry on the next outcome, page load and every 30 seconds.
3. THE Backend SHALL write outcomes atomically to files under `.generation/<book>/progress/` so that they survive a server restart.
4. WHEN a batch repeats an outcome id already stored, THE Backend SHALL ignore the duplicate.
5. IF a batch has an unknown book or page, an unknown activity id, an invalid field, or exceeds the size or rate limit, THEN THE Backend SHALL reject it with a 4xx status and store nothing.
6. THE Backend SHALL protect the progress read and delete routes with the Pairing_Token.

### Requirement 4: Parent dashboard

**User Story:** As a parent, I want a minimal Vocabulary Progress screen, so that I can see mastered and practice words at a glance.

#### Acceptance Criteria

1. THE Companion SHALL provide one word-centric Vocabulary Progress screen at `/progress` (see the addendum). It takes no `?book=&page=`.
2. THE Companion SHALL link to Vocabulary Progress from the home screen and from the Ready screen.
3. THE Companion SHALL list each practiced word once, with its practiced skills and a label of Mastered or Needs Practice. Unattempted pairs are hidden.
4. WHILE nothing has been practiced, THE Companion SHALL show "No practice yet. Play the activities on the Quest and your child's words appear here."
5. THE Companion SHALL say briefly that Mastered means the activity was done correctly on the first try, as practiced most recently, and is not a formal learning assessment.
6. THE Companion SHALL use plain language and no charts or aggregate statistics.

### Requirement 5: Flashcards

**User Story:** As a parent, I want ready-made flashcards for words needing practice, so that I can practise together without extra setup.

#### Acceptance Criteria

1. WHEN a word has `needs-practice` for a skill, THE Companion SHALL offer a Flashcard for that word and skill.
2. THE Companion SHALL build each Flashcard from existing package data (vocabulary, narration, sound effect, colour and relation fields) with no AI call and no paid generation.
3. WHEN a Flashcard shows a 3D model, THE Companion SHALL load the model preview only after the parent taps it.
4. THE Companion SHALL play only the word's own sound effect on the Auditory-Semantic Association Flashcard and SHALL NOT substitute narration. WHERE the word has no sound effect, THE Companion SHALL say so on the card.
5. THE Companion SHALL reveal the answer on a Flashcard when the parent taps Reveal.

### Requirement 6: Compatibility

**User Story:** As a developer, I want existing books and sessions to keep working, so that nothing regresses.

#### Acceptance Criteria

1. THE Tracker SHALL work with existing packages without repackaging.
2. WHEN a stored `ActivityResult` has no outcome fields, THE Tracker SHALL ignore it for status.
3. THE Backend SHALL leave the existing `activities` toggle, job and Ready flows unchanged.
4. IF the Reporter or Backend fails, THEN THE XR_Runtime SHALL continue the activity without any visible change for the child.

### Requirement 7: Privacy and deletion

**User Story:** As a parent, I want progress kept local and deletable, so that my child's data stays under my control.

#### Acceptance Criteria

1. THE Tracker SHALL store only outcome fields (ids, Word_Key, correct, time), with no speech, transcript, image or name.
2. THE Progress_Store SHALL stay in local gitignored files, with no accounts and no cloud database.
3. WHEN the parent confirms Delete progress, THE Backend SHALL remove that page's progress files.
4. THE Tracker SHALL keep one anonymous progress profile per book.

### Requirement 8: Out of scope

**User Story:** As a maintainer, I want a bounded scope, so that the milestone stays small.

#### Acceptance Criteria

1. THE Tracker SHALL NOT call any AI or paid provider.
2. THE Tracker SHALL NOT add charts, accounts, cross-book analytics or a cloud database.
3. THE Tracker SHALL NOT scan, plan, regenerate or repackage the live test book `story-b817/page-1`.

## Addendum: word-centric dashboard

1. THE Companion SHALL show one screen: a title, a one-line explanation, a Practice Flashcards button (hidden when nothing needs practice) and one card per practiced word with one line per practiced skill (status dot plus text). It SHALL NOT show story cards, book or page ids, counts, pills, statistics, a list of experiences or per-experience routes.
2. Only parent-generated experiences count: a book with at least one companion job record that has a package. CLI fixtures and probes are excluded.
3. For each word and skill the latest outcome (most recent `lastPracticedAt`) across those experiences decides the status.
4. `GET /api/progress/words` (Bearer) returns the aggregate. `DELETE /api/progress/words` (Bearer) clears the progress files of parent-generated pages only. The per-page routes remain.
5. Flashcards for all Needs Practice pairs are built lazily from each pair's own package. Tracking, derivation, storage and the Quest reporter are unchanged.

## Addendum: Learning Dashboard (supersedes "no charts")

By deliberate user decision, the companion `/progress` screen is now a Learning Dashboard. This supersedes the earlier statements that the screen has no charts, percentages or aggregate statistics (introduction, Requirement 6.6 and the Tracker "no charts" constraint). It adds overview metrics, an SVG skill-composition donut, per-skill mastery bars, deterministic insights and a word collection with 3D previews. Mastery rules, tracking, persistence, the Quest reporter and the `GET /api/progress/words` contract are unchanged. Percentages use distinct practiced word-skill pairs as the denominator, not attempts. Accounts, cross-book analytics and a cloud database remain out of scope.
