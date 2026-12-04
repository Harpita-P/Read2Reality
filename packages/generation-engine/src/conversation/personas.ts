import {
  CHARACTER_PERSONAS_SCHEMA_VERSION,
  CONVERSATION_CONFIG as C,
  NARRATION_DEFAULTS,
  PAGE_EXTRA_LIMITS,
  type AnalysisEntity,
  type AnalysisMetrics,
  type AnalysisError,
  type AvailableVoice,
  type CharacterPersona,
  type CharacterVoiceProfile,
  type ConversationIssueCode,
  type StorybookAnalysis,
  type ValidationIssue,
} from '@wonderpages/shared';
import { runAgentForJson, type AgentRunOptions } from '../analysis/agentRun';
import { issuesToError, makeError } from '../analysis/errors';
import { creativeDirectionBlock } from '../analysis/prompt';
import { containsWholeWord } from '../analysis/validator';
import { containsBannedTerm } from './answer';
import { characterVoiceProfile } from './voiceProfile';

export const CHARACTER_PERSONA_DESIGNER_AGENT = 'character-persona-designer';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;
const isStrList = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');
const inUnit = (v: unknown): boolean => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1;
const wordCount = (s: string): number => s.trim().split(/\s+/).filter(Boolean).length;
const escapeJson = (json: string): string => json.replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026');
const show = (v: unknown): string => {
  const s = typeof v === 'string' ? v : JSON.stringify(v) ?? String(v);
  return s.length > 40 ? `${s.slice(0, 40)}...` : s;
};

/**
 * Eligibility for the persona step. The Analyst's flag decides when present. Old analyses carry no
 * flag, so the Persona Designer decides among entities of kind `character`; ordinary objects need
 * the Analyst's explicit flag.
 */
export function isEligibleCandidate(entity: AnalysisEntity): boolean {
  return entity.characterEligibility ? entity.characterEligibility.eligible : entity.kind === 'character';
}

/**
 * The ONE character of a page that can be talked to (`PAGE_EXTRA_LIMITS.talkCharacters`). Chosen from the
 * eligible candidates (optionally limited to `only`): the one in the most sentences, then a `character`
 * kind over an eligible object, then the earliest in the story. Deterministic; the Persona Designer never
 * decides how many characters get a persona, only designs the selected one.
 */
export function talkCandidates(analysis: StorybookAnalysis, only?: readonly string[]): AnalysisEntity[] {
  const first = (e: AnalysisEntity): number => analysis.sentences.findIndex((s) => s.id === e.firstSentenceId);
  return analysis.entities
    .filter((e) => isEligibleCandidate(e) && (!only || only.includes(e.slug)))
    .map((e, i) => ({ e, i }))
    .sort((a, b) => b.e.sentenceIds.length - a.e.sentenceIds.length || Number(b.e.kind === 'character') - Number(a.e.kind === 'character') || first(a.e) - first(b.e) || a.i - b.i)
    .slice(0, PAGE_EXTRA_LIMITS.talkCharacters)
    .map(({ e }) => e);
}
/**
 * Light heuristic: a greeting sentence that begins "We are" or "We're" is a plural self-introduction.
 * Used at planning time for new personas only; stored and packaged greetings are never re-validated.
 */
export function introducesAsGroup(greeting: string): boolean {
  return greeting.split(/(?<=[.!?])\s+/).some((s) => /^\W*we(?:\s+are\b|['\u2019]re\b)/i.test(s.trim()));
}

/**
 * Forces the default character voice speed onto newly designed personas. The designer is told the
 * default too, but the backend value is authoritative so every new character speaks at the same pace.
 */
export function withDefaultVoiceSpeed(personas: readonly CharacterPersona[], speed: number = C.voiceSpeed.default): CharacterPersona[] {
  return personas.map((p) => ({ ...p, voice: { ...p.voice, settings: { ...p.voice.settings, speed } } }));
}

/** Voice profile of the one character selected for the page (`talkCandidates`); undefined when none is eligible. */
export function selectedVoiceProfile(analysis: StorybookAnalysis, only?: readonly string[]): CharacterVoiceProfile | undefined {
  const entity = talkCandidates(analysis, only)[0];
  return entity ? characterVoiceProfile(analysis, entity) : undefined;
}
export interface PersonaContext {
  analysis: StorybookAnalysis;
  voices: readonly AvailableVoice[];
  /** The book's narration voice. A character voice must differ from the narrator. */
  narratorVoiceId?: string;
  /** The slugs the designer was asked about; the one persona kept is chosen among them. */
  only?: readonly string[];
}

export type ValidatePersonasResult =
  | { ok: true; personas: CharacterPersona[]; warnings: string[] }
  | { ok: false; issues: ValidationIssue[] };

/** Validates a parsed Persona Designer response against the analysis and the voice list. */
export function validatePersonas(raw: unknown, ctx: PersonaContext): ValidatePersonasResult {
  const issues: ValidationIssue[] = [];
  const warnings: string[] = [];
  const add = (path: string, code: ValidationIssue['code'], message: string): void => {
    issues.push({ path, code, message });
  };
  if (!isObj(raw)) return { ok: false, issues: [{ path: '$', code: 'INVALID_TYPE', message: 'Output must be a JSON object.' }] };
  if (raw.schemaVersion !== CHARACTER_PERSONAS_SCHEMA_VERSION) {
    add('schemaVersion', 'SCHEMA_VERSION_MISMATCH', `Expected "${CHARACTER_PERSONAS_SCHEMA_VERSION}".`);
  }
  for (const k of Object.keys(raw)) {
    if (k !== 'schemaVersion' && k !== 'personas') add(show(k), 'UNKNOWN_FIELD', 'Unknown field.');
  }
  if (!Array.isArray(raw.personas)) {
    add('personas', 'INVALID_TYPE', 'Expected an array.');
    return { ok: false, issues };
  }
  const entities = new Map(ctx.analysis.entities.map((e) => [e.slug, e]));
  // One persona per page: an over-producing designer is trimmed to the selected character (else the first).
  const chosen = talkCandidates(ctx.analysis, ctx.only)[0]?.slug;
  const list: unknown[] =
    raw.personas.length > PAGE_EXTRA_LIMITS.talkCharacters
      ? [raw.personas.find((p) => isObj(p) && p.entityRef === chosen) ?? raw.personas[0]]
      : raw.personas;
  const story = ctx.analysis.sentences.map((s) => s.text).join(' ');
  const voiceIds = new Set(ctx.voices.map((v) => v.voiceId));
  const seenEntities = new Set<string>();
  const usedVoices = new Set<string>();
  const personas: CharacterPersona[] = [];
  const count = raw.personas.length;

  raw.personas.forEach((p: unknown, i) => {
    const path = `personas[${i}]`;
    if (!isObj(p)) return add(path, 'INVALID_TYPE', 'Expected an object.');
    const before = issues.length;
    const code = (c: ConversationIssueCode): ValidationIssue['code'] => c;

    // Entity
    if (!isStr(p.entityRef)) add(`${path}.entityRef`, 'INVALID_TYPE', 'Expected a non-empty string.');
    else {
      const entity = entities.get(p.entityRef);
      if (!entity) add(`${path}.entityRef`, code('PERSONA_ENTITY_UNKNOWN'), `No entity with slug "${show(p.entityRef)}".`);
      else if (!isEligibleCandidate(entity)) {
        add(`${path}.entityRef`, code('PERSONA_NOT_ELIGIBLE'), `Entity "${entity.slug}" is not an eligible character; skipped.`);
      }
      if (seenEntities.has(p.entityRef)) add(`${path}.entityRef`, code('PERSONA_DUPLICATE'), `Second persona for "${show(p.entityRef)}".`);
      seenEntities.add(p.entityRef);
    }
    // Text fields
    const textFields: string[] = [];
    for (const k of ['storyContext', 'personality', 'style', 'greeting'] as const) {
      if (!isStr(p[k])) add(`${path}.${k}`, 'INVALID_TYPE', 'Expected a non-empty string.');
      else textFields.push(p[k]);
    }
    for (const k of ['attributes', 'knowledgeDomains', 'boundaries'] as const) {
      if (!isStrList(p[k])) add(`${path}.${k}`, 'INVALID_TYPE', 'Expected an array of strings.');
      else textFields.push(...p[k]);
    }
    if (typeof p.greeting === 'string' && wordCount(p.greeting) > C.maxGreetingWords) {
      add(`${path}.greeting`, code('PERSONA_GREETING_LENGTH'), `Greeting has ${wordCount(p.greeting)} words; the limit is ${C.maxGreetingWords}.`);
    }
    if (typeof p.greeting === 'string' && introducesAsGroup(p.greeting)) {
      add(`${path}.greeting`, code('PERSONA_GREETING_PLURAL'), 'The character must introduce itself in the singular ("I\'m a little black bat"), not "We are" or "We\'re".');
    }
    // Name
    if ('name' in p && p.name !== undefined) {
      if (!isStr(p.name)) add(`${path}.name`, 'INVALID_TYPE', 'Expected a non-empty string.');
      else {
        textFields.push(p.name);
        if (!containsWholeWord(story, p.name)) add(`${path}.name`, code('PERSONA_NAME_NOT_IN_STORY'), `The story never uses the name "${show(p.name)}".`);
      }
    }
    // Voice
    const v = p.voice;
    if (!isObj(v)) add(`${path}.voice`, 'INVALID_TYPE', 'Expected an object.');
    else {
      if (!isStr(v.voiceId)) add(`${path}.voice.voiceId`, 'INVALID_TYPE', 'Expected a non-empty string.');
      else {
        if (!voiceIds.has(v.voiceId)) add(`${path}.voice.voiceId`, code('PERSONA_VOICE_UNKNOWN'), `Voice "${show(v.voiceId)}" is not in the available list.`);
        else if (ctx.narratorVoiceId !== undefined && v.voiceId === ctx.narratorVoiceId) {
          add(`${path}.voice.voiceId`, code('PERSONA_VOICE_NARRATOR'), 'A character voice must differ from the narrator; pick another voice.');
        } else if (usedVoices.has(v.voiceId)) {
          if (count <= ctx.voices.length) {
            add(`${path}.voice.voiceId`, code('PERSONA_VOICE_DUPLICATE'), `Voice "${show(v.voiceId)}" is already used and another is available.`);
          } else {
            warnings.push(`personas[${i}] reuses voice "${show(v.voiceId)}"; there are fewer voices than characters.`);
          }
        }
        usedVoices.add(v.voiceId);
      }
      if (!isStr(v.modelId)) add(`${path}.voice.modelId`, 'INVALID_TYPE', 'Expected a non-empty string.');
      if (!isStr(v.description)) add(`${path}.voice.description`, 'INVALID_TYPE', 'Expected a non-empty string.');
      else textFields.push(v.description);
      const s = v.settings;
      if (!isObj(s)) add(`${path}.voice.settings`, 'INVALID_TYPE', 'Expected an object.');
      else {
        const { min, max } = C.voiceSpeed;
        if (typeof s.speed !== 'number' || !(s.speed >= min && s.speed <= max)) {
          add(`${path}.voice.settings.speed`, code('PERSONA_SETTINGS_RANGE'), `speed must be a number from ${min} to ${max}.`);
        }
        for (const k of ['stability', 'similarityBoost', 'style'] as const) {
          if (!inUnit(s[k])) add(`${path}.voice.settings.${k}`, code('PERSONA_SETTINGS_RANGE'), `${k} must be a number from 0 to 1.`);
        }
      }
    }
    if (textFields.some(containsBannedTerm)) add(path, code('PERSONA_BANNED_TERM'), 'Persona text contains a banned term.');
    if (issues.length === before) personas.push(p as unknown as CharacterPersona);
  });
  return issues.length > 0 ? { ok: false, issues } : { ok: true, personas, warnings };
}

/**
 * Prompt for the Persona Designer: story, candidate entities, the selected character's voice profile, the
 * shortlisted voices (best match first) and limits, all as data.
 */
export function buildPersonaPrompt(analysis: StorybookAnalysis, voices: readonly AvailableVoice[], only?: readonly string[], narratorVoiceId?: string, creativeDirection?: string): string {
  const block = (tag: string, data: unknown): string => `<${tag}>\n${escapeJson(JSON.stringify(data))}\n</${tag}>`;
  const candidates = talkCandidates(analysis, only)
    .map((e) => ({
      slug: e.slug,
      label: e.label,
      kind: e.kind,
      visualDescription: e.visualDescription,
      sentenceIds: e.sentenceIds,
      ...(e.characterEligibility ? { characterEligibility: e.characterEligibility } : {}),
      ...(e.appearance ? { appearance: e.appearance } : {}),
    }));
  const config = {
    schemaVersion: CHARACTER_PERSONAS_SCHEMA_VERSION,
    maxGreetingWords: C.maxGreetingWords,
    maxPersonas: PAGE_EXTRA_LIMITS.talkCharacters,
    speedRange: { min: C.voiceSpeed.min, max: C.voiceSpeed.max },
    defaultSpeed: C.voiceSpeed.default,
    modelId: NARRATION_DEFAULTS.modelId,
    bannedTerms: C.bannedTerms,
    ...(narratorVoiceId !== undefined ? { narratorVoiceId, rule: 'A character voiceId must differ from narratorVoiceId.' } : {}),
  };
  const profile = selectedVoiceProfile(analysis, only);
  return [
    '<mode>personas</mode>',
    block('story_text', analysis.sentences.map((s) => ({ id: s.id, index: s.index, text: s.text }))),
    block('story_analysis', { entities: candidates, vocabulary: analysis.vocabulary.map((v) => ({ word: v.word, entitySlugs: v.entitySlugs })) }),
    ...(profile ? [block('character_voice_profile', profile)] : []),
    block('available_voices', voices),
    block('persona_config', config),
    ...(creativeDirectionBlock(creativeDirection) ? [creativeDirectionBlock(creativeDirection)!] : []),
  ].join('\n');
}

export interface PlanPersonasOptions extends AgentRunOptions {
  /** Plan only these entity slugs (each must be an eligible candidate). */
  only?: readonly string[];
  /** The account's voices; the designer picks `voiceId` from this list. */
  voices: readonly AvailableVoice[];
  /** The book's narration voice; characters must not use it. */
  narratorVoiceId?: string;
  /** Sanitized creative direction (data block in the prompt). */
  creativeDirection?: string;
}
export type PlanPersonasResult =
  | { ok: true; personas: CharacterPersona[]; warnings: string[]; metrics: AnalysisMetrics }
  | { ok: false; error: AnalysisError; metrics: AnalysisMetrics };

/**
 * Asks `character-persona-designer` for personas of the eligible entities of a stored analysis,
 * then validates them deterministically. Resolves for every specified failure. No call is made
 * when no candidate exists or an `only` slug is unknown or ineligible.
 */
export async function planPersonas(analysis: StorybookAnalysis, options: PlanPersonasOptions): Promise<PlanPersonasResult> {
  const t0 = performance.now();
  const { only, voices, narratorVoiceId, creativeDirection, ...runOptions } = options;
  const prompt = buildPersonaPrompt(analysis, voices, only, narratorVoiceId, creativeDirection);
  const metrics: AnalysisMetrics = {
    durationMs: 0,
    inputChars: prompt.length,
    sentenceCount: analysis.sentences.length,
    entityCount: analysis.entities.length,
    vocabularyCount: analysis.vocabulary.length,
    attempts: 0,
  };
  const fail = (error: AnalysisError): PlanPersonasResult => ({ ok: false, error, metrics: { ...metrics, durationMs: Math.max(0, performance.now() - t0) } });
  if (voices.length === 0) return fail(makeError('SCHEMA_INVALID', 'No voices are available.', {}));
  const bySlug = new Map(analysis.entities.map((e) => [e.slug, e]));
  const refusals: ValidationIssue[] = [];
  for (const slug of only ?? []) {
    const e = bySlug.get(slug);
    if (!e) refusals.push({ path: 'only', code: 'PERSONA_ENTITY_UNKNOWN', message: `No entity with slug "${show(slug)}".` });
    else if (!isEligibleCandidate(e)) refusals.push({ path: 'only', code: 'PERSONA_NOT_ELIGIBLE', message: `Entity "${e.slug}" is not an eligible character.` });
  }
  if (refusals.length > 0) return fail(issuesToError(refusals));
  const wanted = talkCandidates(analysis, only);
  if (wanted.length === 0) return fail(makeError('SCHEMA_INVALID', 'The analysis has no eligible characters.', {}));

  const ran = await runAgentForJson(prompt, CHARACTER_PERSONA_DESIGNER_AGENT, runOptions, metrics);
  if (!ran.ok) return fail(ran.error);
  const validated = validatePersonas(ran.value, { analysis, voices, ...(only ? { only } : {}), ...(narratorVoiceId !== undefined ? { narratorVoiceId } : {}) });
  if (!validated.ok) return fail(issuesToError(validated.issues));
  const allowed = new Set(wanted.map((e) => e.slug));
  const outside = validated.personas.filter((p) => !allowed.has(p.entityRef));
  if (outside.length > 0) {
    return fail(issuesToError(outside.map((p) => ({ path: 'personas', code: 'PERSONA_ENTITY_UNKNOWN' as const, message: `Persona for "${show(p.entityRef)}" was not requested.` }))));
  }
  return { ok: true, personas: withDefaultVoiceSpeed(validated.personas), warnings: validated.warnings, metrics: { ...metrics, durationMs: Math.max(0, performance.now() - t0) } };
}
