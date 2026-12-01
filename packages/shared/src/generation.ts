// Multimodal generation contracts (Spec 4). Types and plain constants only.
import type { AssetManifest, ScenePlan } from './scene-plan';

export const EXPERIENCE_PACKAGE_SCHEMA_VERSION = 'experience-package.v1' as const;
export const GENERATION_LEDGER_SCHEMA_VERSION = 'generation-ledger.v1' as const;

export type RequirementKind = 'asset' | 'sound';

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
  | { kind: 'sound'; soundId: string; prompt: string; durationSeconds: number };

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
  reservation?: { meshyCredits?: number; sounds?: number };
  cost: { meshyCredits?: number; sounds?: number; providerReported?: Record<string, number> };
  file?: { path: string; sha256: string; bytes: number };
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
}

export interface GenerationRunConfig {
  bookId: string;
  budget: GenerationBudget;
  /** Explicit approval to submit paid requests to each provider. */
  approvals: { meshy: boolean; elevenlabs: boolean };
  meshy: { aiModel: string; estimatedPreviewCredits: number; estimatedRefineCredits: number };
}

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
  requirements: RequirementReport[];
  warnings: string[];
  crew?: { runId?: string; status?: string; exitCode?: number; items?: unknown };
}

export interface ExperiencePackage {
  schemaVersion: typeof EXPERIENCE_PACKAGE_SCHEMA_VERSION;
  bookId: string;
  pageId: string;
  plan: ScenePlan;
  assets: GeneratedAssetManifest;
  sounds: SoundManifest;
  report: RunReport;
}
