// Job manager: persisted lifecycle, detached child runs, restart reattachment, cancel/retry/reconcile/fallback.
// State lives in `.generation/_jobs/<jobId>/{job.json,run.log,exit.code}` (job.json is written atomically).
// The manager never touches the generation ledger or cache: cancelling keeps paid entries reusable, and a retry
// re-runs against the same ledger so completed requirement keys are skipped by the pipeline.
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { cleanBookTitle, cleanCreativeDirection, type CostReport } from '@wonderpages/shared';
import { readCoverInfo, writeBookTitle } from '../generation/bookMeta';
import { requireSecret } from '../generation/env';
import { assertId, bookPaths } from '../generation/paths';
import { ApiError } from '../server/router';
import { safeEqual } from '../server/security';
import { scrubLogFile, systemRunner, type JobRunner } from './runner';
import { RUNNING, TERMINAL, type JobInputKind, type JobMode, type JobPhase, type JobSnapshot, type JobState, type JobStatus } from './types';

/** Arguments after the executable and bundle path (the manager appends `--root`). Task 3 supplies the real ones. */
export type CommandBuilder = (job: JobState, phase: JobPhase) => string[];

export interface JobManagerOptions {
  root: string;
  runner?: JobRunner;
  buildCommand?: CommandBuilder;
  generationBin?: string;
  /** Overrides the default transition when a child exits with code 0 (return the patch to apply). */
  onPhaseSuccess?: (job: JobState) => Partial<JobState> & { status: JobStatus };
  /**
   * Grants the generate phase's spend approvals (writes run.json) with no parent step. Called after a successful plan,
   * on retry and on resuming a legacy awaiting-approval job. Throwing refuses: the job fails with that message.
   */
  grantApprovals?: (job: JobState, costReport?: CostReport) => CostReport | void;
  /** Allows mode "direct" (development/debug). Default: WONDERPAGES_ALLOW_DIRECT=1. */
  allowDirect?: boolean;
  /** Legacy. Called after the nonce is consumed and the approval staged. Task 3 writes run.json and starts the generate phase. */
  onApprove?: (job: JobState, request: Record<string, unknown>) => Promise<void> | void;
  /**
   * Called before a child is spawned for a phase (after validation). May throw an ApiError to refuse the start;
   * `create` then leaves the job in `created` instead of failing the request (code STORY_REQUIRED).
   */
  beforeRun?: (job: JobState, phase: JobPhase) => void;
  /**
   * Re-prices a generate phase from the live ledger (read-only) for retry/resume. `approval`: paid work remains, so the
   * job goes back to awaiting-approval; `start`: nothing paid is left, the phase may run directly; `reconcile`: only
   * uncertain submissions remain. Without the hook retry re-runs the phase as before.
   */
  resume?: (job: JobState) => { action: 'approval' | 'start' | 'reconcile'; costReport: CostReport; ambiguous: string[] };
  /** Exit polling interval; 0 disables the timer (tests call `poll()`). */
  pollMs?: number;
  now?: () => Date;
}

const ALLOWED: Record<JobStatus, JobStatus[]> = {
  created: ['reading', 'planning', 'failed', 'cancelled'],
  reading: ['review', 'failed', 'cancelled'],
  review: ['planning', 'failed', 'cancelled'],
  planning: ['awaiting-approval', 'generating', 'failed', 'cancelled'], // awaiting-approval: only without a grantApprovals hook
  'awaiting-approval': ['generating', 'failed', 'cancelled'],
  generating: ['packaging', 'ready', 'failed', 'cancelled'],
  packaging: ['ready', 'failed', 'cancelled'],
  ready: [],
  failed: ['planning', 'generating'],
  // A cancelled generate phase can be resumed (retry checks the phase); a cancelled plan phase stays final.
  cancelled: ['generating'],
};
const KINDS: JobInputKind[] = ['scan', 'upload', 'text'];
const MODES: JobMode[] = ['crew', 'direct'];
const KEY_RE = /^[A-Za-z0-9_.:-]{1,128}$/;
const TASK_RE = /^[A-Za-z0-9_-]{1,128}$/;

const defaultBuilder: CommandBuilder = (job) => ['status', '--book', job.bookId, '--page', job.pageId];

export function slugBookId(title: string | undefined): string {
  const suffix = randomBytes(2).toString('hex');
  const slug = (title ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/g, '');
  return assertId('book', slug ? `${slug}-${suffix}` : `story-${suffix}`);
}

export interface CreateJobInput {
  bookId?: string;
  pageId?: string;
  title?: string;
  mode?: JobMode;
  input?: { kind?: JobInputKind };
  features?: Record<string, boolean>;
  /** Kiro credit budget for Crew runs of this job (1-200); default from run.json or the pipeline default. */
  kiroBudget?: number;
  /** Start the Plan phase right away (default true). Task 3 passes false while the page is still being read. */
  autoStart?: boolean;
  /** Free-text creative direction (<= 4000 chars) passed to the agents as data. */
  creativeDirection?: string;
}

export class JobManager {
  readonly jobsDir: string;
  private runner: JobRunner;
  private build: CommandBuilder;
  private bin: string;
  private active = new Set<string>();
  private approving = new Set<string>();
  private timer?: NodeJS.Timeout;
  private root: string;
  private now: () => Date;
  private listeners = new Set<(job: JobState) => void>();

  constructor(private opts: JobManagerOptions) {
    this.root = resolve(opts.root);
    this.jobsDir = join(this.root, '.generation', '_jobs');
    this.runner = opts.runner ?? systemRunner;
    this.build = opts.buildCommand ?? defaultBuilder;
    this.bin = opts.generationBin ?? join(this.root, '.generation', 'bin', 'generation.mjs');
    this.now = opts.now ?? (() => new Date());
    mkdirSync(this.jobsDir, { recursive: true });
    const ms = opts.pollMs ?? 2000;
    if (ms > 0) {
      this.timer = setInterval(() => this.poll(), ms);
      this.timer.unref();
    }
  }

  private directAllowed(): boolean {
    return this.opts.allowDirect ?? process.env.WONDERPAGES_ALLOW_DIRECT === '1';
  }
  close(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** Notified after every persisted change of a job (the event hub ticks its normalizer here). */
  onChange(fn: (job: JobState) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  // ---- persistence -------------------------------------------------------------------------------------
  private dir(id: string): string {
    return join(this.jobsDir, assertId('job', id));
  }
  private file(id: string): string {
    return join(this.dir(id), 'job.json');
  }
  private write(job: JobState): JobState {
    job.updatedAt = this.now().toISOString();
    const f = this.file(job.id);
    mkdirSync(this.dir(job.id), { recursive: true });
    const tmp = `${f}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(job, null, 2), { mode: 0o600 });
    renameSync(tmp, f);
    for (const l of this.listeners) {
      try {
        l(job);
      } catch {
        /* a listener must never break persistence */
      }
    }
    return job;
  }
  /** Reads a job; throws 404 when missing. */
  load(id: string): JobState {
    try {
      return JSON.parse(readFileSync(this.file(id), 'utf8')) as JobState;
    } catch (e) {
      if (e instanceof ApiError) throw e;
      if ((e as { code?: string }).code === 'ENOENT') throw new ApiError(404, 'NOT_FOUND', 'No such job.');
      throw e;
    }
  }
  list(): JobState[] {
    const out: JobState[] = [];
    for (const e of readdirSync(this.jobsDir, { withFileTypes: true })) {
      if (!e.isDirectory() || !existsSync(join(this.jobsDir, e.name, 'job.json'))) continue;
      try {
        out.push(this.load(e.name));
      } catch {
        /* skip unreadable */
      }
    }
    return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
  snapshot(job: JobState): JobSnapshot {
    const { pid: _pid, approvalNonce, ...base } = job;
    let cover: JobSnapshot['cover'];
    try {
      const info = readCoverInfo(bookPaths(this.root, job.bookId));
      if (info) cover = { status: info.status };
    } catch {
      /* the cover state is optional */
    }
    const rest = cover ? { ...base, cover } : base;
    return job.status === 'awaiting-approval' && approvalNonce ? { ...rest, approvalNonce } : rest;
  }
  get logPath(): (id: string) => string {
    return (id) => join(this.dir(id), 'run.log');
  }
  /** Last `bytes` of the (scrubbed) run log. */
  logTail(id: string, bytes = 8192): string {
    try {
      const text = readFileSync(this.logPath(id), 'utf8');
      return text.slice(-bytes);
    } catch {
      return '';
    }
  }

  // ---- lifecycle ---------------------------------------------------------------------------------------
  create(input: CreateJobInput): JobState {
    const kind = input.input?.kind ?? 'text';
    if (!KINDS.includes(kind)) throw new ApiError(400, 'INVALID_REQUEST', 'input.kind must be scan, upload or text.');
    const mode = input.mode ?? 'crew';
    if (!MODES.includes(mode)) throw new ApiError(400, 'INVALID_REQUEST', 'mode must be crew or direct.');
    if (mode === 'direct' && !this.directAllowed()) throw new ApiError(400, 'DIRECT_DISABLED', 'Kiro Crew is the only generation mode. Direct mode is for development only (WONDERPAGES_ALLOW_DIRECT=1).');
    const features: Record<string, boolean> = {};
    for (const [k, v] of Object.entries(input.features ?? {})) {
      if (!/^[a-zA-Z][a-zA-Z0-9]{0,31}$/.test(k) || typeof v !== 'boolean' || Object.keys(features).length >= 20) {
        throw new ApiError(400, 'INVALID_REQUEST', 'features must be a small map of booleans.');
      }
      features[k] = v;
    }
    if (input.kiroBudget !== undefined && !(Number.isFinite(input.kiroBudget) && input.kiroBudget >= 1 && input.kiroBudget <= 200)) {
      throw new ApiError(400, 'INVALID_REQUEST', 'kiroBudget must be between 1 and 200.');
    }
    const creativeDirection = this.parseDirection(input.creativeDirection);
    const title = this.parseTitle(input.title);
    const bookId = input.bookId !== undefined ? assertId('book', String(input.bookId)) : slugBookId(typeof input.title === 'string' ? input.title : undefined);
    const pageId = assertId('page', input.pageId !== undefined ? String(input.pageId) : 'page-1');
    if (this.list().some((j) => j.bookId === bookId && RUNNING.includes(j.status))) {
      throw new ApiError(409, 'BOOK_BUSY', 'Another job is already running for this book.');
    }
    const t = this.now().toISOString();
    const job: JobState = {
      id: `job-${randomBytes(6).toString('hex')}`,
      bookId,
      pageId,
      mode,
      status: 'created',
      phase: 'plan',
      input: { kind },
      features,
      ...(title ? { title } : {}),
      ...(creativeDirection ? { creativeDirection } : {}),
      ...(input.kiroBudget !== undefined ? { kiroBudget: input.kiroBudget } : {}),
      createdAt: t,
      updatedAt: t,
    };
    this.write(job);
    if (title) writeBookTitle(bookPaths(this.root, bookId), title);
    if (input.autoStart === false) return job;
    try {
      return this.startRun(job, 'plan');
    } catch (e) {
      if (e instanceof ApiError && e.code === 'STORY_REQUIRED') return job; // wait for the story, then POST /plan
      throw e;
    }
  }

  /**
   * review -> planning: saves the feature toggles on the job and starts the Plan phase. The story must already be
   * stored through the stories endpoints (the pipeline's beforeRun hook checks).
   */
  startPlan(id: string, features: Record<string, boolean> = {}, rawTitle?: unknown, rawDirection?: unknown): JobState {
    const job = this.load(id);
    if (job.status !== 'created' && job.status !== 'review') throw new ApiError(409, 'INVALID_TRANSITION', `A ${job.status} job cannot start planning.`);
    job.features = { ...job.features, ...features };
    if (rawTitle !== undefined) this.setTitle(job, rawTitle);
    if (rawDirection !== undefined) {
      const d = this.parseDirection(rawDirection);
      if (d) job.creativeDirection = d;
      else delete job.creativeDirection;
    }
    return this.startRun(job, 'plan');
  }

  private parseDirection(raw: unknown): string | undefined {
    try {
      return cleanCreativeDirection(raw);
    } catch (e) {
      throw new ApiError(400, 'INVALID_REQUEST', e instanceof Error ? e.message : 'Invalid creativeDirection.');
    }
  }
  private parseTitle(raw: unknown): string | undefined {
    try {
      return cleanBookTitle(raw);
    } catch (e) {
      throw new ApiError(400, 'INVALID_REQUEST', e instanceof Error ? e.message : 'Invalid title.');
    }
  }
  /** Saves the parent's title on the job and the book (an empty title clears it). */
  setTitle(job: JobState, raw: unknown): void {
    const title = this.parseTitle(raw);
    writeBookTitle(bookPaths(this.root, job.bookId), title);
    if (title) job.title = title;
    else delete job.title;
  }
  /** Validated status change; mints the Approval_Nonce when entering awaiting-approval. */
  transition(id: string, status: JobStatus, patch: Partial<JobState> = {}): JobState {
    return this.settle(this.load(id), status, patch);
  }

  /** Spawns the generation CLI for a phase. The job must be in a status that may move to the phase's running status. */
  startRun(job: JobState, phase: JobPhase): JobState {
    const next: JobStatus = phase === 'plan' ? 'planning' : 'generating';
    if (!ALLOWED[job.status].includes(next)) throw new ApiError(409, 'INVALID_TRANSITION', `A ${job.status} job cannot start ${phase}.`);
    if (this.active.has(job.id) || (job.pid !== undefined && this.runner.isAlive(job.pid, job.id))) {
      throw new ApiError(409, 'JOB_RUNNING', 'A run for this job is still alive.');
    }
    this.opts.beforeRun?.(job, phase);
    const dir = this.dir(job.id);
    const exitPath = join(dir, 'exit.code');
    rmSync(exitPath, { force: true });
    const args = this.build({ ...job, phase }, phase);
    if (!this.opts.runner && !existsSync(this.bin)) {
      return this.write({ ...job, status: 'failed', phase, error: { code: 'GENERATION_BIN_MISSING', message: 'The generation tool is not built. Run `npm run api` again.' } });
    }
    let pid: number;
    try {
      ({ pid } = this.runner.start({
        jobId: job.id,
        argv: [process.execPath, this.bin, ...args, '--root', this.root],
        cwd: this.root,
        logPath: this.logPath(job.id),
        exitPath,
      }));
    } catch {
      return this.write({ ...job, status: 'failed', phase, error: { code: 'SPAWN_FAILED', message: 'The generation process could not be started.' } });
    }
    const updated = this.settle(job, next, { phase, pid, startedAt: this.now().toISOString() });
    this.active.add(job.id);
    return updated;
  }

  private settle(job: JobState, status: JobStatus, patch: Partial<JobState> = {}): JobState {
    if (!ALLOWED[job.status].includes(status)) {
      throw new ApiError(409, 'INVALID_TRANSITION', `A ${job.status} job cannot become ${status}.`);
    }
    delete job.error;
    delete job.interrupted;
    delete job.retryReason;
    delete job.retryNote;
    delete job.approvalNonce;
    Object.assign(job, patch, { status });
    if (status === 'awaiting-approval') job.approvalNonce = randomBytes(24).toString('base64url');
    return this.write(job);
  }

  /**
   * Plan done (or retry/legacy resume): grant the approvals server-side, then start the generate phase. A refusal (for
   * example the safety ceiling) or a failed start fails the job with a message; it never switches mode.
   */
  private proceed(job: JobState, patch: Partial<JobState> = {}): JobState {
    try {
      const report = this.opts.grantApprovals?.(job, patch.costReport ?? job.costReport);
      if (report) patch = { ...patch, costReport: report };
      Object.assign(job, patch);
      return this.startRun(job, 'generate');
    } catch (e) {
      const error = e instanceof ApiError ? { code: e.code, message: e.message } : { code: 'START_FAILED', message: 'The generation step could not be started. Retry to continue.' };
      const { approvalNonce: _n, interrupted: _i, ...rest } = job;
      return this.write({ ...rest, ...patch, status: 'failed', phase: 'generate', error });
    }
  }
  cancel(id: string): JobState {
    const job = this.load(id);
    if (TERMINAL.includes(job.status)) throw new ApiError(409, 'INVALID_TRANSITION', `The job is already ${job.status}.`);
    const pid = job.pid;
    delete job.pid;
    this.active.delete(id);
    const saved = this.settle(job, 'cancelled');
    if (pid !== undefined) this.runner.kill(pid); // cache and ledger are left exactly as they are
    return saved;
  }

  /**
   * Plan phase: re-runs planning after a failure. Generate phase (failed, cancelled or interrupted): never spawns a
   * child blindly. Approvals are switched off after every run, so the job is re-priced from the live ledger, the
   * approvals are granted again server-side (same ceiling) and generation resumes. A job left in `awaiting-approval`
   * by an older version is resumed the same way.
   */
  retry(id: string): JobState {
    const job = this.load(id);
    const generate = job.phase === 'generate';
    const legacy = job.status === 'awaiting-approval';
    if (job.status !== 'failed' && !legacy && !(job.status === 'cancelled' && generate)) {
      throw new ApiError(409, 'INVALID_TRANSITION', generate ? 'Only a failed or cancelled generation can be retried.' : 'Only a failed job can be retried.');
    }
    if (this.active.has(id) || this.approving.has(id) || (job.pid !== undefined && this.runner.isAlive(job.pid, id))) {
      throw new ApiError(409, 'JOB_RUNNING', 'A run for this job is still alive.');
    }
    if (!generate && !legacy) return this.startRun(job, job.phase);
    if (!this.opts.resume) return this.proceed(job);
    const plan = this.opts.resume(job);
    if (plan.action === 'start') return this.startRun(job, 'generate');
    if (plan.action === 'reconcile') {
      const error = { code: 'RECONCILE_REQUIRED', message: `${plan.ambiguous.length} requirement(s) have an uncertain or exhausted submission. Reconcile them, then retry.` };
      return this.write({ ...job, status: 'failed', error });
    }
    return this.proceed(job, { costReport: plan.costReport });
  }
  /** Development/debug only (WONDERPAGES_ALLOW_DIRECT=1): continue a stalled or failed generate phase in Direct mode. Never automatic. */
  fallbackDirect(id: string): JobState {
    if (!this.directAllowed()) throw new ApiError(403, 'DIRECT_DISABLED', 'Kiro Crew is the only generation mode. Direct mode is for development only.');
    const job = this.load(id);
    if (job.phase !== 'generate' || !['failed', 'generating', 'packaging'].includes(job.status)) {
      throw new ApiError(409, 'INVALID_TRANSITION', 'Direct mode applies to a stalled or failed generation.');
    }
    if (job.pid !== undefined) {
      this.runner.kill(job.pid);
      delete job.pid;
      this.active.delete(id);
    }
    // A live job is settled as failed first so the transition table stays honest.
    const base = job.status === 'failed' ? job : this.settle(job, 'failed', { error: { code: 'SWITCHED_TO_DIRECT', message: 'Continuing in Direct mode.' } });
    base.mode = 'direct';
    return this.proceed(base);
  }

  async reconcile(id: string, body: { requirementKey?: unknown; decision?: unknown; taskId?: unknown }): Promise<{ ok: true; result?: unknown }> {
    const job = this.load(id);
    if (RUNNING.includes(job.status)) throw new ApiError(409, 'JOB_RUNNING', 'Wait for the running step to finish first.');
    const key = body.requirementKey;
    const decision = body.decision;
    if (typeof key !== 'string' || !KEY_RE.test(key)) throw new ApiError(400, 'INVALID_REQUEST', 'requirementKey is not valid.');
    let flag: string[];
    if (decision === 'mark-failed') flag = ['--mark-failed'];
    else if ((decision === 'adopt-preview' || decision === 'adopt-refine') && typeof body.taskId === 'string' && TASK_RE.test(body.taskId)) {
      flag = [`--${decision}`, body.taskId];
    } else throw new ApiError(400, 'INVALID_REQUEST', 'decision must be mark-failed, or adopt-preview / adopt-refine with a taskId.');
    const r = await this.runner.exec([process.execPath, this.bin, 'reconcile', '--book', job.bookId, '--key', key, ...flag, '--root', this.root], this.root);
    if (r.code !== 0) throw new ApiError(409, 'RECONCILE_FAILED', 'The decision could not be applied.');
    let result: unknown;
    try {
      result = JSON.parse(r.stdout);
    } catch {
      /* plain output */
    }
    return { ok: true, ...(result !== undefined ? { result } : {}) };
  }

  /** Validates and consumes the single-use Approval_Nonce, then stages the approval for the caller's hook. */
  async approve(id: string, body: { nonce?: unknown } & Record<string, unknown>): Promise<JobState> {
    if (this.approving.has(id)) throw new ApiError(409, 'APPROVAL_IN_PROGRESS', 'This approval is already being applied.');
    const job = this.load(id);
    if (job.status !== 'awaiting-approval') throw new ApiError(409, 'NOT_AWAITING_APPROVAL', 'This job is not waiting for approval.');
    const nonce = body.nonce;
    if (typeof nonce !== 'string' || !job.approvalNonce || !safeEqual(nonce, job.approvalNonce)) {
      throw new ApiError(403, 'INVALID_NONCE', 'The approval code is missing, wrong or already used.');
    }
    const { nonce: _n, ...request } = body;
    delete job.approvalNonce; // consumed before anything else can run
    job.approval = { stagedAt: this.now().toISOString(), request };
    this.write(job);
    this.approving.add(id);
    try {
      await this.opts.onApprove?.(job, request);
    } catch (e) {
      const again = this.load(id);
      delete again.approval;
      again.approvalNonce = randomBytes(24).toString('base64url');
      this.write(again);
      throw e;
    } finally {
      this.approving.delete(id);
    }
    return this.load(id);
  }

  // ---- child supervision -------------------------------------------------------------------------------
  /** Checks tracked children and finishes the ones that exited. */
  poll(): void {
    for (const id of [...this.active]) {
      let job: JobState;
      try {
        job = this.load(id);
      } catch {
        this.active.delete(id);
        continue;
      }
      if (job.pid === undefined || !RUNNING.includes(job.status)) {
        this.active.delete(id);
        continue;
      }
      if (!this.runner.isAlive(job.pid, id)) this.finishRun(job);
    }
  }

  private secrets(): string[] {
    const out: string[] = [];
    for (const k of ['MESHY_API_KEY', 'ELEVENLABS_API_KEY', 'GEMINI_API_KEY']) {
      try {
        out.push(requireSecret(this.root, k));
      } catch {
        /* not configured */
      }
    }
    return out;
  }

  private finishRun(job: JobState): void {
    this.active.delete(job.id);
    scrubLogFile(this.logPath(job.id), this.secrets());
    let code: number | undefined;
    try {
      const n = Number(readFileSync(join(this.dir(job.id), 'exit.code'), 'utf8').trim());
      code = Number.isFinite(n) ? n : undefined;
    } catch {
      /* the wrapper never wrote it: the process was killed */
    }
    delete job.pid;
    if (code === 0) {
      const patch = this.opts.onPhaseSuccess?.(job) ?? { status: (job.phase === 'plan' ? 'awaiting-approval' : 'ready') as JobStatus };
      const { status, ...rest } = patch;
      if (status === 'awaiting-approval' && this.opts.grantApprovals) this.proceed(job, rest);
      else this.settle(job, status, rest);
    } else if (code === undefined) {
      this.settle(job, 'failed', { interrupted: true, error: { code: 'INTERRUPTED', message: 'The run stopped unexpectedly. Retry to resume from the ledger.' } });
    } else {
      this.settle(job, 'failed', { error: { code: 'CHILD_EXIT', message: `The generation run stopped before it finished (code ${code}). Press Retry to continue; finished work is kept. Details are in the run log.` } });
    }
  }

  /** On API start: re-track live children, settle the ones that finished or died while the API was down. */
  reattach(): { running: string[]; settled: string[] } {
    const running: string[] = [];
    const settled: string[] = [];
    for (const job of this.list()) {
      if (!RUNNING.includes(job.status)) continue;
      if (job.pid !== undefined && this.runner.isAlive(job.pid, job.id)) {
        this.active.add(job.id);
        running.push(job.id);
      } else {
        this.finishRun(job);
        settled.push(job.id);
      }
    }
    return { running, settled };
  }
}
