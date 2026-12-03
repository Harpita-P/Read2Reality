// Storybook analysis contracts. Types and plain constants only; no runtime dependencies.
import type { CharacterEligibility, ConversationIssueCode } from './conversation';
import type { AnalysisDiscovery, DiscoveryIssueCode } from './discovery';
import type { Appearance } from './page-reader';

export const STORYBOOK_ANALYSIS_SCHEMA_VERSION = 'storybook-analysis.v1' as const;
export const AGENT_OUTPUT_SCHEMA_VERSION = 'storybook-analysis.agent.v1' as const;

export const ANALYSIS_LIMITS = {
  maxSourceChars: 20_000,
  maxSentences: 200,
  maxEntities: 100,
  maxVocabulary: 300,
  maxActionsPerSentence: 20,
  maxWarnings: 20,
  maxSlugChars: 64,
  maxLabelChars: 100,
  maxDescriptionChars: 300,
  maxWordChars: 64,
  maxWarningChars: 300,
} as const;

/** Half-open range in UTF-16 code units of the original source. */
export interface SourceRange {
  readonly start: number;
  readonly end: number;
}

export interface SegmentedSentence {
  readonly id: string; // 's1', 's2', ...
  readonly index: number; // zero-based
  readonly text: string; // whitespace-normalized slice of the source
  readonly sourceRange: SourceRange;
}

export type EntityKind = 'character' | 'object';
export type DescriptionSource = 'text' | 'generic';

export interface AnalysisAction {
  id: string;
  verb: string;
  actorSlug: string | null;
  targetSlug: string | null;
  description: string;
}

export interface AnalysisEntity {
  slug: string;
  label: string;
  kind: EntityKind;
  visualDescription: string;
  descriptionSource: DescriptionSource;
  firstSentenceId: string;
  sentenceIds: string[];
  /** Optional semantic flag: may this entity talk? Old analyses omit it. */
  characterEligibility?: CharacterEligibility;
  /** Optional illustration/parent-supplied look, only for entities the text names. Old analyses omit it. */
  appearance?: Appearance;
}

/** Part of speech of a vocabulary word (optional; old analyses omit it and are treated as nouns/unknown). */
export type PartOfSpeech = 'noun' | 'verb' | 'adjective';
export const PART_OF_SPEECH_VALUES: readonly PartOfSpeech[] = ['noun', 'verb', 'adjective'];
export interface AnalysisVocabularyEntry {
  /** The word exactly as it appears in the story (lowercase), e.g. `pecked`, `golden`. This is the spelling target and word key. */
  word: string;
  sentenceIds: string[];
  entitySlugs: string[];
  /** Optional. Only `verb` and `adjective` entries can become extra Word Building words. */
  partOfSpeech?: PartOfSpeech;
  /** Optional. The exact surface form used in the story; equals `word` when present. */
  surfaceForm?: string;
}

export interface AgentSentenceAnalysis {
  id: string;
  index: number;
  entitySlugs: string[];
  actions: AnalysisAction[];
}

export interface AgentOutput {
  schemaVersion: typeof AGENT_OUTPUT_SCHEMA_VERSION;
  sentences: AgentSentenceAnalysis[];
  entities: AnalysisEntity[];
  vocabulary: AnalysisVocabularyEntry[];
  warnings: string[];
  /** Optional Word Discovery enrichment. Old analyses omit it. */
  discoveries?: AnalysisDiscovery[];
}

export interface AnalyzedSentence extends AgentSentenceAnalysis {
  text: string;
  sourceRange: SourceRange;
}

export interface StorybookAnalysis {
  schemaVersion: typeof STORYBOOK_ANALYSIS_SCHEMA_VERSION;
  sentences: AnalyzedSentence[];
  entities: AnalysisEntity[];
  vocabulary: AnalysisVocabularyEntry[];
  warnings: string[];
  /** Optional Word Discovery enrichment. Old analyses omit it. */
  discoveries?: AnalysisDiscovery[];
}

export type ValidationIssueCode =
  | DiscoveryIssueCode
  | ConversationIssueCode
  | 'SCHEMA_VERSION_MISMATCH'
  | 'MISSING_FIELD'
  | 'UNKNOWN_FIELD'
  | 'INVALID_TYPE'
  | 'INVALID_ENUM'
  | 'INVALID_SLUG'
  | 'INVALID_ACTION_ID'
  | 'LIMIT_EXCEEDED'
  | 'DANGLING_REFERENCE'
  | 'SENTENCE_MISMATCH'
  | 'DUPLICATE_SENTENCE_ID'
  | 'DUPLICATE_ACTION_ID'
  | 'DUPLICATE_ENTITY_SLUG'
  | 'DUPLICATE_VOCAB_WORD'
  | 'ENTITY_SENTENCE_INCONSISTENT'
  | 'FIRST_SENTENCE_NOT_MEMBER'
  | 'EMPTY_VOCAB_SENTENCE_IDS'
  | 'VOCAB_NOT_IN_TEXT';

export interface ValidationIssue {
  path: string;
  code: ValidationIssueCode;
  message: string;
}

export type AnalysisErrorCode =
  | 'CLI_NOT_FOUND'
  | 'SPAWN_FAILED'
  | 'TIMEOUT'
  | 'ABORTED'
  | 'NON_ZERO_EXIT'
  | 'OUTPUT_TOO_LARGE'
  | 'NO_RUN_FINISHED'
  | 'RUN_NOT_SUCCESSFUL'
  | 'TEXT_TRUNCATED'
  | 'MALFORMED_JSON'
  | 'SCHEMA_INVALID'
  | 'INTEGRITY_VIOLATION'
  | 'SEGMENTATION_MISMATCH'
  | 'INPUT_TOO_LARGE';

export interface AnalysisError {
  code: AnalysisErrorCode;
  message: string;
  /** Never env, credentials, or the full prompt. */
  details: Readonly<Record<string, unknown>>;
}

export interface AnalysisMetrics {
  durationMs: number;
  inputChars: number;
  sentenceCount: number;
  entityCount: number;
  vocabularyCount: number;
  attempts: number;
  turnDurationMs?: number;
  /** Raw CLI metering value, e.g. `[{ value, unit: 'credit', unitPlural }]`. */
  meteringUsage?: unknown;
  /** Sum of `value` over `meteringUsage` entries whose `unit` is `"credit"`. */
  credits?: number;
}
