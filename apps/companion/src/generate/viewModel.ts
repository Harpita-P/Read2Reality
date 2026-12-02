// Pure reducer: real JobEvents (from the server's SSE stream) -> the view model the visualization draws.
// Nothing here reads a clock or invents state. Events with an id <= lastId are dropped (dedup and resume replay).
import type { AgentName, JobEvent, JobMode, JobStatus, RequirementEventStatus } from '../api/types';

export const AGENTS: AgentName[] = ['storybook-analyst', 'scene-architect', 'character-persona-designer', 'asset-generator', 'sound-designer'];
export const AGENT_LABEL: Record<AgentName, string> = {
  'wonderpages-conductor': 'Conductor',
  'storybook-analyst': 'Storybook Analyst',
  'scene-architect': 'Scene Architect',
  'character-persona-designer': 'Persona Designer',
  'asset-generator': 'Asset Generator',
  'sound-designer': 'Sound Designer',
};
/** The stage rail, in order. Server stage names (job statuses and Crew stages) are mapped onto it. */
export const STAGES = ['analysis', 'planning', 'discoveries', 'personas', 'generation', 'packaging'] as const;
export type Stage = (typeof STAGES)[number];
export const STAGE_LABEL: Record<Stage, string> = {
  analysis: 'Analysis', planning: 'Planning', discoveries: 'Discoveries', personas: 'Personas', generation: 'Generation', packaging: 'Packaging',
};
export function normalizeStage(s: string | undefined | null): Stage | undefined {
  if (!s) return undefined;
  if ((STAGES as readonly string[]).includes(s)) return s as Stage;
  if (s === 'generating') return 'generation';
  if (s === 'reading' || s === 'review') return undefined;
  return undefined;
}

export type AgentState = 'idle' | 'running' | 'done' | 'failed';
export interface Stamp { id: number; ts: string }
export interface AgentView {
  /** Open runs (agent-started minus agent-finished). */
  active: number;
  finished: number;
  lastOutcome?: 'done' | 'failed' | 'unknown';
  /** Latest delegation toward the agent (agent-started or item-created) and latest return (agent-finished). */
  lastOut?: Stamp;
  lastBack?: Stamp;
  lastArtifact?: string;
}
export interface ItemView { itemId: string; title: string; agent?: AgentName; status: 'open' | 'bound' | 'reported' | 'closed'; outcome?: 'done' | 'failed' | 'unknown' }
export interface RequirementView { key: string; kind: 'asset' | 'sound' | 'narration'; label: string; role?: string; status: RequirementEventStatus; cached: boolean; reused: boolean }
export interface ArtifactView { id: number; kind: 'model' | 'sound' | 'narration' | 'persona'; label: string; previewPath: string }
export interface CostView { meshyCredits: number; sounds: number; narrationCharacters: number; conversationCharacters: number; capMeshyCredits?: number }

export interface JobViewModel {
  lastId: number;
  eventCount: number;
  stage?: Stage;
  /** Raw latest stage name, when it is not one of the rail stages. */
  rawStage?: string;
  mode?: JobMode;
  status?: JobStatus;
  agents: Record<AgentName, AgentView>;
  items: Record<string, ItemView>;
  itemOrder: string[];
  requirements: Record<string, RequirementView>;
  requirementOrder: string[];
  artifacts: ArtifactView[];
  cost?: CostView;
  error?: { code: string; message: string };
  log: Array<{ id: number; ts: string; text: string; tone?: 'error' | 'good' }>;
}

const blankAgent = (): AgentView => ({ active: 0, finished: 0 });
export function initialViewModel(): JobViewModel {
  return {
    lastId: 0, eventCount: 0,
    agents: {
      'wonderpages-conductor': blankAgent(), 'storybook-analyst': blankAgent(), 'scene-architect': blankAgent(),
      'character-persona-designer': blankAgent(), 'asset-generator': blankAgent(), 'sound-designer': blankAgent(),
    },
    items: {}, itemOrder: [], requirements: {}, requirementOrder: [], artifacts: [], log: [],
  };
}

export function agentState(a: AgentView): AgentState {
  if (a.active > 0) return 'running';
  if (a.lastOutcome === 'failed') return 'failed';
  if (a.finished > 0) return 'done';
  return 'idle';
}
export function itemCounts(vm: JobViewModel, agent: AgentName): { total: number; closed: number } {
  let total = 0, closed = 0;
  for (const id of vm.itemOrder) {
    const it = vm.items[id]!;
    if (it.agent !== agent) continue;
    total++;
    if (it.status === 'closed' || it.status === 'reported') closed++;
  }
  return { total, closed };
}
const TERMINAL: RequirementEventStatus[] = ['succeeded', 'skipped'];
/** Overall progress from real counts only: finished stages plus the finished share of requirements during generation. */
export function progressOf(vm: JobViewModel, fallbackStage?: Stage): number {
  const stage = vm.stage ?? fallbackStage;
  if (vm.status === 'ready') return 1;
  if (!stage) return 0;
  const idx = STAGES.indexOf(stage);
  let frac = 0;
  if (stage === 'generation') {
    const reqs = vm.requirementOrder.map((k) => vm.requirements[k]!);
    if (reqs.length) frac = reqs.filter((r) => TERMINAL.includes(r.status)).length / reqs.length;
  }
  return Math.min(1, (idx + frac) / STAGES.length);
}

const LOG_MAX = 40;
const lbl = (a?: AgentName) => (a ? AGENT_LABEL[a] : 'An agent');
function logText(e: JobEvent, vm: JobViewModel): { text: string; tone?: 'error' | 'good' } | undefined {
  switch (e.type) {
    case 'stage-changed': return { text: `Stage: ${e.stage}` };
    case 'agent-started': return { text: `${lbl(e.agent)} started` };
    case 'agent-finished': return e.outcome === 'failed' ? { text: `${lbl(e.agent)} reported a problem`, tone: 'error' } : { text: `${lbl(e.agent)} finished`, tone: 'good' };
    case 'item-created': return { text: `Task created: ${e.title}` };
    case 'item-status': return e.status === 'closed' ? { text: `Task closed: ${vm.items[e.itemId]?.title ?? e.itemId}` } : undefined;
    case 'requirement-status': return { text: `${e.kind} ${e.label}: ${e.status}`, ...(e.status === 'failed' || e.status === 'ambiguous' ? { tone: 'error' as const } : e.status === 'succeeded' ? { tone: 'good' as const } : {}) };
    case 'artifact-ready': return { text: `Ready: ${e.kind} ${e.label}`, tone: 'good' };
    case 'cost-update': return undefined; // too chatty for the log; the meter shows it
    case 'error': return { text: e.message, tone: 'error' };
    case 'job-state': return { text: `Job ${e.status}` };
  }
}

export function reduceEvent(vm: JobViewModel, e: JobEvent): JobViewModel {
  if (e.id <= vm.lastId) return vm; // duplicate or replayed
  const next: JobViewModel = { ...vm, lastId: e.id, eventCount: vm.eventCount + 1, agents: { ...vm.agents } };
  const touch = (a: AgentName, f: (v: AgentView) => AgentView) => { next.agents[a] = f(next.agents[a]); };
  const stamp: Stamp = { id: e.id, ts: e.ts };
  const setItem = (id: string, f: (it: ItemView) => ItemView) => {
    const cur = next.items[id] ?? { itemId: id, title: id, status: 'open' as const };
    next.items = { ...next.items, [id]: f(cur) };
    if (!vm.items[id] && !next.itemOrder.includes(id)) next.itemOrder = [...next.itemOrder, id];
  };
  switch (e.type) {
    case 'stage-changed': {
      const s = normalizeStage(e.stage);
      if (s) { next.stage = s; delete next.rawStage; } else next.rawStage = e.stage;
      break;
    }
    case 'agent-started':
      touch(e.agent, (a) => ({ ...a, active: a.active + 1, lastOut: stamp }));
      if (e.itemId) setItem(e.itemId, (it) => ({ ...it, agent: it.agent ?? e.agent }));
      break;
    case 'agent-finished':
      touch(e.agent, (a) => ({ ...a, active: Math.max(0, a.active - 1), finished: a.finished + 1, lastOutcome: e.outcome, lastBack: stamp }));
      if (e.itemId) setItem(e.itemId, (it) => ({ ...it, agent: it.agent ?? e.agent }));
      break;
    case 'item-created':
      setItem(e.itemId, (it) => ({ ...it, title: e.title, ...(e.agent ? { agent: e.agent } : {}) }));
      if (e.agent) touch(e.agent, (a) => ({ ...a, lastOut: stamp }));
      break;
    case 'item-status':
      setItem(e.itemId, (it) => ({ ...it, status: e.status === 'bound' && it.status !== 'open' ? it.status : e.status, ...(e.outcome ? { outcome: e.outcome } : {}) }));
      break;
    case 'requirement-status': {
      const { key } = e;
      next.requirements = { ...next.requirements, [key]: { key, kind: e.kind, label: e.label, ...(e.role ? { role: e.role } : {}), status: e.status, cached: e.cached, reused: e.reused } };
      if (!vm.requirements[key]) next.requirementOrder = [...next.requirementOrder, key];
      break;
    }
    case 'artifact-ready': {
      next.artifacts = [...next.artifacts, { id: e.id, kind: e.kind, label: e.label, previewPath: e.previewPath }];
      const owner: AgentName = e.kind === 'model' ? 'asset-generator' : e.kind === 'persona' ? 'character-persona-designer' : 'sound-designer';
      touch(owner, (a) => ({ ...a, lastArtifact: e.label }));
      break;
    }
    case 'cost-update': {
      const { meshyCredits, sounds, narrationCharacters, conversationCharacters, capMeshyCredits } = e;
      next.cost = { meshyCredits, sounds, narrationCharacters, conversationCharacters, ...(capMeshyCredits !== undefined ? { capMeshyCredits } : {}) };
      break;
    }
    case 'error': next.error = { code: e.code, message: e.message }; break;
    case 'job-state': {
      next.status = e.status; next.mode = e.mode; // the stage itself comes from stage-changed (the server emits one per job status)
      break;
    }
  }
  const l = logText(e, next);
  if (l) next.log = [...vm.log, { id: e.id, ts: e.ts, ...l }].slice(-LOG_MAX);
  return next;
}
export const reduceEvents = (events: JobEvent[], from: JobViewModel = initialViewModel()): JobViewModel => events.reduce(reduceEvent, from);
