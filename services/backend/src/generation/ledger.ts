// File-based generation ledger: the source of truth for caching, budgets and duplicate
// prevention. Every change runs under an exclusive lock file and is written atomically.
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import {
  GENERATION_LEDGER_SCHEMA_VERSION,
  type GenerationBudget,
  type GenerationLedger,
  type LedgerEntry,
  type RequirementInputs,
} from '@wonderpages/shared';
import { GenerationError } from './paths';

export const LOCK_WAIT_MS = 15_000;
export const STALE_LOCK_MS = 120_000;

const sleep = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const now = () => new Date().toISOString();

export class Ledger {
  constructor(
    readonly file: string,
    readonly lockFile: string,
    readonly bookId: string,
  ) {}

  read(): GenerationLedger {
    if (!existsSync(this.file)) return { schemaVersion: GENERATION_LEDGER_SCHEMA_VERSION, bookId: this.bookId, entries: {} };
    const data = JSON.parse(readFileSync(this.file, 'utf8')) as GenerationLedger;
    if (data.schemaVersion !== GENERATION_LEDGER_SCHEMA_VERSION || data.bookId !== this.bookId) {
      throw new GenerationError('LEDGER_INVALID', 'The ledger file does not belong to this book or schema.');
    }
    return data;
  }

  /** Runs `fn` on the current ledger under the lock and persists its changes. */
  update<T>(fn: (ledger: GenerationLedger) => T): T {
    mkdirSync(dirname(this.file), { recursive: true });
    const fd = this.acquire();
    try {
      const ledger = this.read();
      const result = fn(ledger);
      const tmp = `${this.file}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify(ledger, null, 2) + '\n');
      renameSync(tmp, this.file);
      return result;
    } finally {
      closeSync(fd);
      try {
        unlinkSync(this.lockFile);
      } catch {
        /* already gone */
      }
    }
  }

  private acquire(): number {
    const start = Date.now();
    for (;;) {
      try {
        const fd = openSync(this.lockFile, 'wx');
        writeFileSync(fd, JSON.stringify({ pid: process.pid, at: now() }));
        return fd;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      }
      let age = 0;
      try {
        age = Date.now() - statSync(this.lockFile).mtimeMs;
      } catch {
        continue; // released between attempts
      }
      if (age > STALE_LOCK_MS) {
        // Never taken over silently: a crashed writer needs a person to check the ledger.
        throw new GenerationError('LEDGER_LOCK_STALE', 'The ledger lock is older than allowed; check for a crashed run, then remove the lock file.', { ageMs: age });
      }
      if (Date.now() - start > LOCK_WAIT_MS) throw new GenerationError('LEDGER_BUSY', 'Timed out waiting for the ledger lock.');
      sleep(25);
    }
  }
}

/** Creates missing entries and links the page; existing entries keep their state. */
export function registerRequirement(ledger: GenerationLedger, key: string, inputs: RequirementInputs, pageId: string): LedgerEntry {
  let e = ledger.entries[key];
  if (!e) {
    e = { key, kind: inputs.kind, inputs, status: 'pending', attempts: 0, providerTaskIds: {}, cost: {}, pageIds: [], updatedAt: now() };
    ledger.entries[key] = e;
  }
  if (!e.pageIds.includes(pageId)) e.pageIds.push(pageId);
  return e;
}

export function totals(ledger: GenerationLedger) {
  let meshySpent = 0;
  let meshyReserved = 0;
  let soundsSpent = 0;
  let soundsReserved = 0;
  let narrationSpent = 0;
  let narrationReserved = 0;
  let conversationSpent = 0;
  let conversationReserved = 0;
  for (const e of Object.values(ledger.entries)) {
    // Greeting and fallback lines count against the separate conversation budget, not Read Aloud.
    if (e.inputs.kind === 'narration' && e.inputs.role) {
      conversationSpent += e.cost.narrationCharacters ?? 0;
      conversationReserved += e.reservation?.narrationCharacters ?? 0;
      continue;
    }
    meshySpent += e.cost.meshyCredits ?? 0;
    meshyReserved += e.reservation?.meshyCredits ?? 0;
    soundsSpent += e.cost.sounds ?? 0;
    soundsReserved += e.reservation?.sounds ?? 0;
    narrationSpent += e.cost.narrationCharacters ?? 0;
    narrationReserved += e.reservation?.narrationCharacters ?? 0;
  }
  return { meshySpent, meshyReserved, soundsSpent, soundsReserved, narrationSpent, narrationReserved, conversationSpent, conversationReserved };
}

export type StepAction =
  | { action: 'reuse' }
  | { action: 'resume' }
  /** Failed only at the download check of a finished refine task: download it again (free); never submit. */
  | { action: 'recover' }
  | { action: 'start' }
  | { action: 'blocked'; code: string; message: string };

/** A paid asset whose refine task finished but whose GLB was rejected on download (e.g. too large). */
export function isRecoverable(e: LedgerEntry): boolean {
  return e.kind === 'asset' && e.status === 'failed' && e.lastError?.code === 'INVALID_GLB' && !!e.providerTaskIds.refine && e.phase === 'refine';
}

/** What the next step for an entry may do. Pure; the caller holds the lock. */
export function decide(e: LedgerEntry, budget: GenerationBudget, fileOk: (e: LedgerEntry) => boolean): StepAction {
  switch (e.status) {
    case 'succeeded':
      return fileOk(e)
        ? { action: 'reuse' }
        : { action: 'blocked', code: 'CACHE_MISSING', message: 'The cached file is missing or changed; reconcile before regenerating.' };
    case 'reserved':
    case 'submitted':
      return { action: 'resume' };
    case 'submitting':
      return { action: 'blocked', code: 'AMBIGUOUS', message: 'A submission may have reached the provider without a recorded task id.' };
    case 'ambiguous':
      return { action: 'blocked', code: 'AMBIGUOUS', message: 'Submission outcome is unknown; reconcile it before any retry.' };
    case 'failed':
    case 'skipped':
      if (isRecoverable(e)) return { action: 'recover' };
      return e.attempts >= budget.maxAttemptsPerRequirement
        ? { action: 'blocked', code: 'ATTEMPTS_EXHAUSTED', message: `Reached ${budget.maxAttemptsPerRequirement} attempts.` }
        : { action: 'start' };
    case 'pending':
      return { action: 'start' };
  }
}
