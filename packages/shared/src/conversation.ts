// Character conversation contracts (Talk to the Story). Types and plain constants only.
import { DISCOVERY_CONFIG } from './discovery';
import type { NarrationWord } from './generation';

export const CHARACTER_PERSONAS_SCHEMA_VERSION = 'character-personas.agent.v1' as const;

/** Semantic flag set by the Storybook Analyst per entity. Absent in old analyses. */
export interface CharacterEligibility {
  eligible: boolean;
  /** At most 15 words. */
  reason: string;
}

export interface CharacterVoiceSettings {
  /** ElevenLabs range 0.7 to 1.2; new personas default to `CONVERSATION_CONFIG.voiceSpeed.default` (0.75). */
  speed: number;
  stability: number;
  similarityBoost: number;
  style: number;
}

export interface CharacterVoiceConfig {
  voiceId: string;
  modelId: string;
  settings: CharacterVoiceSettings;
  /** Short description of how the voice sounds. */
  description: string;
}

/** One voice the account can use (from the provided `<available_voices>` list). */
export interface AvailableVoice {
  voiceId: string;
  name?: string;
  description?: string;
  labels?: Record<string, string>;
}

/** What kind of speaker the selected Talk to the Story character is. */
export type VoiceKind = 'human' | 'animal' | 'creature' | 'object';
export type VoiceAgeBand = 'child' | 'young' | 'adult' | 'elder';
export type VoiceGender = 'male' | 'female';
export type VoiceTone = 'gentle' | 'grumpy' | 'brave' | 'wise' | 'sly' | 'cheerful' | 'shy' | 'mighty' | 'sleepy' | 'authoritative';
export type CharacterRole = 'protagonist' | 'helper' | 'authority' | 'antagonist' | 'side';
/**
 * Compact, deterministic profile of the selected Talk to the Story character, derived only from the
 * validated analysis. A field is omitted when the story does not establish it (never guessed).
 */
export interface CharacterVoiceProfile {
  kind: VoiceKind;
  ageBand?: VoiceAgeBand;
  gender?: VoiceGender;
  tone: VoiceTone[];
  role?: CharacterRole;
}

export interface CharacterPersona {
  /** Slug of an eligible analysis entity. */
  entityRef: string;
  /** Only when the story gives the character a name. */
  name?: string;
  storyContext: string;
  attributes: string[];
  personality: string;
  style: string;
  knowledgeDomains: string[];
  /** Educational boundaries: what the character should gently decline or redirect. */
  boundaries: string[];
  voice: CharacterVoiceConfig;
  /** At most `CONVERSATION_CONFIG.maxGreetingWords` words; ends with an invitation to ask. */
  greeting: string;
}

export interface CharacterPersonasAgentOutput {
  schemaVersion: typeof CHARACTER_PERSONAS_SCHEMA_VERSION;
  personas: CharacterPersona[];
}

/** Spoken line with word timings (greeting, fallback or answer). */
export interface CharacterAudio {
  text: string;
  /** Package-relative path of the audio file. */
  audioPath: string;
  words: NarrationWord[];
  durationSeconds: number;
}

export interface CharacterPackageEntry {
  persona: CharacterPersona;
  greeting: CharacterAudio;
  fallback: CharacterAudio;
  /** Parent switch for this page; the server re-checks run.json. */
  enabled: boolean;
}

/** The `conversation` section of run.json. Off by default and separately approved. */
export interface ConversationRunConfig {
  enabled: boolean;
  enabledPages: string[];
  approved: boolean;
  maxConversationTurnsPerSession: number;
  maxConversationTurnsPerCharacter: number;
  maxConversationTtsCharacters: number;
}

/** Runtime event. Never carries question or answer text. */
export interface ConversationEvent {
  type: 'turn-started' | 'turn-completed' | 'turn-fallback' | 'turn-error' | 'turn-cancelled';
  characterId: string;
  /** ISO 8601. */
  at: string;
  latencyMs?: number;
  cached?: boolean;
}

/** Issue codes raised by the persona and answer validators (members of `ValidationIssueCode`). */
export type ConversationIssueCode =
  | 'PERSONA_ENTITY_UNKNOWN'
  | 'PERSONA_NOT_ELIGIBLE'
  | 'PERSONA_DUPLICATE'
  | 'PERSONA_GREETING_LENGTH'
  | 'PERSONA_GREETING_PLURAL'
  | 'PERSONA_NAME_NOT_IN_STORY'
  | 'PERSONA_BANNED_TERM'
  | 'PERSONA_VOICE_UNKNOWN'
  | 'PERSONA_VOICE_DUPLICATE'
  | 'PERSONA_VOICE_NARRATOR'
  | 'PERSONA_SETTINGS_RANGE';

export const CONVERSATION_CONFIG = {
  maxGreetingWords: 25,
  maxAnswerWords: 25,
  /** Prompted length of an answer; the hard limit is `maxAnswerWords`. */
  targetAnswerWords: [10, 20] as readonly [number, number],
  maxQuestionChars: 300,
  historyTurns: 4,
  maxBodyBytes: 8 * 1024,
  timeouts: { agentMs: 20_000, geminiMs: 8_000, listenMs: 15_000, commitWaitMs: 1_500, minTurnSpacingMs: 2_000 },
  /** ElevenLabs range; `default` is the pace of newly designed character voices (greetings, fallbacks, answers). */
  voiceSpeed: { min: 0.7, max: 1.2, default: 0.75 },
  /** Words that must not appear in persona text or answers. */
  bannedTerms: [
    ...DISCOVERY_CONFIG.bannedTerms,
    'damn', 'hell', 'crap', 'shut up', 'idiot', 'fuck', 'shit', 'bitch', 'password',
  ] as readonly string[],
  /** Heuristic patterns for an answer that asks the child for personal information. */
  personalInfoPatterns: [
    /\bwhat(?:'s|\u2019s| is| are)\s+your\s+(?:(?:full|last|first|real)\s+)?(?:name|address|phone|number|school|email|age)\b/i,
    /\bwhere\s+do\s+you\s+(?:live|go\s+to\s+school|stay)\b/i,
    /\bhow\s+old\s+are\s+you\b/i,
    /\btell\s+me\s+(?:about\s+)?your\b/i,
    /\b(?:your|ur)\s+(?:home\s+|street\s+|email\s+)?address\b/i,
    /\byour\s+(?:phone|telephone|mobile)\b/i,
    /\bwhat\s+school\b/i,
    /\bwhich\s+school\b/i,
    /\bwhere\s+is\s+your\s+(?:home|house|school)\b/i,
  ] as readonly RegExp[],
  fallbackAnswer: "That's a great question! Let's ask a grown-up together.",
  limitMessage: "That's all the chatting for now. Let's keep reading together!",
  defaultBudgets: {
    maxConversationTurnsPerSession: 10,
    maxConversationTurnsPerCharacter: 5,
    maxConversationTtsCharacters: 2000,
  },
} as const;

export const DEFAULT_CONVERSATION_RUN_CONFIG: ConversationRunConfig = {
  enabled: false,
  enabledPages: [],
  approved: false,
  ...CONVERSATION_CONFIG.defaultBudgets,
};
