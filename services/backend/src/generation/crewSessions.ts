// Reads a Crew worker's reply from its session transcript, so a long JSON answer reaches our
// validators byte for byte instead of being re-typed by the conductor model.
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { GenerationError } from './paths';

const SLOT = /^(?:dashboard_)?(chat-\d+-\d+)$/;

export function crewHome(): string {
  return process.env.KIROCREW_HOME || join(homedir(), '.kiro', 'crew');
}

export interface WorkerReply {
  slot: string;
  agent: string;
  project: string;
  reply: string;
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
  const replies = rows.filter((r) => r.role === 'assistant' && typeof r.content === 'string' && (r.content as string).trim() !== '');
  const last = replies.at(-1);
  if (!last) throw new GenerationError('NO_WORKER_REPLY', `Session ${slot} has no reply yet.`);
  return { slot, agent, project, reply: last.content as string };
}
