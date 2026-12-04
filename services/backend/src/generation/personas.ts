// `plan-personas`: character personas, greeting and fallback requirements and the cost report.
// Uses Kiro inference (character-persona-designer) and one free GET /v1/voices; no paid TTS call.
// Greetings and fallbacks run later under the separate `conversation` approval and budget (see
// runNarrationStep): the conversation approval, not the narration one, gates them.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import {
  buildPersonaPrompt,
  talkCandidates,
  issuesToError,
  parseFinalText,
  planPersonas,
  selectedVoiceProfile,
  validatePersonas,
  withDefaultVoiceSpeed,
  type AgentRunOptions,
} from '@wonderpages/generation-engine';
import { CONVERSATION_CONFIG, PAGE_EXTRA_LIMITS, creditsPerCharacter, type AvailableVoice, type CharacterPersona, type StorybookAnalysis } from '@wonderpages/shared';
import { PERSONAS_SCHEMA_VERSION, characterRequirements, conversationPlanned, personasFile, readPersonas, type PersonasFile } from './conversationRequirements';
import { assertExactSeed, readWorkerReply, WORKER_BUDGET_LINE } from './crewSessions';
import { listVoices } from './elevenLabs';
import { readCreativeDirection } from './features';
import { type Ledger, registerRequirement, totals } from './ledger';
import { pageFiles, readAnalysis, readPlan, readStory } from './page';
import { GenerationError, type Paths } from './paths';
import { pageRequirements, resolveNarrationConfig } from './narration';
import { readConversationConfig, readRunConfig } from './runConfig';
import { cachedFileOk } from './steps';
import { shortlistCharacterVoices } from './voiceRanking';

export const personaReportFile = (paths: Paths, pageId: string): string => join(paths.book, `persona-report-${pageId}.json`);
const personasDryRunFile = (paths: Paths, pageId: string): string => join(paths.page(pageId), 'personas.dry-run.json');
/** The voice list and `--only` a Crew persona seed was built from, so the submit step can rebuild the same seed. */
const personaInputFile = (paths: Paths, pageId: string): string => join(paths.page(pageId), 'persona-input.json');

const write = (file: string, data: unknown): void => {
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, JSON.stringify(data, null, 2) + '\n');
};
const sha = (s: string): string => createHash('sha256').update(s).digest('hex');
const words = (s: string): number => s.trim().split(/\s+/).filter(Boolean).length;
/**
 * The account's usable voices (free GET /v1/voices), premade voices first, in the account's order otherwise.
 * This is the full list: parent overrides validate against it. The Persona Designer gets only the
 * character-specific shortlist (`shortlistCharacterVoices`).
 */
export async function loadAvailableVoices(root: string, fetchImpl: typeof fetch = fetch): Promise<AvailableVoice[]> {
  const all = await listVoices(root, fetchImpl);
  const rank = (c?: string) => (c === 'premade' ? 0 : 1);
  return all
    .map((v, i) => ({ v, i }))
    .sort((a, b) => rank(a.v.category) - rank(b.v.category) || a.i - b.i)
    .map(({ v }) => ({
      voiceId: v.voiceId,
      ...(v.name ? { name: v.name } : {}),
      ...(v.description ? { description: v.description.slice(0, 200) } : {}),
      ...(Object.keys(v.labels).length > 0 ? { labels: v.labels } : {}),
    }));
}
export const voiceListHash = (voices: readonly AvailableVoice[]): string => sha(JSON.stringify(voices)).slice(0, 16);

// -------------------------------------------------------------------------------------- report

export interface PersonaReportCharacter {
  entityRef: string;
  /** The story name when it has one, else the entity label. */
  name: string;
  eligibilityReason: string;
  voice: { voiceId: string; name?: string; description: string };
  modelId: string;
  settings: CharacterPersona['voice']['settings'];
  greeting: string;
  greetingWords: number;
  greetingCharacters: number;
  fallbackCharacters: number;
  greetingKey: string;
  fallbackKey: string;
  greetingCached: boolean;
  fallbackCached: boolean;
}

export interface PersonaReport {
  bookId: string;
  pageId: string;
  dryRun: boolean;
  voiceListHash: string;
  characters: PersonaReportCharacter[];
  greetingCharacters: number;
  fallbackCharacters: number;
  /** Distinct characters that still need a provider call (shared keys counted once, cached ones not at all). */
  charactersToGenerate: number;
  estimatedCredits: number;
  proposedBudget: {
    maxConversationTtsCharacters: number;
    maxConversationTurnsPerSession: number;
    maxConversationTurnsPerCharacter: number;
    /** Greeting and fallback characters still to generate. */
    pregenerationCharacters: number;
    /** Default allowance left for runtime answers. */
    runtimeAllowanceCharacters: number;
  };
  approved: boolean;
  nextCommands: string[];
}

function buildReport(paths: Paths, ledger: Ledger, pageId: string, analysis: StorybookAnalysis, personas: readonly CharacterPersona[], voices: readonly AvailableVoice[], dryRun: boolean): PersonaReport {
  const bookId = ledger.bookId;
  const l = ledger.read();
  const done = (key: string) => {
    const e = l.entries[key];
    return !!e && e.status === 'succeeded' && cachedFileOk(e);
  };
  const entities = new Map(analysis.entities.map((e) => [e.slug, e]));
  const reqs = characterRequirements(bookId, personas);
  const characters = personas.map((p, i): PersonaReportCharacter => {
    const e = entities.get(p.entityRef);
    const r = reqs[i]!;
    const voice = voices.find((v) => v.voiceId === p.voice.voiceId);
    return {
      entityRef: p.entityRef,
      name: p.name ?? e?.label ?? p.entityRef,
      eligibilityReason: e?.characterEligibility?.reason ?? 'not flagged by the analyst; a character-kind entity',
      voice: { voiceId: p.voice.voiceId, ...(voice?.name ? { name: voice.name } : {}), description: p.voice.description },
      modelId: p.voice.modelId,
      settings: p.voice.settings,
      greeting: p.greeting,
      greetingWords: words(p.greeting),
      greetingCharacters: p.greeting.length,
      fallbackCharacters: CONVERSATION_CONFIG.fallbackAnswer.length,
      greetingKey: r.greeting.key,
      fallbackKey: r.fallback.key,
      greetingCached: done(r.greeting.key),
      fallbackCached: done(r.fallback.key),
    };
  });
  const pending = conversationPlanned(bookId, personas).filter((r) => !done(r.key));
  const charactersToGenerate = pending.reduce((n, r) => n + (r.inputs as { text: string }).text.length, 0);
  const estimatedCredits = pending.reduce((n, r) => n + (r.inputs as { text: string; modelId: string }).text.length * creditsPerCharacter((r.inputs as { modelId: string }).modelId), 0);
  const t = totals(l);
  const cv = readConversationConfig(paths, bookId);
  const proposedBudget = {
    maxConversationTtsCharacters: t.conversationSpent + t.conversationReserved + charactersToGenerate + CONVERSATION_CONFIG.defaultBudgets.maxConversationTtsCharacters,
    maxConversationTurnsPerSession: CONVERSATION_CONFIG.defaultBudgets.maxConversationTurnsPerSession,
    maxConversationTurnsPerCharacter: CONVERSATION_CONFIG.defaultBudgets.maxConversationTurnsPerCharacter,
    pregenerationCharacters: charactersToGenerate,
    runtimeAllowanceCharacters: CONVERSATION_CONFIG.defaultBudgets.maxConversationTtsCharacters,
  };
  return {
    bookId,
    pageId,
    dryRun,
    voiceListHash: voiceListHash(voices),
    characters,
    greetingCharacters: characters.reduce((n, c) => n + c.greetingCharacters, 0),
    fallbackCharacters: characters.reduce((n, c) => n + c.fallbackCharacters, 0),
    charactersToGenerate,
    estimatedCredits,
    proposedBudget,
    approved: cv.approved,
    nextCommands: [
      `npm run generation -- budget --book ${bookId} --conversation-characters ${proposedBudget.maxConversationTtsCharacters} --conversation-turns-session ${proposedBudget.maxConversationTurnsPerSession} --conversation-turns-character ${proposedBudget.maxConversationTurnsPerCharacter}`,
      `npm run generation -- approve --book ${bookId} --conversation`,
      `npm run generation -- direct --book ${bookId} --page ${pageId}`,
      `npm run generation -- conversation --book ${bookId} --page ${pageId} --enable`,
    ],
  };
}

export function formatPersonaReport(r: PersonaReport): string {
  const lines = [`Character personas for ${r.bookId}/${r.pageId}${r.dryRun ? ' (dry run, nothing recorded)' : ''}`, ''];
  for (const c of r.characters) {
    lines.push(
      `* ${c.name} (${c.entityRef}): ${c.eligibilityReason}`,
      `    voice: ${c.voice.name ?? c.voice.voiceId} (${c.voice.voiceId}), ${c.voice.description}`,
      `    model ${c.modelId}, speed ${c.settings.speed}, stability ${c.settings.stability}, similarity ${c.settings.similarityBoost}, style ${c.settings.style}`,
      `    greeting (${c.greetingWords} words, ${c.greetingCharacters} chars${c.greetingCached ? ', cached' : ''}): "${c.greeting}"`,
      `    fallback (${c.fallbackCharacters} chars${c.fallbackCached ? ', cached' : ''})`,
    );
  }
  lines.push(
    '',
    `Greeting characters: ${r.greetingCharacters}; fallback characters: ${r.fallbackCharacters}`,
    `To generate: ${r.charactersToGenerate} characters = ~${r.estimatedCredits} ElevenLabs credits (1 per character on eleven_multilingual_v2).`,
    `Proposed conversation budget: ${r.proposedBudget.maxConversationTtsCharacters} TTS characters (${r.proposedBudget.pregenerationCharacters} greetings and fallbacks + ${r.proposedBudget.runtimeAllowanceCharacters} for answers), ${r.proposedBudget.maxConversationTurnsPerSession} turns per session, ${r.proposedBudget.maxConversationTurnsPerCharacter} per character.`,
    `Conversation approval: ${r.approved ? 'granted' : 'not granted'}. Nothing paid has run. To generate after review:`,
    ...r.nextCommands.map((c) => `  ${c}`),
  );
  return lines.join('\n');
}

// ------------------------------------------------------------------------------------ recording

/** Every non-conversation requirement key of the page, in order (empty before the page has a plan). */
function baseKeys(paths: Paths, ledger: Ledger, pageId: string): string[] {
  if (!existsSync(pageFiles(paths, pageId).plan)) return [];
  return pageRequirements(paths, ledger.bookId, pageId, readPlan(paths, pageId))
    .filter((r) => r.role !== 'greeting' && r.role !== 'fallback')
    .map((r) => r.key);
}
const fileSha = (f: string): string => (existsSync(f) ? sha(readFileSync(f, 'utf8')) : '');

export interface RecordPersonasOptions {
  voices: readonly AvailableVoice[];
  only?: readonly string[];
  dryRun?: boolean;
  /** Most personas kept on the page (newly planned ones win over stored ones). Voice overrides pass none. */
  limit?: number;
}

/**
 * Stores validated personas (merging with the stored ones for `--only`), registers the greeting and
 * fallback requirements as pending, writes the cost report, and asserts that story, discovery, sound
 * and Read Aloud requirement keys and the story, analysis and plan files are unchanged.
 */
export function recordPersonas(paths: Paths, pageId: string, ledger: Ledger, planned: readonly CharacterPersona[], o: RecordPersonasOptions): PersonaReport {
  const analysis = readAnalysis(paths, pageId);
  const dry = o.dryRun === true;
  const f = pageFiles(paths, pageId);
  const before = { story: fileSha(f.story), analysis: fileSha(f.analysis), plan: fileSha(f.plan), keys: baseKeys(paths, ledger, pageId) };
  const previous = readPersonas(paths, pageId);
  const keep = o.only && previous ? previous.personas.filter((p) => !planned.some((n) => n.entityRef === p.entityRef)) : [];
  const kept = o.limit === undefined ? planned : planned.slice(0, o.limit);
  const merged = o.limit === undefined ? [...keep, ...kept] : [...keep.slice(0, Math.max(0, o.limit - kept.length)), ...kept];
  const file: PersonasFile = { schemaVersion: PERSONAS_SCHEMA_VERSION, bookId: ledger.bookId, pageId, voiceListHash: voiceListHash(o.voices), personas: merged };
  const target = dry ? personasDryRunFile(paths, pageId) : personasFile(paths, pageId);
  const old = !dry && existsSync(target) ? readFileSync(target, 'utf8') : undefined;
  write(target, file);
  try {
    if (!dry) {
      ledger.update((l) => {
        for (const r of conversationPlanned(ledger.bookId, merged)) registerRequirement(l, r.key, r.inputs, pageId);
      });
    }
    const after = { story: fileSha(f.story), analysis: fileSha(f.analysis), plan: fileSha(f.plan), keys: baseKeys(paths, ledger, pageId) };
    if (JSON.stringify(before) !== JSON.stringify(after)) throw new GenerationError('STORY_CHANGED', 'Recording personas changed the story, discovery, sound or narration requirements; the personas were not kept.');
  } catch (e) {
    if (old !== undefined) writeFileSync(target, old);
    else rmSync(target, { force: true });
    throw e;
  }
  const report = buildReport(paths, ledger, pageId, analysis, merged, o.voices, dry);
  write(personaReportFile(paths, pageId), report);
  return report;
}

// ---------------------------------------------------------------------------------- plan-personas

export interface PlanPersonasPageOptions {
  only?: readonly string[];
  dryRun?: boolean;
  /** The account's voices; default is the free GET /v1/voices (tests inject a list). */
  voices?: readonly AvailableVoice[];
  /** Replaces the agent call (tests); the default runs `character-persona-designer`. */
  plan?: typeof planPersonas;
  /** The book's narration voice; characters must not use it (default: the book's narrator from run.json). */
  narratorVoiceId?: string;
  /**
   * Generic voice override `slug -> voiceId` applied to the STORED persona of that slug (no inference).
   * The voice must be in the account list and differ from the narrator; the greeting text is unchanged.
   */
  voiceFor?: Readonly<Record<string, string>>;
  /** Options for the real agent (cwd, process runner, timeouts). */
  agentOptions?: AgentRunOptions;
}

/** The book's narration voice id (run.json narrator over the defaults). */
export function narratorVoiceIdOf(paths: Paths, bookId: string): string {
  return resolveNarrationConfig(readRunConfig(paths, bookId).narration).voiceId;
}

/** Replaces the voice of stored personas without any inference; keeps greeting text and voice settings. */
export function applyVoiceOverrides(stored: readonly CharacterPersona[], overrides: Readonly<Record<string, string>>, voices: readonly AvailableVoice[], narratorVoiceId: string): CharacterPersona[] {
  const out: CharacterPersona[] = [];
  for (const [slug, voiceId] of Object.entries(overrides)) {
    const p = stored.find((x) => x.entityRef === slug);
    if (!p) throw new GenerationError('PERSONA_ENTITY_UNKNOWN', `No stored persona for "${slug.slice(0, 40)}"; run plan-personas first.`);
    const v = voices.find((x) => x.voiceId === voiceId);
    if (!v) throw new GenerationError('PERSONA_VOICE_UNKNOWN', `Voice "${voiceId.slice(0, 40)}" is not in the account's voice list.`);
    if (voiceId === narratorVoiceId) throw new GenerationError('PERSONA_VOICE_NARRATOR', 'A character voice must differ from the narrator.');
    const description = [v.name, v.description].filter(Boolean).join(': ').slice(0, 200) || p.voice.description;
    out.push({ ...p, voice: { ...p.voice, voiceId, description } });
  }
  return out;
}

/** The voices the Persona Designer chooses from: the full list ranked against the selected character, narrator excluded. */
export function personaVoiceShortlist(analysis: StorybookAnalysis, voices: readonly AvailableVoice[], narratorVoiceId: string | undefined, only?: readonly string[]): AvailableVoice[] {
  return shortlistCharacterVoices(voices, selectedVoiceProfile(analysis, only), narratorVoiceId);
}
/** The architect's validated Talk hint as an `only` list (when the page has one and the caller gave none). */
export function talkHint(paths: Paths, pageId: string): string[] | undefined {
  try {
    const t = readPlan(paths, pageId).featureAssignments?.talk;
    return t ? [t] : undefined;
  } catch {
    return undefined;
  }
}
export async function planPersonasForPage(paths: Paths, pageId: string, ledger: Ledger, opts: PlanPersonasPageOptions = {}): Promise<PersonaReport> {
  const hint = opts.only ?? talkHint(paths, pageId);
  const o: PlanPersonasPageOptions = hint ? { ...opts, only: hint } : opts;
  readStory(paths, pageId);
  const analysis = readAnalysis(paths, pageId);
  const voices = o.voices ?? (await loadAvailableVoices(paths.root));
  const narratorVoiceId = o.narratorVoiceId ?? narratorVoiceIdOf(paths, ledger.bookId);
  if (o.voiceFor && Object.keys(o.voiceFor).length > 0) {
    const stored = readPersonas(paths, pageId);
    const planned = applyVoiceOverrides(stored?.personas ?? [], o.voiceFor, voices, narratorVoiceId);
    return recordPersonas(paths, pageId, ledger, planned, { voices, only: planned.map((p) => p.entityRef), ...(o.dryRun ? { dryRun: true } : {}) });
  }
  const shortlist = personaVoiceShortlist(analysis, voices, narratorVoiceId, o.only);
  const r = await (o.plan ?? planPersonas)(analysis, { cwd: paths.root, ...(o.agentOptions ?? {}), voices: shortlist, narratorVoiceId, ...(o.only ? { only: o.only } : {}), ...(readCreativeDirection(paths, pageId) ? { creativeDirection: readCreativeDirection(paths, pageId)! } : {}) });
  if (!r.ok) throw new GenerationError(r.error.code, r.error.message, { ...r.error.details, step: 'plan-personas' });
  return recordPersonas(paths, pageId, ledger, r.personas, { voices: shortlist, limit: PAGE_EXTRA_LIMITS.talkCharacters, ...(o.only ? { only: o.only } : {}), ...(o.dryRun ? { dryRun: true } : {}) });
}

// ------------------------------------------------------------------------------------------ Crew

/** Entity slugs the persona designer may plan for. */
export const eligibleSlugs = (analysis: StorybookAnalysis, only?: readonly string[]): string[] =>
  talkCandidates(analysis, only).map((e) => e.slug);

interface PersonaInput {
  voices: AvailableVoice[];
  narratorVoiceId?: string;
  only?: string[];
  creativeDirection?: string;
}

/**
 * The exact seed to dispatch to character-persona-designer (budget line included). The voice list
 * and `only` it was built from are stored beside the page so `submitPersonas` can rebuild it.
 */
export async function personaDispatchSeed(paths: Paths, pageId: string, opts: { only?: string[]; voices?: readonly AvailableVoice[] } = {}): Promise<string> {
  const o = { ...opts, ...((opts.only ?? talkHint(paths, pageId)) ? { only: opts.only ?? talkHint(paths, pageId)! } : {}) };
  const creativeDirection = readCreativeDirection(paths, pageId);
  const analysis = readAnalysis(paths, pageId);
  if (eligibleSlugs(analysis, o.only).length === 0) throw new GenerationError('NO_ELIGIBLE_CHARACTERS', 'The analysis has no eligible characters; skip the personas round.');
  const all = o.voices ?? (await loadAvailableVoices(paths.root));
  const narratorVoiceId = narratorVoiceIdOf(paths, basename(paths.book));
  const voices = personaVoiceShortlist(analysis, all, narratorVoiceId, o.only);
  if (voices.length === 0) throw new GenerationError('NO_VOICES', 'No voices are available.');
  const input: PersonaInput = { voices, narratorVoiceId, ...(o.only ? { only: o.only } : {}), ...(creativeDirection ? { creativeDirection } : {}) };
  write(personaInputFile(paths, pageId), input);
  return WORKER_BUDGET_LINE + buildPersonaPrompt(analysis, voices, o.only, narratorVoiceId, creativeDirection);
}

function readPersonaInput(paths: Paths, pageId: string): PersonaInput {
  const f = personaInputFile(paths, pageId);
  if (!existsSync(f)) throw new GenerationError('NO_PERSONA_SEED', 'No persona seed was issued for this page; call persona_seed first.');
  return JSON.parse(readFileSync(f, 'utf8')) as PersonaInput;
}

/**
 * Validates the persona designer's reply (read from its Crew session; the seed it received must be
 * the exact deterministic seed) and records the personas like `plan-personas`.
 */
export function submitPersonas(paths: Paths, pageId: string, ledger: Ledger, workerSession: string, home?: string): { report: PersonaReport; seedSha256: string } {
  const analysis = readAnalysis(paths, pageId);
  const input = readPersonaInput(paths, pageId);
  const expected = buildPersonaPrompt(analysis, input.voices, input.only, input.narratorVoiceId, input.creativeDirection);
  const w = readWorkerReply(workerSession, 'character-persona-designer', paths.root, home);
  const seedSha256 = assertExactSeed(w.prompt, [expected]);
  const text = parseFinalText(w.reply);
  if (!text.ok) throw new GenerationError(text.error.code, text.error.message, { ...text.error.details });
  const v = validatePersonas(text.value, { analysis, voices: input.voices, ...(input.only ? { only: input.only } : {}), ...(input.narratorVoiceId !== undefined ? { narratorVoiceId: input.narratorVoiceId } : {}) });
  if (!v.ok) {
    const err = issuesToError(v.issues);
    throw new GenerationError(err.code, err.message, { ...err.details });
  }
  const allowed = new Set(eligibleSlugs(analysis, input.only));
  const outside = v.personas.filter((p) => !allowed.has(p.entityRef));
  if (outside.length > 0) throw new GenerationError('PERSONA_ENTITY_UNKNOWN', `Persona for an entity that was not requested: ${outside.map((p) => p.entityRef).join(', ').slice(0, 100)}.`);
  const report = recordPersonas(paths, pageId, ledger, withDefaultVoiceSpeed(v.personas), { voices: input.voices, limit: PAGE_EXTRA_LIMITS.talkCharacters, ...(input.only ? { only: input.only } : {}) });
  return { report, seedSha256 };
}
