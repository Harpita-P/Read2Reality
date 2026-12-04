// Wires the job runner to the two-phase pipeline (Task 3.3).
//
//   Phase -> CLI command (always `<bin> <args> --root <root>`; the manager appends --root):
//     plan,     crew   (default):  crew --book B --page P --phase plan --kiro-budget N
//     plan,     direct (explicit): plan --book B --page P
//     generate, crew:              crew --book B --page P --phase generate --kiro-budget N --revoke-approvals-after
//     generate, direct (fallback): direct --book B --page P --revoke-approvals-after
//     generate, only packaging left (either mode): package --book B --page P   (no Crew, no Kiro; see packagingOnly)
//   Crew is the only user-facing mode. Direct needs WONDERPAGES_ALLOW_DIRECT=1 (development/debug) and is never chosen
//   automatically: a Crew failure fails the job and the parent presses Retry (same ledger, finished work is reused).
//
//   Approvals: there is no approval screen. After the plan phase the job manager calls `grantApprovals`, which re-prices
//   from the ledger, checks AUTO_APPROVAL_CEILING and writes run.json budgets and approvals (cumulative: alreadySpent +
//   estimate x APPROVAL_SAFETY_MARGIN), then starts the generate phase. Retry and legacy awaiting-approval jobs do the same.
//   POST /api/jobs/:id/approve (nonce, Bearer) and the CLI `approve` remain for development/debug.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { APPROVAL_HARD_MAX, APPROVAL_SAFETY_MARGIN, AUTO_APPROVAL_CEILING, type ApprovalRequest, type CostReport, type JobFeatures, type JobError, type VoiceOption, type VoicesResponse } from '@wonderpages/shared';
import { buildCostReport, clampApprovalCaps, costReportFile } from '../generation/costReport';
import { listVoices, type VoiceInfo } from '../generation/elevenLabs';
import { cleanVoiceChoices, updatePageFeatures } from '../generation/features';
import { Ledger } from '../generation/ledger';
import { bookPaths, GenerationError } from '../generation/paths';
import { readRunConfig, setConversationApproval, setConversationEnabled, writeRunConfig } from '../generation/runConfig';
import { assertGenerateApprovals, packagingOnly, planResume } from '../generation/resume';
import { rankVoices } from '../generation/voiceRanking';
import { ApiError, sendJson, type Router } from '../server/router';
import type { JobManager, JobManagerOptions } from './manager';
import type { JobState } from './types';

/** Default Kiro credit budget for one Crew run when neither the job nor run.json sets one. */
export const DEFAULT_KIRO_BUDGET = 20;
const FEATURE_KEYS = ['narration', 'discoveries', 'activities', 'conversations'] as const;

const pick = (m: Record<string, boolean>): Partial<JobFeatures> => Object.fromEntries(FEATURE_KEYS.filter((k) => typeof m[k] === 'boolean').map((k) => [k, m[k]])) as Partial<JobFeatures>;

/** The argv after the bundle path for a phase (see the table at the top of this file). */
export function jobCommand(root: string, job: JobState, phase: 'plan' | 'generate'): string[] {
  const ids = ['--book', job.bookId, '--page', job.pageId];
  if (phase === 'generate') {
    // Nothing left for a provider or an agent: run the deterministic packager instead of Crew (no Kiro credits), in both modes.
    const p = bookPaths(root, job.bookId);
    if (packagingOnly(p, job.pageId, new Ledger(p.ledger, p.lock, job.bookId))) return ['package', ...ids];
  }
  if (job.mode === 'direct') return phase === 'plan' ? ['plan', ...ids] : ['direct', ...ids, '--revoke-approvals-after'];
  let budget = job.kiroBudget;
  if (budget === undefined) {
    try {
      budget = readRunConfig(bookPaths(root, job.bookId), job.bookId).budget.maxKiroCredits;
    } catch {
      /* invalid run.json: the CLI reports it */
    }
  }
  const kiro = ['--kiro-budget', String(budget ?? DEFAULT_KIRO_BUDGET)];
  return phase === 'plan' ? ['crew', ...ids, '--phase', 'plan', ...kiro] : ['crew', ...ids, '--phase', 'generate', ...kiro, '--revoke-approvals-after'];
}

/** Packaging result of the generate phase: `ready`, or `failed` with every requirement that did not succeed. */
export function packageOutcome(root: string, job: JobState): { status: 'ready' } | { status: 'failed'; error: JobError } {
  const dir = bookPaths(root, job.bookId).experience(job.pageId);
  const file = join(dir, 'report.json');
  if (!existsSync(join(dir, 'experience.json')) || !existsSync(file)) return { status: 'failed', error: { code: 'PACKAGE_MISSING', message: 'The run ended without an experience package. Retry to resume from the ledger.' } };
  let report: { requirements?: Array<{ key?: string; kind?: string; id?: string; status?: string; error?: { code?: string } }>; warnings?: string[] };
  try {
    report = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return { status: 'failed', error: { code: 'PACKAGE_UNREADABLE', message: 'The package report could not be read.' } };
  }
  const bad = (report.requirements ?? []).filter((r) => r.status !== 'succeeded' && r.status !== 'procedural');
  const missing = (report.warnings ?? []).filter((w) => w.includes('is missing'));
  if (bad.length === 0 && missing.length === 0) return { status: 'ready' };
  const requirements = bad.map((r) => ({
    key: String(r.key ?? ''),
    kind: (r.kind === 'asset' || r.kind === 'sound' || r.kind === 'narration' ? r.kind : 'asset') as 'asset' | 'sound' | 'narration',
    id: String(r.id ?? ''),
    status: String(r.status ?? 'unknown'),
    ...(r.error?.code ? { code: r.error.code } : {}),
  }));
  return {
    status: 'failed',
    error: { code: 'INCOMPLETE', message: `${requirements.length} requirement(s) did not succeed. Retry failed ones or reconcile uncertain ones; completed work is reused.`, requirements },
  };
}

export interface PipelineRef {
  manager?: JobManager;
}

/** The hooks that turn a bare JobManager into the real two-phase pipeline. */
export function pipelineOptions(root: string, ref: PipelineRef): Pick<JobManagerOptions, 'buildCommand' | 'beforeRun' | 'onPhaseSuccess' | 'onApprove' | 'grantApprovals' | 'resume'> {
  const paths = (j: JobState) => bookPaths(root, j.bookId);
  /** Clamps the request to estimate x margin and the hard maxima, then writes budgets and approvals to run.json. */
  const apply = (job: JobState, req: Omit<ApprovalRequest, 'nonce'>, priced?: CostReport) => {
    const p = paths(job);
    // Re-price from the current ledger: other runs may have spent or cached things since the report was written.
    const report = priced ?? buildCostReport(p, job.pageId, new Ledger(p.ledger, p.lock, job.bookId));
    if (req.conversations && (!report.features.conversations || report.suggestedCaps.conversationCharacters === 0)) {
      throw new ApiError(400, 'CONVERSATIONS_NOT_AVAILABLE', 'Character conversations were not switched on or planned for this page.');
    }
    const caps = clampApprovalCaps(report, req, APPROVAL_HARD_MAX);
    const c = readRunConfig(p, job.bookId);
    c.budget.maxMeshyCredits = caps.budget.maxMeshyCredits;
    c.budget.maxSounds = caps.budget.maxSounds;
    c.budget.maxNarrationCharacters = caps.budget.maxNarrationCharacters;
    c.approvals.meshy = caps.newSpend.meshyCredits > 0;
    c.approvals.elevenlabs = caps.newSpend.sounds > 0;
    c.approvals.narration = caps.newSpend.narrationCharacters > 0;
    if (req.cover && report.cover?.status !== 'new') throw new ApiError(400, 'COVER_NOT_AVAILABLE', 'There is no new cover to approve for this story.');
    c.approvals.cover = req.cover === true;
    if (req.cover) c.budget.maxCoverUsd = report.cover!.estUsd;
    if (req.conversations) {
      setConversationApproval(c, true);
      c.conversation = { ...c.conversation!, maxConversationTtsCharacters: caps.budget.maxConversationTtsCharacters };
    }
    writeRunConfig(p, c);
    if (req.conversations) setConversationEnabled(p, job.bookId, job.pageId, true); // enables the page (re-reads run.json)
    return { report, request: { ...req, applied: caps.newSpend, budget: caps.budget } as Record<string, unknown> };
  };
  return {
    buildCommand: (job, phase) => jobCommand(root, job, phase),
    resume(job) {
      const p = paths(job);
      const r = planResume(p, job.pageId, new Ledger(p.ledger, p.lock, job.bookId));
      return { action: r.action, costReport: r.report, ambiguous: r.ambiguous };
    },
    beforeRun(job, phase) {
      if (phase === 'generate') {
        // Never start workers that can only skip: every paid requirement must have its approval on.
        const p = paths(job);
        try {
          assertGenerateApprovals(p, job.bookId, job.pageId, new Ledger(p.ledger, p.lock, job.bookId));
        } catch (e) {
          if (e instanceof GenerationError && e.code === 'APPROVAL_REQUIRED') throw new ApiError(409, 'APPROVAL_REQUIRED', e.message);
          throw e;
        }
        return;
      }
      if (!existsSync(join(paths(job).page(job.pageId), 'story.txt'))) throw new ApiError(409, 'STORY_REQUIRED', 'Save the page text before planning.');
      updatePageFeatures(paths(job), job.pageId, pick(job.features), undefined, job.creativeDirection ?? '');
    },
    onPhaseSuccess(job) {
      if (job.phase === 'plan') {
        const f = costReportFile(paths(job), job.pageId);
        if (!existsSync(f)) return { status: 'failed', error: { code: 'COST_REPORT_MISSING', message: 'Planning finished without a cost report. Retry planning.' } };
        return { status: 'awaiting-approval', costReport: JSON.parse(readFileSync(f, 'utf8')) as CostReport };
      }
      return packageOutcome(root, job);
    },
    /** Legacy manual approval (nothing in the companion calls it): the caps come from the request. */
    async onApprove(job, request) {
      const manager = ref.manager;
      if (!manager) throw new ApiError(500, 'INTERNAL_ERROR', 'Job manager is not ready.');
      const done = apply(job, parseApproval(request));
      job.approval = { stagedAt: job.approval?.stagedAt ?? new Date().toISOString(), request: done.request };
      job.costReport = done.report;
      manager.startRun(job, 'generate');
    },
    /** No approval screen: the caps are derived from the live estimate and checked against AUTO_APPROVAL_CEILING. */
    grantApprovals(job) {
      const p = paths(job);
      const report = buildCostReport(p, job.pageId, new Ledger(p.ledger, p.lock, job.bookId));
      const req = autoApprovalRequest(report);
      const done = apply(job, req, report);
      job.approval = { stagedAt: new Date().toISOString(), request: { ...done.request, auto: true } };
      return done.report;
    },
  };
}
/**
 * The approval the server grants itself: every paid step the plan needs (assets, sounds, narration, personas, cover) with
 * caps of estimate x APPROVAL_SAFETY_MARGIN. An estimate above AUTO_APPROVAL_CEILING fails the job instead of spending.
 */
export function autoApprovalRequest(report: CostReport): Omit<ApprovalRequest, 'nonce'> {
  const s = report.suggestedCaps;
  const over = (what: string, v: number, max: number) => {
    if (v > max) throw new ApiError(409, 'COST_CEILING_EXCEEDED', `This story needs more ${what} (${v.toLocaleString()}) than the safety limit allows (${max.toLocaleString()}). Nothing was spent. Try a shorter page or fewer extras.`);
  };
  over('3D model credits', s.maxMeshyCredits, AUTO_APPROVAL_CEILING.meshyCredits);
  over('narration characters', s.maxElevenLabsCharacters, AUTO_APPROVAL_CEILING.elevenLabsCharacters);
  over('sounds', s.maxSounds, AUTO_APPROVAL_CEILING.sounds);
  over('character speech characters', s.conversationCharacters, AUTO_APPROVAL_CEILING.conversationCharacters);
  const cover = report.cover?.status === 'new';
  if (cover) over('cover image budget (USD)', report.cover!.estUsd, AUTO_APPROVAL_CEILING.coverUsd);
  const m = (n: number) => Math.ceil(n * APPROVAL_SAFETY_MARGIN);
  return {
    ...(cover ? { cover: true } : {}),
    maxMeshyCredits: m(s.maxMeshyCredits),
    maxElevenLabsCharacters: m(s.maxElevenLabsCharacters),
    maxSounds: m(s.maxSounds),
    conversations: report.features.conversations && s.conversationCharacters > 0,
  };
}
function parseApproval(r: Record<string, unknown>): Omit<ApprovalRequest, 'nonce'> {
  const n = (v: unknown, name: string): number => {
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) throw new ApiError(400, 'INVALID_REQUEST', `${name} must be a non-negative number.`);
    return v;
  };
  if (typeof r.conversations !== 'boolean') throw new ApiError(400, 'INVALID_REQUEST', 'conversations must be true or false.');
  if (r.cover !== undefined && typeof r.cover !== 'boolean') throw new ApiError(400, 'INVALID_REQUEST', 'cover must be true or false.');
  return { ...(r.cover === true ? { cover: true } : {}), maxMeshyCredits: n(r.maxMeshyCredits, 'maxMeshyCredits'), maxElevenLabsCharacters: n(r.maxElevenLabsCharacters, 'maxElevenLabsCharacters'), maxSounds: n(r.maxSounds, 'maxSounds'), conversations: r.conversations };
}

// -------------------------------------------------------------------------------------------- routes

export interface PipelineRouteDeps {
  root: string;
  /** Test hook; default is the free ElevenLabs voice list. */
  voices?: () => Promise<VoiceInfo[]>;
}

const asObject = (v: unknown): Record<string, unknown> => {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) throw new ApiError(400, 'INVALID_REQUEST', 'A JSON object is required.');
  return v as Record<string, unknown>;
};

/**
 * POST /api/jobs/:id/plan    body { features?, voices? }  (job in created|review): saves them and starts the Plan_Phase.
 * POST /api/jobs/:id/voices  body VoiceChoices            (job in created|review): voice choices for narrator/characters.
 * GET  /api/voices?for=narrator|character                 ranked shortlist (top 30) with preview URLs when the account has them.
 */
export function registerPipelineRoutes(router: Router, jobs: JobManager, deps: PipelineRouteDeps): void {
  const prePlan = (id: string): JobState => {
    const job = jobs.load(id);
    if (job.status !== 'created' && job.status !== 'review') throw new ApiError(409, 'INVALID_TRANSITION', 'Voices and features can only change before planning starts.');
    return job;
  };
  const saveVoices = (job: JobState, body: unknown) => {
    try {
      return updatePageFeatures(bookPaths(deps.root, job.bookId), job.pageId, {}, cleanVoiceChoices(body)).voices ?? {};
    } catch (e) {
      throw new ApiError(400, 'INVALID_REQUEST', e instanceof Error ? e.message : 'Invalid voice choices.');
    }
  };
  router.post('/api/jobs/:id/voices', async (c) => {
    const job = prePlan(c.params.id!);
    sendJson(c.res, 200, saveVoices(job, asObject(await c.json())));
  });
  router.post('/api/jobs/:id/plan', async (c) => {
    const job = prePlan(c.params.id!);
    const body = asObject(await c.json());
    if (body.voices !== undefined) saveVoices(job, body.voices);
    const f = body.features === undefined ? {} : asObject(body.features);
    for (const [k, v] of Object.entries(f)) if (!(FEATURE_KEYS as readonly string[]).includes(k) || typeof v !== 'boolean') throw new ApiError(400, 'INVALID_REQUEST', 'features must be booleans for narration, discoveries, activities and conversations.');
    sendJson(c.res, 200, jobs.snapshot(jobs.startPlan(job.id, f as Record<string, boolean>, body.title, body.creativeDirection)));
  });
  router.get('/api/voices', async (c) => {
    const role = c.url.searchParams.get('for') ?? 'narrator';
    if (role !== 'narrator' && role !== 'character') throw new ApiError(400, 'INVALID_REQUEST', 'for must be narrator or character.');
    let all: VoiceInfo[];
    try {
      all = await (deps.voices ?? (() => listVoices(deps.root)))();
    } catch {
      throw new ApiError(503, 'VOICES_UNAVAILABLE', 'The voice list is not available right now.');
    }
    const ranked = rankVoices(all.map((v) => ({ voiceId: v.voiceId, name: v.name, ...(v.description ? { description: v.description } : {}), labels: v.labels, ...(v.previewUrl ? { previewUrl: v.previewUrl } : {}) })), role).slice(0, 30);
    const voices: VoiceOption[] = ranked.map((v) => ({ voiceId: v.voiceId, name: v.name ?? '', ...(v.description ? { description: v.description } : {}), labels: v.labels ?? {}, ...(v.previewUrl ? { previewUrl: v.previewUrl } : {}) }));
    const body: VoicesResponse = { rankedFor: role, voices };
    sendJson(c.res, 200, body);
  });
}
