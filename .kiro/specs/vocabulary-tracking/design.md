# Design Document

## Overview

Spec 9 adds first-attempt tracking to the four activity skills, stores outcomes through the existing backend, and shows a Vocabulary Progress dashboard and flashcards in the companion. Status is never stored. It is derived at read time from the page plan in `experience.json` plus the stored outcomes, so existing packages need no repackaging.

Live test book: `story-b817/page-1` (hen and calf). Its plan has `word-building` HEN, SEED (s1) and FENCE (s2), and `sound-association` hear-and-find with `calf-moo` (s2). It has no Color & Paint and no spatial activity. The live test therefore exercises only Spelling and Auditory-Semantic Association. Color Recognition and Spatial Understanding are covered by unit tests and fixtures only. Earlier sessions exist only in the headset's localStorage without per-attempt correctness and cannot be backfilled, so the dashboard starts empty.

## Open questions and ambiguous mappings

Each item has a recommended default. The requirements and design use the default unless the user changes it.

1. **Word identity.** Spelling uses letters (`HEN`), other skills use entity slugs (`hen`). Plurals in the sentence ("hens") differ from slugs.
   - Default: `wordKey = lowercase`. Entity skills use the entity slug. Spelling uses the lowercased target letters. When a spelled word equals an entity slug, or the entity's singular name, both share one wordKey, so HEN and `hen` become one row. A spelled word with no matching entity (not the case in story-b817, where SEED is an entity) gets its own row with Spelling only. Plurals are not stemmed. If a plan spells "hens" and has entity `hen`, they are two rows.
2. **Spelling attempts.** An attempt is a letter placement, not a word.
   - Default: Mastered requires completion with zero incorrect placements before completion, even if the wrong block was removed later. Removing and re-placing a correct letter is not an attempt unless the controller judges it again, and then it counts as a correct placement. A word started but not completed counts as Needs Practice if any placement was wrong, otherwise the session is ignored (not "in progress"). No "in progress" status exists.
3. **Listen & Identify.** Default: only the entity that owns the sound is credited. Distractors are not credited. Sound replays are not attempts. A wrong first poke gives Needs Practice. Only `hear-and-find` counts. `touch-to-hear` has no judged answer and is not tracked.
4. **Color & Paint.** Default: credit the entity word (for example `bat`), store the colour as `detail` (`black`), and record a wrong colour as an incorrect attempt. Touching with no colour selected records nothing. Colour-word rows are not created.
5. **Spatial Understanding.** Default: credit the subject word only. The reference appears as detail text ("on the nest"). With several instances, one wrong judged drop on any instance of that subject makes the first attempt incorrect. Submitted means the controller's judged release: `onAttempt(true)` on a snap and `onAttempt(false)` on a near miss. A drop onto an already-occupied reference is not specially handled. It records whatever the controller reports. Plain grabs and moves record nothing.
6. **Sessions and time.** Default: the latest session that has at least one attempt for the word and skill decides the status. `lastPracticedAt` is kept. A session is one page play, identified by a `sessionId` created at page start and renewed on restart. Skip, Back and leaving are not attempts. A skip after a wrong first attempt stays Needs Practice within that session. A later session can reach Mastered.
7. **Not Practiced scope.** Default: a (word, skill) pair exists only when the plan has an applicable activity for it. Words with no applicable activity do not appear.
8. **Multiple children.** Default: one anonymous profile per book. Two children on the same book merge. Out of scope. The parent can Delete progress between children.
9. **Delivery and trust.** The Quest POST has no Pairing_Token, like the conversation endpoint. Another LAN device could post fake progress. Mitigations: loopback binding, Origin/Host allowlist, book and page and activity ids checked against the stored plan, `correct` must be boolean, 16 KB body limit, 50 outcomes per batch, a per-minute rate limit, and a per-page cap of 2,000 outcomes. Fake outcomes can only change labels on that page. Parents can delete them. Accepted risk for the MVP.
10. **Flashcards.** Default: skill-specific and parent-led, and they reveal the answer. Content per skill is in the Flashcards section. The hen has no sound effect, so its audio card says so. Narration is never substituted for a missing sound effect. Large GLBs load only on tap through signed URLs. There are no thumbnails.
11. **Backward compatibility.** Old `ActivityResult` records in localStorage lack outcomes and are ignored. Old packages work because the plan is read as is. Books made before this spec have the same plan fields, so wordKeys derive the same way. The `activities` toggle has no effect on tracking and stays unchanged.
12. **Other findings.**
    - `ActivityRunner` drops the `correct` flag at about line 296 (`c.onAttempt = () => ...`). Task 1 threads it through.
    - `sequencer.restart()` resets attempt counts. Outcomes are append-only and unaffected, and restart renews the `sessionId`.
    - Sound-association items with `touch-to-hear` still produce an `ActivityResult` but no outcomes.
    - Time is the Quest's clock. Ordering uses `at` with the batch index as tiebreaker, and a skewed clock only affects "latest session" selection.

## Architecture

```mermaid
flowchart LR
  C[Controllers onAttempt correct] --> R[ActivityRunner]
  R --> S[Sequencer + results store]
  R --> P[Reporter queue localStorage]
  P -- POST /api/progress --> B[Backend]
  B --> F[(.generation/book/progress/page.jsonl)]
  F -- GET Bearer --> D[Companion /progress]
  E[(experience.json plan)] --> D
  D --> K[Flashcards]
```

Derivation runs in the companion from `experience.json` (open `GET /api/experiences/<book>/<page>`) and `GET /api/progress/<book>/<page>`. The derivation function lives in `packages/xr-behaviors` (pure), so the backend can reuse it later.

## Components and Interfaces

### Shared contracts (`packages/shared/src/activity-result.ts`, new `vocabulary-progress.ts`)

```ts
export type TrackedSkill = 'spelling' | 'auditory-semantic' | 'color' | 'spatial';
export type WordSkillStatus = 'mastered' | 'needs-practice' | 'not-practiced';

export interface AttemptOutcome {
  id: string;            // `${sessionId}:${activityId}:${n}` (idempotency key)
  sessionId: string;
  activityId: string;
  sentenceId: string;
  skill: TrackedSkill;
  wordKey: string;
  correct: boolean;
  detail?: string;       // colour word, relation text, or the placed letter
  at: string;            // ISO 8601
}
// ActivityResult gains optional fields only:
//   firstAttemptCorrect?: boolean; sessionId?: string;
```

### Capture (`xr-behaviors` and `xr-runtime`)

- `sequencer.recordAttempt(correct?: boolean)` and the results store keep `attempts: number` and set `firstAttemptCorrect` on the first call. They return the outcome fields to the runner.
- `ActivityRunner` changes `c.onAttempt = (correct) => { if (live()) sequencer?.recordAttempt(correct); reporter.add(...) }`. It builds the `AttemptOutcome` from the current plan item (skill, wordKey, detail).
- Submitted attempt per controller:

| Controller | Submitted attempt | Incidental (not recorded) |
|---|---|---|
| WordController | Letter placement judged by `slotStatus` (line ~312) | Grabbing, moving, removing a block |
| ListenController | Chosen entity in hear-and-find (credit the sound owner) | Sound replay, distractor selection is recorded as incorrect for the owner |
| ColorController | Colour applied (line ~176) | Touch with no colour selected |
| SpatialController | Release near a reference: `true` on snap, `false` on near miss | Grab, carry, release far from all references |

For Listen, a wrong poke on a distractor records `correct: false` for the owner word, which is the intended Needs Practice signal. Distractors are not credited as words.

### Backend (`services/backend/src/progress/`)

- Storage: `.generation/<book>/progress/<page>.jsonl`, one outcome per line, append-only. Writes use a per-page in-process mutex and `appendFile` of whole lines. Reads skip a truncated last line. Duplicates are dropped by `id` at read and write time. This survives restarts. No derived summary file is needed (derivation is cheap).
- `POST /api/progress/<book>/<page>` (Quest, open, loopback and Origin/Host allowlist like the conversation route): body `{ outcomes: AttemptOutcome[] }`, validated strictly against the stored plan (known activity ids, skill matches the activity category, wordKey matches the plan). Response `{ accepted, duplicates }`. 4xx with no write on any invalid item.
- `GET /api/progress/<book>/<page>` (Bearer): returns outcomes.
- `DELETE /api/progress/<book>/<page>` (Bearer): removes the file.
- Vite proxy already forwards `/api`, so the Quest reaches the route through 5173.

### Quest Reporter (`apps/xr-runtime/src/progress/reporter.ts`)

Queue in localStorage key `wonderpages.progress.queue.<book>.<page>`. Flush after each outcome (debounced 500 ms), on page load, and every 30 s while the queue is non-empty. Remove items only after a 2xx. Failures are silent to the child.

### Derivation (`packages/xr-behaviors/src/progress/derive.ts`)

`deriveProgress(plan, outcomes): WordProgress[]` where `WordProgress = { wordKey, label, skills: { skill, status, lastPracticedAt?, detail? }[] }`.

1. Enumerate (wordKey, skill) pairs from plan activities (rules in question 1 and 7).
2. Group outcomes by pair and sessionId. Choose the session with the latest `at` among those with at least one outcome.
3. Order that session's outcomes by `at`. First outcome `correct` gives `mastered`, otherwise `needs-practice`.
4. No outcomes gives `not-practiced`.

The Spelling rule in question 2 is covered by step 3 because a word with a wrong first placement is `needs-practice` whether or not it was completed. A session whose placements are all correct but never completed still has a correct first outcome. To honour "Mastered requires completion", Spelling uses `mastered` only if the session also has an `ActivityResult`-style completion marker. The outcome stream carries it as a final `{ correct: true, detail: 'complete' }` record, so an unfinished all-correct session stays `not-practiced`.

### Companion

- Route: `/progress` only (word-centric, see the addendum). Entry points: a plain "Vocabulary progress" card on the home screen and a link on the Ready screen.
- Original per-page sketch (superseded by the addendum, kept for the status vocabulary):

```
Vocabulary Progress            [Delete progress]
hen    Spelling [Mastered]   Listen [Needs Practice]
seed   Spelling [Not Practiced]
calf   Listen [Not Practiced]
fence  Spelling [Not Practiced]
"These labels describe activity performance only. They are not a clinical or educational assessment."
Words to practise: [Flashcard: calf - Listen]
```

### Flashcards

Built by a pure `buildFlashcard(word, skill, packageData)` from existing package data. Each card is parent-led, shows the answer after Reveal, and loads `<model-viewer>` on tap through `/api/previews/sign`.

| Skill | Front | Reveal |
|---|---|---|
| Spelling | Model tap-to-load, empty letter boxes | The word spelled in letters |
| Auditory-Semantic | Play button for the word's own sound effect only; if none, the card says there is no sound effect | Model and the word |
| Color | Model and the prompt "What colour is it?" | Colour swatch and colour word (`detail`) |
| Spatial | Two models and the prompt "Where does it go?" | Relation text (`detail`) such as "on the nest" |

## Data Models

Stored per line: `AttemptOutcome` (above). No names, speech or transcripts. A completion marker is an outcome with `detail: 'complete'` for Spelling items. Limits: 2,000 outcomes per page file.

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system-essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

### Property 1: Status follows the first attempt of the latest session

For any plan and any list of outcomes, every (word, skill) pair offered by the plan is `not-practiced` if it has no counted outcome, `mastered` if the first outcome of its latest session is correct (and, for Spelling, complete), and `needs-practice` otherwise. Pairs not offered by the plan never appear, and shuffling the input order does not change the result.

**Validates: Requirements 2.2, 2.3, 2.4, 2.5, 2.6, 2.7**

### Property 2: Ingestion is idempotent

For any valid batch and any stored outcome set, ingesting the batch twice stores the same outcomes as ingesting it once, and the derived progress is unchanged.

**Validates: Requirements 3.1, 3.4**

## Error Handling

- Invalid batch: 4xx, nothing stored. Unknown book or page: 404. Rate limit: 429. Reporter keeps the queue on any non-2xx or network error.
- Missing or old `experience.json` fields: the word is skipped, not an error.
- Companion shows "Progress is unavailable right now" with a Retry button if the GET fails. An empty list shows the empty-state message.
- Corrupt last jsonl line is skipped on read.

## Testing Strategy

PBT applies to the pure derivation and ingestion functions only. UI, routes and Three.js capture use example tests and headset validation.

- Property tests with fast-check (100 iterations, tagged `Feature: vocabulary-tracking, Property N`) for Properties 1 and 2.
- Example unit tests: results store and sequencer threading, outcome validation (a few invalid shapes), `buildFlashcard` per skill, fixtures shaped like the story-b817 plan plus synthetic color and spatial plans.
- Headset validation on `story-b817/page-1`: Spelling (HEN, SEED, FENCE) and Listen (calf-moo), then check the dashboard on the phone and after a backend restart.
- One regression run before the final commit.

## Risks

- Unauthenticated Quest POST (question 9). Mitigated by validation, limits and delete.
- Word identity mismatches across skills (question 1).
- Clock skew affects only latest-session selection.
- Large GLB previews on a phone are slow. Mitigated by tap-to-load.
- Color and spatial capture cannot be tested live on story-b817.

## Addendum: word-centric dashboard

- **Aggregate route.** `GET /api/progress/words` (Bearer) returns `{ words: [{ word, label, skills: [{ skill, status: 'mastered' | 'needs-practice', detail?, lastPracticedAt?, source: { bookId, pageId } }] }] }`. Words are sorted by label, skills in `TRACKED_SKILLS` order. `source` exists only so the client can build flashcards from the right package; the UI never shows it. Code: `services/backend/src/progress/words.ts`.
- **Parent-generated rule.** `isParentGeneratedBook`: the book has at least one `.generation/_jobs/*/job.json`, and the page has `experiences/<book>/<page>/experience.json`. CLI fixtures and Crew probes (farm-fixture, farm-crew-probe) have no job record and are excluded. This is one small function so the rule is easy to change.
- **Latest outcome.** Each included page is derived with the existing `deriveProgress` and store. `not-practiced` pairs are dropped. Per (word, skill) the pair with the latest `lastPracticedAt` wins; an exact tie goes to the larger `book/page` id, so the result is deterministic.
- **Bulk clear.** `DELETE /api/progress/words` (Bearer) removes the progress files of included pages only and returns `{ deleted }`. Excluded books are never touched.
- **Companion.** `Progress.tsx` loads the aggregate once, reloads when the tab regains focus, and builds the list with `buildWordList`. Practice Flashcards builds one deck from all needs-practice pairs, fetching each distinct source package lazily (cached) and skipping cards whose package fails to load. `ProgressEntry` has no counts and no fetch.
- The earlier `GET /api/progress` (page counts) and per-page routes stay as API but the UI no longer uses them.

## Addendum: Learning Dashboard (supersedes "no charts")

The `/progress` screen is now a dashboard (this supersedes the earlier "no charts" design statements). Pure logic lives in `apps/companion/src/progress/summary.ts` (overview, largest-remainder composition, per-skill mastery, `buildInsights`) and `modelPath.ts`. Charts are hand-written SVG/CSS with no chart library. Word previews show a placeholder or cached poster; a single hidden `<model-viewer>` captures posters sequentially (skipping models over 25 MB via HEAD, switchable with `ENABLE_POSTER_CAPTURE`), and at most one interactive viewer loads on tap. The aggregate API, tracking and storage are unchanged.

## Addendum: per-page limits and vocabulary expansion
One page carries at most one Talk to the Story character, one sound-effect character, one Word Discovery (three facts and visuals) and five Word Building spellings in total. Story characters and objects in the reading scenes are never capped. Deterministic code enforces the limits (`planning/pageCaps.ts`, `planning/extraWords.ts`, `talkCandidates`, `DISCOVERY_CONFIG.maxPerPage`, `PAGE_EXTRA_LIMITS` in `packages/shared`), so they hold even if an agent over-produces, in Direct and Crew modes alike. Older packages and stored progress load unchanged.
Extra verb/adjective spellings use the existing Spelling skill: the surface form is the word key (`peck` and `pecked` are separate words), `deriveProgress`/`planPairs`, backend `validateBatch` and the word aggregation work unchanged. The aggregation adds an optional `wordType`; the dashboard shows a type icon when a word has no model, and flashcards show the sentence cue with a text-only front.
