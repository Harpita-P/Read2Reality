// Reads a Crew worker's reply from its session transcript, so a long JSON answer reaches our
// validators byte for byte instead of being re-typed by the conductor model.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { GenerationError } from './paths';

const SLOT = /^(?:dashboard_)?(chat-\d+-\d+)$/;

export function crewHome(): string {
  return process.env.KIROCREW_HOME || join(homedir(), '.kiro', 'crew');
}

/** First line of every specialist seed; Crew's work_dispatch convention for a time budget. */
export const WORKER_BUDGET_LINE = 'budget: 10m.\n';
/** Crew wraps a dispatched seed in this envelope; the seed itself follows unchanged. */
const ENVELOPE = /^\[sent by session chat-\d+-\d+ via session_send\]\n\n/;
const BUDGET_LINE = /^budget: \d+m\.\n/;

const sha256 = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');

/** The seed text a worker received: the user message without Crew's envelope and budget line. */
export function seedBody(message: string): string {
  return message.replace(ENVELOPE, '').replace(BUDGET_LINE, '');
}

/**
 * Checks that the worker's received message carries exactly one of the acceptable deterministic
 * seeds (byte for byte, after removing Crew's envelope and the budget line). Returns its sha256.
 */
export function assertExactSeed(message: string, acceptable: readonly string[]): string {
  const body = seedBody(message);
  if (acceptable.includes(body)) return sha256(body);
  const ref = acceptable[0] ?? '';
  let at = 0;
  while (at < body.length && at < ref.length && body[at] === ref[at]) at++;
  throw new GenerationError('SEED_MISMATCH', 'The worker did not receive the exact deterministic seed; its input was changed after it was produced.', {
    receivedSha256: sha256(body),
    expectedSha256: acceptable.map(sha256),
    receivedChars: body.length,
    expectedChars: ref.length,
    firstDifferenceAt: at,
  });
}

export interface WorkerReply {
  slot: string;
  agent: string;
  project: string;
  reply: string;
  /** The user message this reply answers (the last one before it): the seed as the worker received it. */
  prompt: string;
}

/** The last assistant message of session `slot`, checked to come from `expectedAgent` in `root`. */
export function readWorkerReply(slotOrKey: string, expectedAgent: string, root: string, home = crewHome()): WorkerReply {
  const m = SLOT.exec(slotOrKey.trim());
  if (!m) throw new GenerationError('INVALID_SESSION', 'Expected a Crew session slot such as chat-12-1796105312.');
  const slot = m[1]!;
  const file = join(home, 'sessions', `dashboard_${slot}.jsonl`);
  if (!existsSync(file)) throw new GenerationError('SESSION_NOT_FOUND', `No Crew transcript for ${slot}.`);
  let rows: Record<string, unknown>[];
  try {
    rows = readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>);
  } catch {
    throw new GenerationError('SESSION_UNREADABLE', `The Crew transcript for ${slot} is not valid JSON lines.`);
  }
  const meta = rows.find((r) => r._type === 'metadata') ?? {};
  const agent = String(meta.agent ?? '');
  const project = String(meta.project ?? '');
  if (agent !== expectedAgent) throw new GenerationError('WRONG_WORKER_AGENT', `Session ${slot} ran agent "${agent}", not "${expectedAgent}".`);
  if (project !== root) throw new GenerationError('WRONG_WORKER_PROJECT', `Session ${slot} did not run in this workspace.`);
  const isReply = (r: Record<string, unknown>) => r.role === 'assistant' && typeof r.content === 'string' && (r.content as string).trim() !== '';
  let at = -1;
  for (let i = rows.length - 1; i >= 0 && at < 0; i--) if (isReply(rows[i]!)) at = i;
  if (at < 0) throw new GenerationError('NO_WORKER_REPLY', `Session ${slot} has no reply yet.`);
  let prompt = '';
  for (let i = at - 1; i >= 0; i--) {
    const r = rows[i]!;
    if (r.role === 'user' && typeof r.content === 'string') {
      prompt = r.content;
      break;
    }
  }
  return { slot, agent, project, reply: rows[at]!.content as string, prompt };
}
