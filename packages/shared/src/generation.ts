// Multimodal generation contracts (Spec 4). Types and plain constants only.
import type { CharacterPackageEntry, ConversationRunConfig } from './conversation';
import type { AssetManifest, ScenePlan } from './scene-plan';

export const EXPERIENCE_PACKAGE_SCHEMA_VERSION = 'experience-package.v1' as const;
export const GENERATION_LEDGER_SCHEMA_VERSION = 'generation-ledger.v1' as const;

export type RequirementKind = 'asset' | 'sound' | 'narration';

/**
 * pending -> reserved -> submitting -> submitted -> succeeded | failed.
 * `ambiguous`: a request may have reached the provider but no task id was recorded;
 * never retried automatically. `skipped`: not attempted (budget, approval or attempt limit).
 */
export type GenerationStatus =
  | 'pending'
  | 'reserved'
  | 'submitting'
  | 'submitted'
  | 'succeeded'
  | 'failed'
  | 'ambiguous'
  | 'skipped';

/** Generation inputs copied unchanged from the compiled ScenePlan. */
export type RequirementInputs =
  | { kind: 'asset'; assetId: string; prompt: string; heightMeters: number }
  | { kind: 'sound'; soundId: string; prompt: string; durationSeconds: number }
  /** Read Aloud narration of one sentence; `text` is exactly the plan sentence text. */
  | ({ kind: 'narration'; sentenceId: string; text: string; /** Talk to the Story: a character's greeting or fallback line (absent for Read Aloud). */ role?: 'greeting' | 'fallback'; characterId?: string; /** Touch-to-hear: the spoken name of one entity (narrator voice). Counts as narration spend. */ pronunciation?: true } & NarrationConfig);

/** A downloaded GLB that was too large and was reduced locally (textures resized, geometry simplified). */
export interface GlbOptimization {
  originalBytes: number;
  optimizedBytes: number;
  /** Human-readable stages that ran, e.g. "textures to 2048 px: 62.0 MB to 31.0 MB". */
  steps: string[];
}

export interface LedgerEntry {
  /** `<bookId>:<kind>:<hash of inputs>`; identical inputs share one entry across pages. */
  key: string;
  kind: RequirementKind;
  inputs: RequirementInputs;
  status: GenerationStatus;
  /** Number of provider submissions started (preview submissions for assets). */
  attempts: number;
  /** Asset phases: preview then refine. Sounds use only `generate`. */
  phase?: 'preview' | 'refine' | 'download' | 'generate';
  providerTaskIds: { preview?: string; refine?: string; request?: string };
  reservation?: { meshyCredits?: number; sounds?: number; narrationCharacters?: number };
  cost: { meshyCredits?: number; sounds?: number; narrationCharacters?: number; providerReported?: Record<string, number> };
  file?: { path: string; sha256: string; bytes: number };
  /** Assets only: set when the cached file is a locally optimized version of an oversize download. */
  optimization?: GlbOptimization;
  /** Narration only: audio length and word timings, stored with the cached file. */
  narration?: { durationSeconds: number; words: NarrationWord[] };
  lastError?: { code: string; message: string };
  pageIds: string[];
  updatedAt: string; // ISO 8601
}

export interface GenerationLedger {
  schemaVersion: typeof GENERATION_LEDGER_SCHEMA_VERSION;
  bookId: string;
  entries: Record<string, LedgerEntry>;
}

/** Written only by a person (CLI); agents cannot change it. */
export interface GenerationBudget {
  maxMeshyCredits: number;
  /** ElevenLabs is budgeted by number of sound generations. */
  maxSounds: number;
  maxAttemptsPerRequirement: number; // default 2
  maxConcurrency: 1 | 2;
  /** Kiro credit limit for one Crew conductor run (passed as `--budget`); unset means the CLI default. */
  maxKiroCredits?: number;
  /** Read Aloud narration is budgeted by characters sent to text-to-speech. Absent means 0. */
  maxNarrationCharacters?: number;
  /** Gemini cover image budget in USD (estimate), cumulative-free: one cover per book is cached. Absent means 0. */
  maxCoverUsd?: number;
}

export interface GenerationRunConfig {
  bookId: string;
  budget: GenerationBudget;
  /** Explicit approval to submit paid requests to each provider. */
  approvals: {
    meshy: boolean;
    elevenlabs: boolean;
    /** Paid text-to-speech narration. Absent means false. */
    narration?: boolean;
    /** Paid text-to-speech for character greetings, fallbacks and answers. Separate from narration. Absent means false. */
    conversation?: boolean;
    /** Paid Gemini cover image. Absent means false. */
    cover?: boolean;
  };
  /** Narrator override for this book (defaults to NARRATION_DEFAULTS). */
  narration?: Partial<NarrationConfig>;
  meshy: { aiModel: string; estimatedPreviewCredits: number; estimatedRefineCredits: number };
  /** Talk to the Story: off unless a parent enables and approves it. */
  conversation?: ConversationRunConfig;
}

export interface NarrationVoiceSettings {
  stability?: number;
  similarity_boost?: number;
  style?: number;
  use_speaker_boost?: boolean;
  speed?: number;
}
/** The narrator of a book: one voice and model for every sentence. */
export interface NarrationConfig {
  voiceId: string;
  modelId: string;
  /** ElevenLabs output format; MP3 only (the runtime decodes it with Web Audio). */
  outputFormat: string;
  settings?: NarrationVoiceSettings;
}
/** ElevenLabs accepts `voice_settings.speed` from 0.7 to 1.2 (1 is normal). */
export const NARRATION_SPEED_MIN = 0.7;
export const NARRATION_SPEED_MAX = 1.2;
/**
 * The one place to change the default narrator. Voice: Jessica, a playful, bright, warm premade
 * female voice (premade voices are available to every account). Override per book in run.json
 * (`narration`) or with `plan-narration --voice <id> --model <id>`. Changing these defaults affects
 * only pages that have no recorded `pages/<page>/narration.json`; planned pages keep their record.
 * Narrator guidance for new books: a warm, expressive, animated female children's storybook voice
 * with clear pronunciation and gentle pacing, distinct from every character voice.
 */
export const NARRATION_DEFAULTS: NarrationConfig = {
  voiceId: 'cgSgspJ2msm6clMCkdW9',
  modelId: 'eleven_multilingual_v2',
  outputFormat: 'mp3_44100_128',
  settings: { stability: 0.4, similarity_boost: 0.75, style: 0.3, use_speaker_boost: true, speed: 0.7 },
};
/** ElevenLabs credits per character for the models used for narration (1 unless listed). */
export const NARRATION_CREDITS_PER_CHARACTER: Record<string, number> = {
  eleven_multilingual_v2: 1,
  eleven_v3: 1,
  eleven_v4: 1,
  eleven_flash_v2_5: 0.5,
  eleven_flash_v2: 0.5,
  eleven_turbo_v2_5: 0.5,
  eleven_turbo_v2: 0.5,
  eleven_v4_turbo: 0.5,
};
export const creditsPerCharacter = (modelId: string): number => NARRATION_CREDITS_PER_CHARACTER[modelId] ?? 1;
/**
 * Touch-to-hear vocabulary: one short clip per unique entity (by slug), spoken by the book's narrator at a gentle
 * speed (`voice_settings.speed`, documented range 0.7 to 1.2; 1 is normal).
 */
export const PRONUNCIATION_CONFIG = {
  speed: 0.8,
  /** Longest name sent to text to speech. */
  maxCharacters: 40,
  /** Hard cap of one backfill run (characters); a page has a handful of short names. */
  maxBackfillCharacters: 600,
} as const;
/** One pronunciation clip. */
export interface PronunciationEntry {
  /** The spoken text: the name the panel shows. */
  word: string;
  url: string; // `pronunciations/<slug>.mp3`
  durationSeconds: number;
  sha256: string;
  bytes: number;
}
/** Per entity slug. */
export type PronunciationManifest = Record<string, PronunciationEntry>;
/** One spoken word: seconds from the start of the audio and the character span in the sentence text. */
export interface NarrationWord {
  text: string;
  start: number;
  end: number;
  charStart: number;
  charEnd: number; // exclusive
}
export interface NarrationEntry {
  url: string; // `narration/<name>.mp3`
  durationSeconds: number;
  words: NarrationWord[];
}
/** Per sentenceId. */
export type NarrationManifest = Record<string, NarrationEntry>;
export type GeneratedAssetManifest = Record<
  string,
  { url: string; forwardYawOffsetDegrees?: number; sha256: string; bytes: number; providerTaskIds: string[] }
>;
export type SoundManifest = Record<string, { url: string; durationSeconds: number; sha256: string; bytes: number }>;

/** Compile-time check: the generated manifest can be passed to `toSceneGraph`. */
// Fails to compile (constraint `true`) if GeneratedAssetManifest stops being assignable to AssetManifest.
type AssertTrue<T extends true> = T;
export type GeneratedManifestIsAssetManifest = AssertTrue<GeneratedAssetManifest extends AssetManifest ? true : false>;

export interface RequirementReport {
  key: string;
  kind: RequirementKind;
  id: string; // assetId or soundId
  status: GenerationStatus | 'procedural';
  reused: boolean;
  /** `discovery` for Word Discovery requirements; absent for story requirements. */
  role?: 'discovery' | 'greeting' | 'fallback';
  error?: { code: string; message: string };
}

export interface RunReport {
  mode: 'direct' | 'crew';
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  kiroCredits?: number;
  meshyCredits: number;
  sounds: number;
  /** Characters narrated by this page's narration entries (cost accounting). */
  narrationCharacters?: number;
  /** Characters spent on greeting and fallback lines of this page. */
  conversationCharacters?: number;
  requirements: RequirementReport[];
  warnings: string[];
  crew?: { runId?: string; status?: string; exitCode?: number; items?: unknown };
}

export interface ExperiencePackage {
  schemaVersion: typeof EXPERIENCE_PACKAGE_SCHEMA_VERSION;
  bookId: string;
  pageId: string;
  /** Parent-given book title (at most 80 characters). Optional: older packages have none. */
  title?: string;
  plan: ScenePlan;
  assets: GeneratedAssetManifest;
  sounds: SoundManifest;
  report: RunReport;
  /**
   * Word Discovery manifest entries, kept apart from the story manifests so `toSceneGraph` never
   * sees them. Absent in packages without discoveries.
   */
  discoveries?: { assets: GeneratedAssetManifest; sounds: SoundManifest };
  /** Read Aloud narration per sentence. Absent in packages without narration. */
  narration?: NarrationManifest;
  /** Talk to the Story: personas with greeting and fallback audio. Absent without conversations. */
  characters?: CharacterPackageEntry[];
  /** Touch-to-hear name clips per entity slug. Optional: older packages have none and behave unchanged. */
  pronunciations?: PronunciationManifest;
  /** Optional decorative environment. Absent means defaults (a grass terrain under the stage). */
  environment?: { terrain?: boolean | { color?: string; seed?: number } };
}
