// EventNormalizer: turns real file changes into JobEvents (packages/shared/src/jobs.ts).
//
// HONESTY RULE: every event is derived from a file that actually changed on disk, nothing is synthesized.
//   - crew-ledger:       ~/.kiro/crew/work-ledger/<goal>/{conductor.json, items/*.jsonl}  (create, bind, report, verdict, close)
//   - crew-transcript:   ~/.kiro/crew/sessions/dashboard_<slot>.jsonl, read ONLY for the worker's agent name and for
//                        completion (session closed, or an idle assistant reply for agents that never call work_report).
//                        Prompt and response text is never read into an event; session ids never leave this module.
//   - generation-ledger: .generation/<book>/ledger.json and results/*.json (requirements, artifacts, cost, errors)
//   - job:               the job state file (status, phase, mode, error)
// In Direct mode no Crew source is read, so there are no agent events at all (they would be invented).
// Events are keyed by a stable dedupe key, so replays after a restart or a Last-Event-ID resume never duplicate.
import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, statSync } from 'node:fs';
import { basename, extname, join } from 'node:path';
import type { AgentName, JobActivity, LedgerEntry, NewJobEvent, RequirementEventStatus } from '@wonderpages/shared';
import { crewHome } from '../generation/crewSessions';
import { totals } from '../generation/ledger';
import { requirementId } from '../generation/requirements';
import { readRunConfig } from '../generation/runConfig';
import { bookPaths } from '../generation/paths';
import type { JobState } from '../jobs/types';
import type { JobEventStore } from './store';

export const AGENTS: readonly AgentName[] = ['wonderpages-conductor', 'storybook-analyst', 'scene-architect', 'character-persona-designer', 'asset-generator', 'sound-designer'];
/** These workers never call work_report, so an idle assistant reply in their transcript is their completion. */
const SILENT_AGENTS: readonly AgentName[] = ['storybook-analyst', 'scene-architect', 'character-persona-designer'];
const GOAL_SLACK_MS = 10_000;

/** Removes absolute paths and collapses whitespace, so a message can never leak a filesystem path. */
export function safeText(s: string, max = 200): string {
  return s
    .replace(/(?:[A-Za-z]:)?(?:\/[\w.@~+-]+){2,}\/?/g, '[path]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}
const safeTitle = (s: string): string => s.replace(/[^A-Za-z0-9 ._:-]/g, '').slice(0, 60);

export function agentFromTitle(title: string): AgentName | undefined {
  const t = title.toLowerCase();
  if (t === 'analysis' || t === 'discovery-analysis') return 'storybook-analyst';
  if (t === 'planning' || t === 'discovery-plan') return 'scene-architect';
  if (t === 'personas') return 'character-persona-designer';
  if (t.startsWith('asset ')) return 'asset-generator';
  if (t.startsWith('sound ') || t.startsWith('narration ')) return 'sound-designer';
  return undefined;
}
function stageFromTitle(title: string): string | undefined {
  const t = title.toLowerCase();
  if (t === 'analysis') return 'analysis';
  if (t === 'planning') return 'planning';
  if (t === 'discovery-analysis' || t === 'discovery-plan') return 'discoveries';
  if (t === 'personas') return 'personas';
  if (/^(asset|sound|narration) /.test(t)) return 'generation';
  return undefined;
}

const readJson = <T>(file: string): T | undefined => {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T;
  } catch {
    return undefined;
  }
};
const stamp = (file: string): string | undefined => {
  try {
    const s = statSync(file);
    return `${s.mtimeMs}:${s.size}`;
  } catch {
    return undefined;
  }
};

function readHead(file: string, max = 262_144): string | undefined {
  let fd: number | undefined;
  try {
    fd = openSync(file, 'r');
    const buf = Buffer.alloc(max);
    const n = readSync(fd, buf, 0, max, 0);
    const text = buf.subarray(0, n).toString('utf8');
    const i = text.indexOf('\n');
    return i < 0 ? (n < max ? text : undefined) : text.slice(0, i);
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}
function readTailLines(file: string, max = 262_144): string[] {
  let fd: number | undefined;
  try {
    const size = statSync(file).size;
    const start = Math.max(0, size - max);
    fd = openSync(file, 'r');
    const buf = Buffer.alloc(size - start);
    readSync(fd, buf, 0, buf.length, start);
    const lines = buf.toString('utf8').split('\n');
    if (start > 0) lines.shift(); // a partial first line
    return lines.filter(Boolean);
  } catch {
    return [];
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

interface ItemState {
  goal: string;
  itemId: string;
  title: string;
  agent?: AgentName;
  slot?: string;
  outcome?: 'done' | 'failed' | 'unknown';
  bound: boolean;
  /** The item was closed in the Crew ledger. */
  finished: boolean;
  /** The worker is done (item closed, or its transcript shows completion). */
  agentDone?: boolean;
}
interface CrewLine {
  id: string;
  ts: string;
  item_id: string;
  kind: string;
  status: string | null;
  text: string;
}
interface Goal {
  dir: string;
  name: string;
  score: number;
  createdMs: number;
}

export interface NormalizerOptions {
  root: string;
  store: JobEventStore;
  /** Crew home (default: KIROCREW_HOME or ~/.kiro/crew). Injectable for tests. */
  crewHome?: string;
  now?: () => Date;
}

export class EventNormalizer {
  private home: string;
  private conductorCache = new Map<string, { stamp: string; goal?: string; createdMs: number }>();
  private items = new Map<string, ItemState>();
  private transcriptCache = new Map<string, { stamp: string; agent?: AgentName; closed: boolean; idleReply: boolean }>();
  private ledgerStamp?: string;
  private resultStamps = new Map<string, string>();
  private lastCost = '';
  private reqStatus = new Map<string, string>();
  private crewStage: string | null = null;
  private stage: string | null = null;
  private ledgerErrors = new Map<string, string>();

  constructor(private o: NormalizerOptions) {
    this.home = o.crewHome ?? crewHome();
  }

  private emit(ev: NewJobEvent, key: string): void {
    this.o.store.append(ev, key);
  }
  private nowIso = (): string => (this.o.now ?? (() => new Date()))().toISOString();

  /** One pass over every source for this job. Cheap when nothing changed (stat only). */
  tick(job: JobState): void {
    this.fromJob(job);
    if (job.mode === 'crew') this.fromCrew(job);
    this.fromGenerationLedger(job);
  }

  activity(): JobActivity {
    const open = [...this.items.values()].filter((i) => i.bound && !i.agentDone && i.agent);
    const reqs = [...this.reqStatus.values()];
    return {
      stage: this.stage,
      activeAgents: [...new Set(open.map((i) => i.agent!))],
      itemsTotal: this.items.size,
      itemsClosed: [...this.items.values()].filter((i) => i.finished).length,
      requirementsDone: reqs.filter((s) => s === 'succeeded' || s === 'skipped' || s === 'failed' || s === 'ambiguous').length,
      requirementsTotal: reqs.length,
      lastEventId: this.o.store.lastId,
    };
  }

  // ------------------------------------------------------------------------------------------ job state file
  private fromJob(job: JobState): void {
    const k = `${job.status}:${job.phase}:${job.mode}:${job.startedAt ?? ''}`;
    this.stage = job.status;
    this.emit({ type: 'stage-changed', stage: job.status, source: 'job', ts: job.updatedAt }, `stj:${k}`);
    this.emit({ type: 'job-state', status: job.status, phase: job.phase, mode: job.mode, source: 'job', ts: job.updatedAt }, `js:${k}`);
    if (job.error) this.emit({ type: 'error', code: safeText(job.error.code, 60), message: safeText(job.error.message), source: 'job', ts: job.updatedAt }, `je:${job.error.code}:${k}`);
  }

  // ------------------------------------------------------------------------------------------ Crew sources
  /** Picks the Crew goal of this job: exact phase phrase beats a looser id match; then the newest after the run start. */
  private matchGoal(job: JobState): Goal | undefined {
    const base = join(this.home, 'work-ledger');
    let names: string[];
    try {
      names = readdirSync(base, { withFileTypes: true }).filter((d) => d.isDirectory() && d.name !== 'bindings').map((d) => d.name);
    } catch {
      return undefined; // the Crew home or its work ledger does not exist yet
    }
    const verb = job.phase === 'plan' ? 'Plan' : 'Generate';
    const other = job.phase === 'plan' ? 'Generate' : 'Plan';
    const ref = `${job.bookId}/${job.pageId}`;
    const exact = `${verb} the WonderPages experience for ${ref}`;
    const otherPhrase = `${other} the WonderPages experience for ${ref}`;
    const since = (Date.parse(job.startedAt ?? '') || 0) - GOAL_SLACK_MS;
    let best: Goal | undefined;
    for (const name of names) {
      const file = join(base, name, 'conductor.json');
      const st = stamp(file);
      if (!st) continue;
      let c = this.conductorCache.get(file);
      if (!c || c.stamp !== st) {
        const j = readJson<{ goal?: unknown; created_at?: unknown }>(file);
        c = { stamp: st, ...(typeof j?.goal === 'string' ? { goal: j.goal } : {}), createdMs: Date.parse(String(j?.created_at ?? '')) || 0 };
        this.conductorCache.set(file, c);
      }
      if (!c.goal || c.createdMs < since) continue;
      const score = c.goal.includes(exact) ? 3 : c.goal.includes(job.bookId) && c.goal.includes(job.pageId) && !c.goal.includes(otherPhrase) ? 1 : 0;
      if (score === 0) continue;
      if (!best || score > best.score || (score === best.score && c.createdMs > best.createdMs)) best = { dir: join(base, name), name, score, createdMs: c.createdMs };
    }
    return best;
  }

  private transcript(slot: string): { agent?: AgentName; closed: boolean; idleReply: boolean } {
    const file = join(this.home, 'sessions', `dashboard_${slot}.jsonl`);
    const st = stamp(file);
    if (!st) return { closed: false, idleReply: false };
    const cached = this.transcriptCache.get(file);
    if (cached && cached.stamp === st) return cached;
    let agent: AgentName | undefined;
    let closed = false;
    const head = readHead(file);
    if (head) {
      try {
        const m = JSON.parse(head) as { _type?: string; agent?: unknown; closed?: unknown };
        if (m._type === 'metadata') {
          if (typeof m.agent === 'string' && (AGENTS as readonly string[]).includes(m.agent)) agent = m.agent as AgentName;
          closed = m.closed === true;
        }
      } catch {
        /* metadata too large or torn: fall back to the title mapping */
      }
    }
    // Idle reply: the last row is a non-empty assistant message (only the role and emptiness are looked at).
    let idleReply = false;
    const tail = readTailLines(file);
    for (let i = tail.length - 1; i >= 0; i--) {
      try {
        const r = JSON.parse(tail[i]!) as { role?: unknown; content?: unknown };
        idleReply = r.role === 'assistant' && typeof r.content === 'string' && r.content.trim() !== '';
        break;
      } catch {
        continue;
      }
    }
    const out = { stamp: st, ...(agent ? { agent } : {}), closed, idleReply };
    this.transcriptCache.set(file, out);
    return out;
  }

  private fromCrew(job: JobState): void {
    const goal = this.matchGoal(job);
    if (!goal) return;
    const itemsDir = join(goal.dir, 'items');
    let files: string[];
    try {
      files = readdirSync(itemsDir).filter((f) => f.endsWith('.jsonl')).sort();
    } catch {
      return;
    }
    const lines: Array<CrewLine & { order: number }> = [];
    let order = 0;
    for (const f of files) {
      const text = (() => {
        try {
          return readFileSync(join(itemsDir, f), 'utf8');
        } catch {
          return '';
        }
      })();
      for (const l of text.split('\n')) {
        if (!l) continue;
        try {
          const j = JSON.parse(l) as CrewLine;
          if (typeof j.id === 'string' && typeof j.item_id === 'string' && typeof j.kind === 'string') lines.push({ ...j, order: order++ });
        } catch {
          /* torn line while being written: picked up on the next tick */
        }
      }
    }
    lines.sort((a, b) => Date.parse(a.ts) - Date.parse(b.ts) || a.order - b.order);
    const g = goal.name;
    for (const l of lines) {
      const ik = `${g}:${l.item_id}`;
      let it = this.items.get(ik);
      if (l.kind === 'create') {
        const title = safeTitle(l.text ?? '');
        it ??= { goal: g, itemId: l.item_id, title, bound: false, finished: false };
        it.title = title;
        this.items.set(ik, it);
        const agent = agentFromTitle(title);
        if (agent) it.agent = agent;
        const stage = stageFromTitle(title);
        if (stage && stage !== this.crewStage) {
          this.crewStage = stage;
          this.stage = stage;
          this.emit({ type: 'stage-changed', stage, source: 'crew-ledger', ts: l.ts }, `stc:${g}:${stage}`);
        }
        this.emit({ type: 'item-created', itemId: l.item_id, title, ...(agent ? { agent } : {}), source: 'crew-ledger', ts: l.ts }, `ci:${g}:${l.id}`);
        continue;
      }
      if (!it) continue; // lines of an item whose create line is not readable yet
      if (l.kind === 'bind') {
        const slot = /^(chat-\d+-\d+)/.exec(l.text ?? '')?.[1];
        if (slot) it.slot = slot;
        const fromTranscript = slot ? this.transcript(slot).agent : undefined;
        if (fromTranscript) it.agent = fromTranscript;
        it.bound = true;
        this.emit({ type: 'item-status', itemId: l.item_id, status: 'bound', source: 'crew-ledger', ts: l.ts }, `cb:${g}:${l.id}`);
        if (it.agent) this.emit({ type: 'agent-started', agent: it.agent, itemId: l.item_id, source: 'crew-ledger', ts: l.ts }, `as:${g}:${l.item_id}`);
      } else if (l.kind === 'report') {
        const outcome = l.status === 'done' ? 'done' : l.status === 'failed' || l.status === 'blocked' ? 'failed' : 'unknown';
        it.outcome = outcome;
        this.emit({ type: 'item-status', itemId: l.item_id, status: 'reported', outcome, source: 'crew-ledger', ts: l.ts }, `cr:${g}:${l.id}`);
      } else if (l.kind === 'verdict') {
        it.outcome = (l.text ?? '').trim().toLowerCase() === 'pass' ? 'done' : 'failed';
      } else if (l.kind === 'close') {
        it.finished = true;
        it.agentDone = true;
        const outcome = it.outcome ?? (/accept/i.test(l.text ?? '') ? 'done' : 'unknown');
        this.emit({ type: 'item-status', itemId: l.item_id, status: 'closed', outcome, source: 'crew-ledger', ts: l.ts }, `cc:${g}:${l.id}`);
        if (it.agent) this.emit({ type: 'agent-finished', agent: it.agent, itemId: l.item_id, outcome, source: 'crew-ledger', ts: l.ts }, `af:${g}:${l.item_id}`);
      }
    }
    // Completion seen only in the worker transcript: a closed session, or an idle reply of an agent that never reports.
    for (const it of this.items.values()) {
      if (it.goal !== g || !it.bound || it.agentDone || !it.slot || !it.agent) continue;
      const t = this.transcript(it.slot);
      if (t.closed || (t.idleReply && SILENT_AGENTS.includes(it.agent))) {
        it.agentDone = true;
        this.emit({ type: 'agent-finished', agent: it.agent, itemId: it.itemId, outcome: it.outcome ?? 'unknown', source: 'crew-transcript', ts: this.nowIso() }, `af:${g}:${it.itemId}`);
      }
    }
  }

  // ------------------------------------------------------------------------------------------ generation ledger
  private fromGenerationLedger(job: JobState): void {
    const paths = bookPaths(this.o.root, job.bookId);
    const st = stamp(paths.ledger);
    if (st && st !== this.ledgerStamp) {
      const ledger = readJson<{ entries?: Record<string, LedgerEntry> }>(paths.ledger);
      if (ledger?.entries) {
        this.ledgerStamp = st;
        const runStart = Date.parse(job.startedAt ?? '') || 0;
        for (const e of Object.values(ledger.entries)) {
          if (!e.pageIds?.includes(job.pageId)) continue;
          const label = requirementId(e.inputs);
          const role = e.inputs.kind === 'narration' && e.inputs.role ? e.inputs.role : undefined;
          const succeeded = e.status === 'succeeded';
          const reused = succeeded && Date.parse(e.updatedAt) < runStart;
          this.reqStatus.set(e.key, e.status);
          this.emit(
            { type: 'requirement-status', key: e.key, kind: e.kind, label, ...(role ? { role } : {}), status: e.status as RequirementEventStatus, cached: succeeded && !!e.file, reused, source: 'generation-ledger', ts: e.updatedAt },
            `rs:${e.key}:${e.status}:${e.attempts}`,
          );
          if (succeeded && e.file) {
            const sub = e.kind === 'asset' ? 'assets' : e.kind === 'sound' ? 'sounds' : 'narration';
            const name = basename(e.file.path);
            if (/^[A-Za-z0-9._-]+$/.test(name) && ['.glb', '.mp3'].includes(extname(name).toLowerCase())) {
              this.emit(
                { type: 'artifact-ready', kind: e.kind === 'asset' ? 'model' : e.kind === 'sound' ? 'sound' : 'narration', label, previewPath: `cache/${job.bookId}/${sub}/${name}`, source: 'generation-ledger', ts: e.updatedAt },
                `ar:${e.key}:${e.file.sha256}`,
              );
            }
          }
          if (e.status === 'failed' || e.status === 'ambiguous' || e.status === 'skipped') {
            if (e.lastError) this.ledgerErrors.set(e.key, e.lastError.code);
            if (e.lastError) this.emit({ type: 'error', code: safeText(e.lastError.code, 60), message: safeText(e.lastError.message), source: 'generation-ledger', ts: e.updatedAt }, `le:${e.key}:${e.status}:${e.attempts}`);
          }
        }
        const t = totals(ledger as never);
        const cost = `${t.meshySpent}:${t.soundsSpent}:${t.narrationSpent}:${t.conversationSpent}`;
        if (cost !== this.lastCost) {
          this.lastCost = cost;
          let cap: number | undefined;
          try {
            cap = readRunConfig(paths, job.bookId).budget.maxMeshyCredits;
          } catch {
            /* no run.json yet */
          }
          this.emit(
            { type: 'cost-update', meshyCredits: t.meshySpent, sounds: t.soundsSpent, narrationCharacters: t.narrationSpent, conversationCharacters: t.conversationSpent, ...(cap !== undefined ? { capMeshyCredits: cap } : {}), source: 'generation-ledger', ts: this.nowIso() },
            `cu:${cost}`,
          );
        }
      }
    }
    this.fromResults(job, paths.results);
  }

  /** Step result files add error events for terminal failures of this page's requirements. */
  private fromResults(job: JobState, dir: string): void {
    if (!existsSync(dir)) return;
    const runStart = Date.parse(job.startedAt ?? '') || 0;
    let files: string[];
    try {
      files = readdirSync(dir).filter((f) => f.endsWith('.json'));
    } catch {
      return;
    }
    for (const f of files) {
      const file = join(dir, f);
      const st = stamp(file);
      if (!st || this.resultStamps.get(file) === st) continue;
      this.resultStamps.set(file, st);
      const r = readJson<{ key?: string; status?: string; code?: string; message?: string; updatedAt?: string }>(file);
      if (!r || typeof r.key !== 'string' || !this.reqStatus.has(r.key)) continue;
      if (!(r.status === 'failed' || r.status === 'skipped' || r.status === 'ambiguous') || !r.code || this.ledgerErrors.get(r.key) === r.code) continue;
      const at = Date.parse(r.updatedAt ?? '');
      if (!(at >= runStart)) continue;
      this.emit({ type: 'error', code: safeText(r.code, 60), message: safeText(r.message ?? ''), source: 'generation-ledger', ts: r.updatedAt! }, `re:${r.key}:${r.status}:${r.updatedAt}`);
    }
  }
}
