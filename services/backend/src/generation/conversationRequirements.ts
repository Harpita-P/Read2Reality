// Talk to the Story: stored personas of a page and their greeting and fallback requirements.
// Each line is a narration requirement (same key hash, ledger, cache and steps as Read Aloud) with a
// `role` and a `characterId`, so it never changes story, discovery, sound or Read Aloud keys.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CONVERSATION_CONFIG, NARRATION_DEFAULTS, type CharacterPersona, type NarrationVoiceSettings, type RequirementInputs } from '@wonderpages/shared';
import { planFeatures } from './features';
import type { Paths } from './paths';
import { narrationHash, type PlannedRequirement } from './requirements';
import { readConversationConfig } from './runConfig';

export const PERSONAS_SCHEMA_VERSION = 'page-personas.v1' as const;

export interface PersonasFile {
  schemaVersion: typeof PERSONAS_SCHEMA_VERSION;
  bookId: string;
  pageId: string;
  /** Hash of the voice list the personas were chosen from. */
  voiceListHash: string;
  personas: CharacterPersona[];
}

export const personasFile = (paths: Paths, pageId: string): string => join(paths.page(pageId), 'personas.json');

/** The page's stored personas, or undefined when `plan-personas` has not run. */
export function readPersonas(paths: Paths, pageId: string): PersonasFile | undefined {
  const f = personasFile(paths, pageId);
  if (!existsSync(f)) return undefined;
  const j = JSON.parse(readFileSync(f, 'utf8')) as PersonasFile;
  return j.schemaVersion === PERSONAS_SCHEMA_VERSION && Array.isArray(j.personas) ? j : undefined;
}

type NarrationInputs = Extract<RequirementInputs, { kind: 'narration' }>;

/** ElevenLabs voice settings of a persona (speed, stability, similarity, style). */
export function personaVoiceSettings(p: CharacterPersona): NarrationVoiceSettings {
  const s = p.voice.settings;
  return { stability: s.stability, similarity_boost: s.similarityBoost, style: s.style, use_speaker_boost: true, speed: s.speed };
}

export interface CharacterRequirements {
  entityRef: string;
  greeting: PlannedRequirement;
  fallback: PlannedRequirement;
}

function line(bookId: string, p: CharacterPersona, role: 'greeting' | 'fallback', text: string): PlannedRequirement {
  const inputs: NarrationInputs = {
    kind: 'narration',
    sentenceId: `${role}-${p.entityRef}`,
    text,
    role,
    characterId: p.entityRef,
    voiceId: p.voice.voiceId,
    modelId: p.voice.modelId,
    outputFormat: NARRATION_DEFAULTS.outputFormat,
    settings: personaVoiceSettings(p),
  };
  const hash = narrationHash(inputs);
  return { key: `${bookId}:narration:${hash}`, hash, inputs, role };
}

/** A greeting and a fallback requirement per persona. Identical text, voice and settings share a key. */
export function characterRequirements(bookId: string, personas: readonly CharacterPersona[]): CharacterRequirements[] {
  return personas.map((p) => ({
    entityRef: p.entityRef,
    greeting: line(bookId, p, 'greeting', p.greeting),
    fallback: line(bookId, p, 'fallback', CONVERSATION_CONFIG.fallbackAnswer),
  }));
}

/** Distinct greeting and fallback requirements of a list of personas. */
export function conversationPlanned(bookId: string, personas: readonly CharacterPersona[]): PlannedRequirement[] {
  const out = new Map<string, PlannedRequirement>();
  for (const c of characterRequirements(bookId, personas)) {
    for (const r of [c.greeting, c.fallback]) if (!out.has(r.key)) out.set(r.key, r);
  }
  return [...out.values()];
}

/**
 * The greeting and fallback requirements of the page, by what was PLANNED, not by what is approved right now:
 * the page has personas, the page feature `conversations` is on and run.json enables conversations for the page.
 * (`approved` alone also counts, as before.) Approval only gates execution: the narration step skips these lines
 * with APPROVAL_REQUIRED, so they stay in the queue and the reports after approvals are revoked at the end of a run.
 */
export function pageConversationRequirements(paths: Paths, bookId: string, pageId: string): PlannedRequirement[] {
  const stored = readPersonas(paths, pageId);
  if (!stored || stored.personas.length === 0) return [];
  const cv = readConversationConfig(paths, bookId);
  const planned = planFeatures(paths, pageId).conversations && cv.enabled && cv.enabledPages.includes(pageId);
  if (!cv.approved && !planned) return [];
  return conversationPlanned(bookId, stored.personas);
}
