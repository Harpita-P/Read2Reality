# Read2Reality — Product

## Purpose

Read2Reality is a generative mixed reality reading companion that helps parents encourage reading and vocabulary discovery in their neurodivergent children. It is not a clinical intervention.

## Core Workflow

1. **Scan** — Parent scans a physical storybook page with the mobile companion web app.
2. **Extract** — OCR and multimodal AI extract text and illustrations from the page.
3. **Plan** — Kiro agents analyze the text (`storybook-analyst`) and plan each sentence's 3D scene and vocabulary activities (`scene-architect`, the Scene & Interaction Planner). Deterministic code validates the plan and owns all coordinates and child-facing text.
4. **Experience** — Children explore each sentence on Meta Quest 3S through four vocabulary activities (below).

## Vocabulary Activities (MVP)

1. **See & Speak** — a 3D entity appears and the child is asked "What is this?" and answers aloud. Independent recall, assisted recall (structured hint), guided repetition and a nonverbal word-card alternative are tracked separately. Answers are judged on word identification, not pronunciation.
2. **Spatial Placement & Grouping** — the child grabs entities and places them near, beside, inside, on, under, above, below, in front of or behind another, or gives them to a character.
3. **Listen & Identify** — touch an entity to hear its sound, or hear a sound and find the entity. Sounds are optional, replayable and volume-adjustable.
4. **3D Word Building** — the child arranges grabbable procedural 3D letters into slots to spell a word.

Character animation, skeletal rigging and animated story reenactment are not part of the MVP.
5. **Reinforce** — Vocabulary progress synchronizes with the parent's illustrated flashcard collection.

## Scope

- **In scope:** the browser-based Quest 3S mixed reality experience and the parent companion web app (book scanning, experience generation, launch, vocabulary tracking, flashcards).
- **Out of scope:** mobile AR and alternative phone-based reading experiences. Do not implement or prepare infrastructure specifically for them.

## Design Principles

- No predefined book catalog. Every experience is generated fresh from the scanned page.
- Child-friendly sensory defaults with adjustable intensity (sound, motion, visual density).
- Positive feedback only; no failure states visible to the child.
- Parents retain full control over sessions, vocabulary targets, and progress review.

## Per-page limits

- One Talk to the Story character, one sound-effect character and up to two Word Discoveries (three facts each) per page. Every story character and object still appears in the reading scenes.
- Word Building holds at most five spellings per page, including up to two extra verb or adjective words per sentence that reuse existing models (no new assets).

## Hackathon Context

Submitted to Kiroween under the **Frankenstein** category — stitching together Kiro IDE, Kiro CLI V3, Kiro Crew, and MCP to create something that shouldn't exist yet. Track actual Kiro feature usage for the submission writeup.
