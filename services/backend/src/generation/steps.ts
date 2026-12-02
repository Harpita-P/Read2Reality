// Guarded, resumable generation steps. Every paid request is preceded by an atomic claim in the
// ledger (budget reservation, `submitting` state, attempt count); outcomes that may have reached the
// provider without a recorded task id become `ambiguous` and are never retried automatically.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULT_CONVERSATION_RUN_CONFIG, type GenerationRunConfig, type LedgerEntry, type RequirementInputs } from '@wonderpages/shared';
import { conversationAllowance, runtimeAnswerCharacters } from './conversationBudget';
import { decide, type Ledger, totals } from './ledger';
import { GenerationError, type Paths } from './paths';
import { narrationDuration, narrationWords } from './narration';
import { type MeshyProvider, type NarrationProvider, ProviderError, type SoundProvider } from './providers';
import { validateAudio, validateGlb } from './validateArtifact';

export const SUBMIT_STALE_MS = 10 * 60_000;
export const DEFAULT_SLICE_SECONDS = 90;

export interface StepContext {
  paths: Paths;
  ledger: Ledger;
  config: GenerationRunConfig;
  meshy?: () => Promise<MeshyProvider>;
  sound?: () => SoundProvider;
  narration?: () => NarrationProvider;
  now?: () => number;
}

export type StepStatus = 'succeeded' | 'in_progress' | 'busy' | 'failed' | 'ambiguous' | 'skipped';

export interface StepResult {
  key: string;
  kind: 'asset' | 'sound' | 'narration';
  id: string;
  status: StepStatus;
  /** True when nothing more will happen without a person (or a new budget/approval). */
  done: boolean;
  reused: boolean;
  file?: string;
  code?: string;
  message: string;
  resultPath: string;
}

const iso = () => new Date().toISOString();
const keyHash = (key: string) => key.split(':').pop()!;
const sha256 = (buf: Uint8Array) => createHash('sha256').update(buf).digest('hex');

export function cachedFileOk(e: LedgerEntry): boolean {
  if (!e.file || !existsSync(e.file.path)) return false;
  return sha256(readFileSync(e.file.path)) === e.file.sha256;
}

export function resultPathFor(paths: Paths, key: string): string {
  return join(paths.results, `${keyHash(key)}.json`);
}

function idOf(inputs: RequirementInputs): string {
  return inputs.kind === 'asset' ? inputs.assetId : inputs.kind === 'sound' ? inputs.soundId : inputs.sentenceId;
}

/** Writes the worker artifact (a result file) and returns the step result. */
function finish(ctx: StepContext, e: LedgerEntry, status: StepStatus, done: boolean, reused: boolean, message: string, code?: string): StepResult {
  const resultPath = resultPathFor(ctx.paths, e.key);
  const r: StepResult = { key: e.key, kind: e.kind, id: idOf(e.inputs), status, done, reused, message, resultPath, ...(code ? { code } : {}), ...(e.file ? { file: e.file.path } : {}) };
  mkdirSync(ctx.paths.results, { recursive: true });
  writeFileSync(resultPath, JSON.stringify({ ...r, ledgerStatus: e.status, updatedAt: iso() }, null, 2) + '\n');
  return r;
}

type Claim = { kind: 'reuse' } | { kind: 'busy' } | { kind: 'blocked'; code: string; message: string; status: StepStatus } | { kind: 'go' };

/** Common first claim: reuse, block, mark stale submissions ambiguous, or reserve budget. */
function firstClaim(ctx: StepContext, key: string, reserve: (e: LedgerEntry, l: Parameters<Parameters<Ledger['update']>[0]>[0]) => { code: string; message: string } | null): { claim: Claim; entry: LedgerEntry } {
  const now = ctx.now?.() ?? Date.now();
  return ctx.ledger.update((l) => {
    const e = l.entries[key];
    if (!e) throw new GenerationError('UNKNOWN_REQUIREMENT', `No ledger entry for ${key}; record the page plan first.`);
    const snapshot = () => structuredClone(e);
    if (e.status === 'submitting') {
      if (now - Date.parse(e.updatedAt) > SUBMIT_STALE_MS) {
        e.status = 'ambiguous';
        e.lastError = { code: 'AMBIGUOUS', message: 'A submission did not record a task id in time; it may have reached the provider.' };
        e.updatedAt = iso();
        return { claim: { kind: 'blocked', code: 'AMBIGUOUS', message: e.lastError.message, status: 'ambiguous' }, entry: snapshot() };
      }
      return { claim: { kind: 'busy' }, entry: snapshot() };
    }
    const d = decide(e, ctx.config.budget, cachedFileOk);
    if (d.action === 'reuse') return { claim: { kind: 'reuse' }, entry: snapshot() };
    if (d.action === 'blocked') return { claim: { kind: 'blocked', code: d.code, message: d.message, status: d.code === 'AMBIGUOUS' ? 'ambiguous' : 'skipped' }, entry: snapshot() };
    if (d.action === 'resume') return { claim: { kind: 'go' }, entry: snapshot() };
    const refusal = reserve(e, l);
    if (refusal) {
      e.status = 'skipped';
      e.lastError = refusal;
      e.updatedAt = iso();
      return { claim: { kind: 'blocked', ...refusal, status: 'skipped' }, entry: snapshot() };
    }
    e.status = 'reserved';
    e.providerTaskIds = {};
    delete e.lastError;
    e.updatedAt = iso();
    return { claim: { kind: 'go' }, entry: snapshot() };
  });
}

/** Atomically moves an entry from `from` (with an optional extra guard) to `submitting`. */
function claimSubmit(ctx: StepContext, key: string, from: LedgerEntry['status'], phase: LedgerEntry['phase'], guard: (e: LedgerEntry) => boolean, countAttempt: boolean): boolean {
  return ctx.ledger.update((l) => {
    const e = l.entries[key]!;
    if (e.status !== from || !guard(e)) return false;
    e.status = 'submitting';
    e.phase = phase;
    if (countAttempt) e.attempts += 1;
    e.updatedAt = iso();
    return true;
  });
}

function patch(ctx: StepContext, key: string, fn: (e: LedgerEntry) => void): LedgerEntry {
  return ctx.ledger.update((l) => {
    const e = l.entries[key]!;
    fn(e);
    e.updatedAt = iso();
    return structuredClone(e);
  });
}

function failFromProvider(ctx: StepContext, key: string, err: unknown, keepCost: Partial<LedgerEntry['cost']> = {}): LedgerEntry {
  const pe = err instanceof ProviderError ? err : new ProviderError('UNEXPECTED', String((err as Error)?.message ?? err).slice(0, 300), false);
  return patch(ctx, key, (e) => {
    e.lastError = { code: pe.code, message: pe.message };
    if (pe.definite) {
      e.status = 'failed';
      delete e.reservation;
      Object.assign(e.cost, keepCost);
    } else {
      e.status = 'ambiguous'; // reservation kept: the provider may have charged
    }
  });
}

// ----------------------------------------------------------------------------------------- assets

export async function runAssetStep(ctx: StepContext, key: string, sliceSeconds = DEFAULT_SLICE_SECONDS): Promise<StepResult> {
  const cfg = ctx.config;
  const estimate = cfg.meshy.estimatedPreviewCredits + cfg.meshy.estimatedRefineCredits;
  const { claim, entry } = firstClaim(ctx, key, (e, l) => {
    if (e.kind !== 'asset') return { code: 'WRONG_KIND', message: 'Not an asset requirement.' };
    if (!cfg.approvals.meshy) return { code: 'APPROVAL_REQUIRED', message: 'Paid Meshy generation is not approved in run.json.' };
    const t = totals(l);
    if (t.meshySpent + t.meshyReserved + estimate > cfg.budget.maxMeshyCredits) {
      return { code: 'BUDGET_EXCEEDED', message: `Needs ~${estimate} Meshy credits; budget ${cfg.budget.maxMeshyCredits}, spent ${t.meshySpent}, reserved ${t.meshyReserved}.` };
    }
    e.reservation = { meshyCredits: estimate };
    e.phase = 'preview';
    return null;
  });
  if (claim.kind === 'reuse') return finish(ctx, entry, 'succeeded', true, true, 'Reused the cached asset; no provider call.');
  if (claim.kind === 'busy') return finish(ctx, entry, 'busy', false, false, 'Another worker is submitting this requirement; call again shortly.');
  if (claim.kind === 'blocked') return finish(ctx, entry, claim.status, true, false, claim.message, claim.code);
  if (!ctx.meshy) throw new GenerationError('NO_PROVIDER', 'No Meshy provider configured.');
  const inputs = entry.inputs as Extract<RequirementInputs, { kind: 'asset' }>;
  const meshy = await ctx.meshy();
  const deadline = (ctx.now?.() ?? Date.now()) + sliceSeconds * 1000;
  const left = () => Math.max(0, Math.floor((deadline - (ctx.now?.() ?? Date.now())) / 1000));
  let e = entry;
  for (;;) {
    if (e.status === 'reserved') {
      const balance = await meshy.balance(); // free
      if (balance < estimate) {
        e = patch(ctx, key, (x) => {
          x.status = 'skipped';
          delete x.reservation;
          x.lastError = { code: 'INSUFFICIENT_BALANCE', message: `Meshy balance ${balance} is below the ~${estimate} credits needed.` };
        });
        return finish(ctx, e, 'skipped', true, false, e.lastError!.message, 'INSUFFICIENT_BALANCE');
      }
      if (!claimSubmit(ctx, key, 'reserved', 'preview', (x) => !x.providerTaskIds.preview, true)) return finish(ctx, e, 'busy', false, false, 'Claimed by another worker.');
      try {
        const id = await meshy.createPreview(inputs.prompt, cfg.meshy.aiModel);
        e = patch(ctx, key, (x) => {
          x.status = 'submitted';
          x.providerTaskIds.preview = id;
        });
      } catch (err) {
        e = failFromProvider(ctx, key, err);
        return finish(ctx, e, e.status === 'failed' ? 'failed' : 'ambiguous', true, false, e.lastError!.message, e.lastError!.code);
      }
      continue;
    }
    if (e.status === 'submitted' && e.phase === 'preview') {
      const s = await meshy.status(e.providerTaskIds.preview!, Math.min(left(), 300));
      if (s.status === 'SUCCEEDED') {
        const previewCredits = s.consumedCredits ?? cfg.meshy.estimatedPreviewCredits;
        if (!claimSubmit(ctx, key, 'submitted', 'refine', (x) => x.phase === 'preview' && !x.providerTaskIds.refine, false)) {
          return finish(ctx, e, 'busy', false, false, 'Refine claimed by another worker.');
        }
        try {
          const id = await meshy.refine(e.providerTaskIds.preview!);
          e = patch(ctx, key, (x) => {
            x.status = 'submitted';
            x.providerTaskIds.refine = id;
            x.cost.providerReported = { ...x.cost.providerReported, previewCredits };
          });
        } catch (err) {
          e = failFromProvider(ctx, key, err, { meshyCredits: previewCredits });
          return finish(ctx, e, e.status === 'failed' ? 'failed' : 'ambiguous', true, false, e.lastError!.message, e.lastError!.code);
        }
        continue;
      }
      if (['FAILED', 'CANCELED', 'EXPIRED'].includes(s.status)) {
        e = patch(ctx, key, (x) => {
          x.status = 'failed';
          delete x.reservation;
          x.cost.meshyCredits = s.consumedCredits ?? 0;
          x.lastError = { code: 'MESHY_TASK_' + s.status, message: `Preview task ended ${s.status}.` };
        });
        return finish(ctx, e, 'failed', false, false, e.lastError!.message, e.lastError!.code);
      }
      if (left() <= 0) return finish(ctx, e, 'in_progress', false, false, `Preview ${s.status}; call again to continue.`);
      continue;
    }
    if (e.status === 'submitted' && e.phase === 'refine') {
      const s = await meshy.status(e.providerTaskIds.refine!, Math.min(left(), 300));
      const preview = e.cost.providerReported?.previewCredits ?? cfg.meshy.estimatedPreviewCredits;
      if (s.status === 'SUCCEEDED') {
        const credits = preview + (s.consumedCredits ?? cfg.meshy.estimatedRefineCredits);
        mkdirSync(ctx.paths.assetCache, { recursive: true });
        const tmp = join(ctx.paths.assetCache, `${keyHash(key)}.download.glb`);
        const final = join(ctx.paths.assetCache, `${keyHash(key)}.glb`);
        rmSync(tmp, { force: true });
        await meshy.downloadGlb(e.providerTaskIds.refine!, tmp);
        const buf = existsSync(tmp) ? readFileSync(tmp) : new Uint8Array();
        const check = validateGlb(buf);
        if (!check.ok) {
          rmSync(tmp, { force: true });
          e = patch(ctx, key, (x) => {
            x.status = 'failed';
            delete x.reservation;
            x.cost.meshyCredits = credits;
            x.lastError = { code: 'INVALID_GLB', message: check.reason };
          });
          return finish(ctx, e, 'failed', false, false, `Downloaded GLB rejected: ${check.reason}`, 'INVALID_GLB');
        }
        renameSync(tmp, final);
        e = patch(ctx, key, (x) => {
          x.status = 'succeeded';
          x.phase = 'download';
          delete x.reservation;
          x.cost.meshyCredits = credits;
          x.file = { path: final, sha256: sha256(buf), bytes: buf.length };
        });
        return finish(ctx, e, 'succeeded', true, false, `Generated and validated (${buf.length} bytes, ${credits} Meshy credits).`);
      }
      if (['FAILED', 'CANCELED', 'EXPIRED'].includes(s.status)) {
        e = patch(ctx, key, (x) => {
          x.status = 'failed';
          delete x.reservation;
          x.cost.meshyCredits = preview + (s.consumedCredits ?? 0);
          x.lastError = { code: 'MESHY_TASK_' + s.status, message: `Refine task ended ${s.status}.` };
        });
        return finish(ctx, e, 'failed', false, false, e.lastError!.message, e.lastError!.code);
      }
      if (left() <= 0) return finish(ctx, e, 'in_progress', false, false, `Refine ${s.status}; call again to continue.`);
      continue;
    }
    // Anything else changed under us (another worker); report and let the caller call again.
    return finish(ctx, e, 'busy', false, false, `Entry is ${e.status}; call again.`);
  }
}

// ----------------------------------------------------------------------------------------- sounds

export async function runSoundStep(ctx: StepContext, key: string): Promise<StepResult> {
  const cfg = ctx.config;
  const { claim, entry } = firstClaim(ctx, key, (e, l) => {
    if (e.kind !== 'sound') return { code: 'WRONG_KIND', message: 'Not a sound requirement.' };
    if (!cfg.approvals.elevenlabs) return { code: 'APPROVAL_REQUIRED', message: 'Paid ElevenLabs generation is not approved in run.json.' };
    const t = totals(l);
    if (t.soundsSpent + t.soundsReserved + 1 > cfg.budget.maxSounds) {
      return { code: 'BUDGET_EXCEEDED', message: `Sound budget ${cfg.budget.maxSounds} reached (spent ${t.soundsSpent}, reserved ${t.soundsReserved}).` };
    }
    e.reservation = { sounds: 1 };
    e.phase = 'generate';
    return null;
  });
  if (claim.kind === 'reuse') return finish(ctx, entry, 'succeeded', true, true, 'Reused the cached sound; no provider call.');
  if (claim.kind === 'busy') return finish(ctx, entry, 'busy', false, false, 'Another worker is generating this sound; call again shortly.');
  if (claim.kind === 'blocked') return finish(ctx, entry, claim.status, true, false, claim.message, claim.code);
  if (entry.status !== 'reserved') return finish(ctx, entry, 'busy', false, false, `Entry is ${entry.status}; call again.`);
  if (!ctx.sound) throw new GenerationError('NO_PROVIDER', 'No sound provider configured.');
  const inputs = entry.inputs as Extract<RequirementInputs, { kind: 'sound' }>;
  if (!claimSubmit(ctx, key, 'reserved', 'generate', () => true, true)) return finish(ctx, entry, 'busy', false, false, 'Claimed by another worker.');
  let out: Awaited<ReturnType<SoundProvider['generate']>>;
  try {
    out = await ctx.sound().generate(inputs.prompt, inputs.durationSeconds);
  } catch (err) {
    const e = failFromProvider(ctx, key, err);
    return finish(ctx, e, e.status === 'failed' ? 'failed' : 'ambiguous', true, false, e.lastError!.message, e.lastError!.code);
  }
  const check = validateAudio(out.audio, inputs.durationSeconds);
  if (!check.ok) {
    const e = patch(ctx, key, (x) => {
      x.status = 'failed';
      delete x.reservation;
      x.cost.sounds = 1;
      x.cost.providerReported = out.reported;
      x.lastError = { code: 'INVALID_AUDIO', message: check.reason };
    });
    return finish(ctx, e, 'failed', false, false, `Generated audio rejected: ${check.reason}`, 'INVALID_AUDIO');
  }
  mkdirSync(ctx.paths.soundCache, { recursive: true });
  const final = join(ctx.paths.soundCache, `${keyHash(key)}.${out.format}`);
  writeFileSync(`${final}.tmp`, out.audio);
  renameSync(`${final}.tmp`, final);
  const e = patch(ctx, key, (x) => {
    x.status = 'succeeded';
    delete x.reservation;
    x.cost.sounds = 1;
    x.cost.providerReported = out.reported;
    x.file = { path: final, sha256: sha256(out.audio), bytes: out.audio.length };
  });
  return finish(ctx, e, 'succeeded', true, false, `Generated and validated (${out.audio.length} bytes).`);
}

// -------------------------------------------------------------------------------------- narration
/** Read Aloud: one sentence of text to speech, budgeted by characters. Idempotent like the other steps. */
export async function runNarrationStep(ctx: StepContext, key: string): Promise<StepResult> {
  const cfg = ctx.config;
  const { claim, entry } = firstClaim(ctx, key, (e, l) => {
    if (e.kind !== 'narration') return { code: 'WRONG_KIND', message: 'Not a narration requirement.' };
    const inputs = e.inputs as Extract<RequirementInputs, { kind: 'narration' }>;
    const chars = inputs.text.length;
    const t = totals(l);
    // Greetings and fallbacks (role set) use the separate conversation approval and budget.
    if (inputs.role) {
      if (!(cfg.approvals.conversation === true || cfg.conversation?.approved === true)) return { code: 'APPROVAL_REQUIRED', message: 'Paid conversation text to speech is not approved in run.json (approve --conversation).' };
      const max = cfg.conversation?.maxConversationTtsCharacters ?? DEFAULT_CONVERSATION_RUN_CONFIG.maxConversationTtsCharacters;
      const allowance = conversationAllowance(max, t.conversationSpent + t.conversationReserved, runtimeAnswerCharacters(ctx.paths));
      if (allowance.used + chars > max) {
        return { code: 'BUDGET_EXCEEDED', message: `Needs ${chars} conversation characters; budget ${max}, spent ${t.conversationSpent}, reserved ${t.conversationReserved}, runtime answers ${allowance.runtime}.` };
      }
    } else {
      if (!cfg.approvals.narration) return { code: 'APPROVAL_REQUIRED', message: 'Paid narration (text to speech) is not approved in run.json.' };
      const max = cfg.budget.maxNarrationCharacters ?? 0;
      if (t.narrationSpent + t.narrationReserved + chars > max) {
        return { code: 'BUDGET_EXCEEDED', message: `Needs ${chars} narration characters; budget ${max}, spent ${t.narrationSpent}, reserved ${t.narrationReserved}.` };
      }
    }
    e.reservation = { narrationCharacters: chars };
    e.phase = 'generate';
    return null;
  });
  if (claim.kind === 'reuse') return finish(ctx, entry, 'succeeded', true, true, 'Reused the cached narration; no provider call.');
  if (claim.kind === 'busy') return finish(ctx, entry, 'busy', false, false, 'Another worker is generating this narration; call again shortly.');
  if (claim.kind === 'blocked') return finish(ctx, entry, claim.status, true, false, claim.message, claim.code);
  if (entry.status !== 'reserved') return finish(ctx, entry, 'busy', false, false, `Entry is ${entry.status}; call again.`);
  if (!ctx.narration) throw new GenerationError('NO_PROVIDER', 'No narration provider configured.');
  const inputs = entry.inputs as Extract<RequirementInputs, { kind: 'narration' }>;
  if (!claimSubmit(ctx, key, 'reserved', 'generate', () => true, true)) return finish(ctx, entry, 'busy', false, false, 'Claimed by another worker.');
  let out: Awaited<ReturnType<NarrationProvider['synthesize']>>;
  try {
    const { kind: _k, sentenceId: _s, role: _r, characterId: _c, ...req } = inputs;
    out = await ctx.narration().synthesize(req);
  } catch (err) {
    const e = failFromProvider(ctx, key, err);
    return finish(ctx, e, e.status === 'failed' ? 'failed' : 'ambiguous', true, false, e.lastError!.message, e.lastError!.code);
  }
  const chars = inputs.text.length;
  const check = validateAudio(out.audio, 0);
  if (!check.ok) {
    const e = patch(ctx, key, (x) => {
      x.status = 'failed';
      delete x.reservation;
      x.cost.narrationCharacters = chars;
      x.cost.providerReported = out.reported;
      x.lastError = { code: 'INVALID_AUDIO', message: check.reason };
    });
    return finish(ctx, e, 'failed', false, false, `Generated audio rejected: ${check.reason}`, 'INVALID_AUDIO');
  }
  const durationSeconds = narrationDuration(out.audio.length, inputs.outputFormat, out.alignment);
  const { words, estimated } = narrationWords(inputs.text, out.alignment, durationSeconds);
  mkdirSync(ctx.paths.narrationCache, { recursive: true });
  const final = join(ctx.paths.narrationCache, `${keyHash(key)}.${out.format}`);
  writeFileSync(`${final}.tmp`, out.audio);
  renameSync(`${final}.tmp`, final);
  const e = patch(ctx, key, (x) => {
    x.status = 'succeeded';
    delete x.reservation;
    x.cost.narrationCharacters = chars;
    x.cost.providerReported = out.reported;
    x.file = { path: final, sha256: sha256(out.audio), bytes: out.audio.length };
    x.narration = { durationSeconds, words };
  });
  return finish(ctx, e, 'succeeded', true, false, `Generated and validated (${out.audio.length} bytes, ${chars} characters${estimated ? ', estimated word timings' : ''}).`);
}
// ----------------------------------------------------------------------------------- reconcile

/** Explicit, person-driven resolution of an ambiguous entry. */
export function reconcile(ctx: StepContext, key: string, action: { adoptTask?: { phase: 'preview' | 'refine'; taskId: string }; markFailed?: boolean; adoptFile?: never }): LedgerEntry {
  return patch(ctx, key, (e) => {
    if (e.status !== 'ambiguous' && e.status !== 'submitting') throw new GenerationError('NOT_AMBIGUOUS', `Entry is ${e.status}, not ambiguous.`);
    if (action.adoptTask) {
      if (e.kind !== 'asset') throw new GenerationError('WRONG_KIND', 'Only asset tasks can be adopted.');
      e.providerTaskIds[action.adoptTask.phase] = action.adoptTask.taskId;
      e.phase = action.adoptTask.phase;
      e.status = 'submitted';
      delete e.lastError;
    } else if (action.markFailed) {
      e.status = 'failed';
      delete e.reservation;
      e.lastError = { code: 'RECONCILED_FAILED', message: 'A person marked the ambiguous submission as failed.' };
    }
  });
}
