// API contract types used by the companion (all shared contracts are re-exported from @wonderpages/shared).
import type { PageReadResult, VisualContextEntry } from '@wonderpages/shared';

export type { PageReadResult, VisualContextEntry };
export type { PageReadVisual, VisualKind, VisualAttributes, VisualContext } from '@wonderpages/shared';

// Job, cost-report, approval and event contracts come from the shared package.
export type {
  JobSnapshot, JobStatus, JobMode, JobInputKind, JobEvent, JobActivity, JobError, CostReport, CostRequirement, AgentName,
  ApprovalRequest, RequirementEventStatus,
} from '@wonderpages/shared';

export interface PageReaderStatus {
  configured: boolean;
  model: string;
}

export interface StoredPage {
  bookId: string;
  pageId: string;
  story: string | null;
  sentences: string[];
  title: string | null;
  visualContext: { entries: VisualContextEntry[] } | null;
  hasImage: boolean;
  imageType: string | null;
  draft: PageReadResult | null;
}

export interface VoiceInfo {
  voiceId: string;
  name: string;
  category?: string;
  description?: string;
  labels: Record<string, string>;
  previewUrl?: string;
}

/** Parent feature toggles. Booleans only, so they fit `JobState.features`. */
export interface FeatureToggles {
  narration: boolean;
  discoveries: boolean;
  activities: boolean;
  conversations: boolean;
}

export interface VoiceChoices {
  narratorVoiceId?: string;
  /** Optional parent override; characters' voices are otherwise chosen by the pipeline. */
  characterVoiceId?: string;
}

/**
 * Request for the plan transition. NOT in the backend yet: Task 3 must add `POST /api/jobs/:id/plan`
 * (created|review -> planning, starts the Plan phase) accepting this body and returning a JobSnapshot.
 */
export interface PlanRequest {
  /** Book title from the Review screen (optional, at most 80 characters). */
  title?: string;
  features: FeatureToggles;
  voices: VoiceChoices;
}
