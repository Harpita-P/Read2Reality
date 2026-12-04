// Parent Companion (Spec 8): job, cost-report, approval, voices and live-event contracts shared by the
// Api_Server and the Companion app. Types and plain constants only.
//
// Route contracts (all under the Api_Server, all Bearer-protected unless noted):
//   POST /api/jobs                       body CreateJobRequest            -> 201 JobSnapshot
//   GET  /api/jobs, GET /api/jobs/:id                                      -> JobSnapshot(s) (with `activity`)
//   POST /api/jobs/:id/plan              body PlanJobRequest (created|review job): saves features/voices, starts the
//                                        Plan_Phase (review -> planning)    -> JobSnapshot
//   POST /api/jobs/:id/voices            body VoiceChoices (before planning) -> VoiceChoices
//   POST /api/jobs/:id/approve           LEGACY (nothing in the companion calls it): body ApprovalRequest (+ single-use nonce).
//                                        The job manager now grants approvals itself after planning (AUTO_APPROVAL_CEILING).
//   POST /api/jobs/:id/cancel | retry | fallback-direct | reconcile
//   GET  /api/jobs/:id/events            text/event-stream of JobEvent; Bearer or ?token=; Last-Event-ID resume
//   GET  /api/voices?for=narrator|character                               -> VoicesResponse

export type JobStatus =
  | 'created'
  | 'reading'
  | 'review'
  | 'planning'
  | 'awaiting-approval'
  | 'generating'
  | 'packaging'
  | 'ready'
  | 'failed'
  | 'cancelled';
export type JobPhase = 'plan' | 'generate';
/** Crew is the only user-facing mode. Direct needs WONDERPAGES_ALLOW_DIRECT=1 on the server (development/debug only). */
export type JobMode = 'crew' | 'direct';
export type JobInputKind = 'scan' | 'upload' | 'text';

/** The parent's feature toggles. Stored per page at `pages/<page>/features.json`. */
export interface JobFeatures {
  /** Read Aloud narration (paid TTS). Default on. */
  narration: boolean;
  /** Word discovery and fun facts (planned with Kiro inference; their visuals may cost Meshy credits). Default on. */
  discoveries: boolean;
  /**
   * Vocabulary activities. Recorded, but the runtime does not yet have an off switch, so activities stay on
   * regardless of this flag (see the Task 3 report).
   */
  activities: boolean;
  /** Talk to the Story. Default OFF; needs its own approval. */
  conversations: boolean;
}
export const DEFAULT_JOB_FEATURES: JobFeatures = { narration: true, discoveries: true, activities: true, conversations: false };

export interface JobError {
  code: string;
  message: string;
  /** INCOMPLETE after the Generate_Phase: the requirements that did not succeed (retry or reconcile them). */
  requirements?: Array<{ key: string; kind: 'asset' | 'sound' | 'narration'; id: string; status: string; code?: string }>;
}

// ------------------------------------------------------------------------------------------ cost report

export const MESHY_CREDITS_PER_ASSET = 30;
/** Rough wall-clock estimate: about three minutes per pair of new Meshy assets at concurrency 2 (so per asset at concurrency 1). */
export const MINUTES_PER_ASSET_PAIR = 3;
/** The server accepts parent caps up to the estimate times this factor (and the hard maxima below). */
export const APPROVAL_SAFETY_MARGIN = 1.5;
/** Hard per-approval maxima, whatever the estimate says. */
export const APPROVAL_HARD_MAX = { meshyCredits: 600, elevenLabsCharacters: 20_000, sounds: 20 } as const;
/**
 * Server-side safety ceiling for the approvals the job manager grants itself (there is no approval screen). It limits
 * the NEW spend one run may take on, per provider. An estimate above any value fails the job with a clear message
 * instead of spending; the caps written to run.json are estimate x APPROVAL_SAFETY_MARGIN and never exceed these.
 * Meshy 600 credits = 20 new models; ElevenLabs 20,000 characters / 20 sounds; conversation greetings 10,000
 * characters; cover 0.25 USD (the Gemini cover estimate is a few cents). Development/debug only: the CLI `approve`.
 */
export const AUTO_APPROVAL_CEILING = { ...APPROVAL_HARD_MAX, conversationCharacters: 10_000, coverUsd: 0.25 } as const;

/** `resume`: already submitted to the provider; only its remaining phase (if any) is still to run. */
export type CostRequirementStatus = 'reused' | 'new' | 'procedural' | 'skipped' | 'resume';
export interface CostRequirement {
  /** Ledger requirement key; empty for procedural entries (built by the runtime, no key). */
  key: string;
  kind: 'asset' | 'sound' | 'narration';
  /** `story` for the page's own requirements. */
  role: 'story' | 'discovery' | 'greeting' | 'fallback';
  /** Asset, sound or sentence id (or `<role>-<character>`); never a prompt. */
  label: string;
  status: CostRequirementStatus;
  /** Meshy credits for assets, ElevenLabs credits for narration; 0 when reused, procedural or skipped. */
  estCredits: number;
  /** Characters sent to text to speech (narration, greeting, fallback); 0 otherwise or when reused. */
  estChars: number;
}

export interface CostReport {
  schemaVersion: 'cost-report.v1';
  bookId: string;
  pageId: string;
  generatedAt: string;
  features: JobFeatures;
  requirements: CostRequirement[];
  totals: {
    newMeshyAssets: number;
    reusedAssets: number;
    proceduralAssets: number;
    /** Assets already submitted to Meshy that a resumed run finishes (their reservation is part of `alreadySpent`). */
    resumingAssets?: number;
    meshyCreditsPerAsset: number;
    /** newMeshyAssets x meshyCreditsPerAsset. */
    meshyCredits: number;
    newSounds: number;
    /** Read Aloud characters still to generate. */
    narrationCharacters: number;
    /** Touch-to-hear name characters still to generate (counted in the narration cap and in elevenLabsCredits). Absent in older reports. */
    pronunciationCharacters?: number;
    /** Greeting and fallback characters still to generate (Talk to the Story). */
    greetingCharacters: number;
    /** Estimated ElevenLabs credits for narration, greetings and fallbacks. */
    elevenLabsCredits: number;
    /** Characters reserved for answers at runtime (only when conversations are on). */
    conversationRuntimeAllowance: number;
  };
  estimatedMinutes: number;
  /** What the book already spent: cumulative ledger accounting means the written caps include it. */
  alreadySpent: { meshyCredits: number; sounds: number; narrationCharacters: number; conversationCharacters: number };
  /** Gemini cover image of the book. Absent when no Gemini key is configured. */
  cover?: { status: 'new' | 'reused'; model: string; estUsd: number };
  /** Suggested per-run caps for NEW spend; the server writes `alreadySpent + cap` to run.json. */
  suggestedCaps: { maxMeshyCredits: number; maxElevenLabsCharacters: number; maxSounds: number; conversationCharacters: number };
  /** Human-readable explanation of the cumulative cap rule. */
  note: string;
  /** Rounds that were wanted but did not complete (for example discoveries); the plan is still usable. */
  warnings?: string[];
}

// ------------------------------------------------------------------------------------------ job snapshot

export type AgentName =
  | 'wonderpages-conductor'
  | 'storybook-analyst'
  | 'scene-architect'
  | 'character-persona-designer'
  | 'asset-generator'
  | 'sound-designer';

export interface JobActivity {
  /** Latest stage derived from real files (null before anything was seen). */
  stage: string | null;
  /** Agents with an open (not yet closed) item right now. */
  activeAgents: AgentName[];
  itemsTotal: number;
  itemsClosed: number;
  /** Requirements seen in the generation ledger for this page, by terminal state. */
  requirementsDone: number;
  requirementsTotal: number;
  /** Id of the newest event, so a client can resume. */
  lastEventId: number;
}

export interface JobSnapshot {
  id: string;
  bookId: string;
  pageId: string;
  /** Always present: the client labels the generation mode on every job view. */
  mode: JobMode;
  status: JobStatus;
  phase: JobPhase;
  input: { kind: JobInputKind };
  features: Record<string, boolean>;
  /** Parent-given book title. */
  title?: string;
  createdAt: string;
  updatedAt: string;
  startedAt?: string;
  costReport?: CostReport;
  /** Minted on entering awaiting-approval; single use. */
  approvalNonce?: string;
  /** Present after the parent approved; `request.cover` is true when the cover was approved. */
  approval?: { stagedAt: string; request: Record<string, unknown> };
  interrupted?: boolean;
  /** Set when Retry/Resume sent a generate-phase job back to approval (approvals are switched off after every run). */
  retryReason?: 'approvals-revoked';
  retryNote?: string;
  error?: JobError;
  activity?: JobActivity;
  /** State of the book's Gemini cover as recorded on disk. Absent until a cover was attempted. */
  cover?: { status: 'ok' | 'failed' };
}

export interface CreateJobRequest {
  bookId?: string;
  pageId?: string;
  title?: string;
  /** Crew unless explicitly "direct". */
  mode?: JobMode;
  input?: { kind?: JobInputKind };
  features?: Partial<JobFeatures>;
  /** Kiro credit budget for Crew runs of this job (1-200). */
  kiroBudget?: number;
  /** Default true: starts the Plan_Phase when the page already has its story (else the job waits in `created`). */
  autoStart?: boolean;
  /**
   * Optional free-text creative direction (<= CREATIVE_DIRECTION_MAX_CHARS) about visuals and features. Stored with
   * the job and the page and passed to the analyst, architect and persona designer as DATA (never instructions).
   */
  creativeDirection?: string;
}
export interface PlanJobRequest {
  /** Book title edited on the Review screen (saved with the job and the book). */
  title?: string;
  features?: Partial<JobFeatures>;
  voices?: VoiceChoices;
}

// ------------------------------------------------------------------------------------------ approval

/** Body of POST /api/jobs/:id/approve. Caps are for NEW spend and are clamped by the server. */
export interface ApprovalRequest {
  nonce: string;
  maxMeshyCredits: number;
  /** Cap for Read Aloud narration characters. */
  maxElevenLabsCharacters: number;
  maxSounds: number;
  /** Approve Talk to the Story spend (greetings, fallbacks, runtime allowance). Only valid when the feature is on. */
  conversations: boolean;
  /** Approve the Gemini cover image (optional; absent means no). Only valid when the report prices a new cover. */
  cover?: boolean;
}

// ------------------------------------------------------------------------------------------ voices

export interface VoiceChoices {
  narratorVoiceId?: string;
  /** Entity slug -> voice id, applied to the stored personas without inference. */
  characterVoiceIds?: Record<string, string>;
}
export interface VoiceOption {
  voiceId: string;
  name: string;
  description?: string;
  labels: Record<string, string>;
  /** ElevenLabs preview audio when the account list has one (free to play). */
  previewUrl?: string;
}
export interface VoicesResponse {
  rankedFor: 'narrator' | 'character';
  voices: VoiceOption[];
}

// ------------------------------------------------------------------------------------------ live events

export type JobEventSource = 'crew-ledger' | 'crew-transcript' | 'generation-ledger' | 'job';

interface EventBase {
  /** Monotonic per job; use as the SSE `id:` and `Last-Event-ID`. */
  id: number;
  ts: string;
  source: JobEventSource;
}

export type RequirementEventStatus = 'pending' | 'reserved' | 'submitting' | 'submitted' | 'succeeded' | 'failed' | 'ambiguous' | 'skipped';

/**
 * Every event is derived from a real file change (Crew work ledger, worker transcript metadata, the generation
 * ledger, or the job state file). Never from prompts or session ids. Agent events do not exist in Direct mode.
 */
export type JobEvent =
  | (EventBase & { type: 'stage-changed'; stage: string })
  | (EventBase & { type: 'agent-started'; agent: AgentName; itemId?: string })
  | (EventBase & { type: 'agent-finished'; agent: AgentName; itemId?: string; outcome: 'done' | 'failed' | 'unknown' })
  | (EventBase & { type: 'item-created'; itemId: string; title: string; agent?: AgentName })
  | (EventBase & { type: 'item-status'; itemId: string; status: 'bound' | 'reported' | 'closed'; outcome?: 'done' | 'failed' | 'unknown' })
  | (EventBase & { type: 'requirement-status'; key: string; kind: 'asset' | 'sound' | 'narration'; label: string; role?: 'discovery' | 'greeting' | 'fallback'; status: RequirementEventStatus; cached: boolean; reused: boolean })
  | (EventBase & { type: 'artifact-ready'; kind: 'model' | 'sound' | 'narration' | 'persona'; label: string; /** Logical path for GET /api/previews/sign (never a filesystem path). */ previewPath: string })
  | (EventBase & { type: 'cost-update'; meshyCredits: number; sounds: number; narrationCharacters: number; conversationCharacters: number; capMeshyCredits?: number })
  | (EventBase & { type: 'error'; code: string; message: string })
  | (EventBase & { type: 'job-state'; status: JobStatus; phase: JobPhase; mode: JobMode });

export type JobEventType = JobEvent['type'];
/** An event before the store assigns `id` and `ts`. */
export type NewJobEvent = JobEvent extends infer E ? (E extends JobEvent ? Omit<E, 'id' | 'ts'> & { ts?: string } : never) : never;
