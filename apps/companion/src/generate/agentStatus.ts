// Pure mapping from real job data (events folded into the view model, job mode/status) to the six agent cards.
// Nothing here reads a clock or invents activity: with no events every specialist is "queued".
import type { AgentName, JobMode, JobStatus } from '../api/types';
import { STAGES, agentState, itemCounts, type JobViewModel, type RequirementView, type Stage } from './viewModel';
export type CardState = 'queued' | 'active' | 'done' | 'failed';
export interface AgentCard { id: AgentName; state: CardState; role: string; status: string; task?: string; done: number; total: number }
export const CONDUCTOR: AgentName = 'wonderpages-conductor';
export const ROLE: Record<AgentName, string> = {
  'wonderpages-conductor': 'Conductor',
  'storybook-analyst': 'Storybook Analyst',
  'scene-architect': 'Scene Architect',
  'asset-generator': 'Asset Generator',
  'sound-designer': 'Sound Designer',
  'character-persona-designer': 'Persona Designer',
};
const DUTY: Record<AgentName, string> = {
  'wonderpages-conductor': 'Coordinates the crew',
  'storybook-analyst': 'Reads the story',
  'scene-architect': 'Plans scenes and activities',
  'asset-generator': 'Makes 3D models',
  'sound-designer': 'Makes sounds and voices',
  'character-persona-designer': 'Gives characters a voice',
};
/** Display order of the five specialists. */
export const SPECIALISTS: AgentName[] = ['storybook-analyst', 'scene-architect', 'asset-generator', 'sound-designer', 'character-persona-designer'];
/** Direct mode has no agent events; the server's real stage says which role's step is running. */
const DIRECT_STAGES: Partial<Record<AgentName, [Stage, Stage]>> = {
  'storybook-analyst': ['analysis', 'analysis'],
  'scene-architect': ['planning', 'discoveries'],
  'character-persona-designer': ['personas', 'personas'],
};
const REQ_KINDS: Partial<Record<AgentName, RequirementView['kind'][]>> = { 'asset-generator': ['asset'], 'sound-designer': ['sound', 'narration'] };
const WORKING: RequirementView['status'][] = ['submitting', 'submitted'];
const FINISHED: RequirementView['status'][] = ['succeeded', 'skipped'];
const LIVE: JobStatus[] = ['planning', 'generating', 'packaging'];
export const isLive = (s: JobStatus): boolean => LIVE.includes(s);
function reqsOf(vm: JobViewModel, a: AgentName): RequirementView[] {
  const kinds = REQ_KINDS[a];
  return kinds ? vm.requirementOrder.map((k) => vm.requirements[k]!).filter((r) => kinds.includes(r.kind)) : [];
}
export function deriveAgentCards(vm: JobViewModel, mode: JobMode, status: JobStatus, stage?: Stage, personasOn = true): Record<AgentName, AgentCard> {
  const direct = mode === 'direct';
  const live = isLive(status);
  const out = {} as Record<AgentName, AgentCard>;
  for (const a of SPECIALISTS) {
    const reqs = reqsOf(vm, a);
    const working = reqs.filter((r) => WORKING.includes(r.status));
    const bad = reqs.filter((r) => r.status === 'failed' || r.status === 'ambiguous');
    const fin = reqs.filter((r) => FINISHED.includes(r.status)).length;
    const items = itemCounts(vm, a);
    const openItem = vm.itemOrder.map((id) => vm.items[id]!).find((it) => it.agent === a && it.status !== 'closed' && it.status !== 'reported');
    let state: CardState = 'queued';
    const range = DIRECT_STAGES[a];
    if (direct && range) {
      const idx = stage ? STAGES.indexOf(stage) : -1;
      if (idx > STAGES.indexOf(range[1])) state = 'done';
      else if (idx >= STAGES.indexOf(range[0])) state = status === 'failed' ? 'failed' : live ? 'active' : 'queued';
    } else {
      const base = direct ? 'idle' : agentState(vm.agents[a]);
      if (base === 'running' || working.length) state = 'active';
      else if (base === 'failed' || bad.length) state = 'failed';
      else if (base === 'done' || (reqs.length > 0 && fin === reqs.length)) state = 'done';
    }
    if (state === 'queued' && status === 'ready') state = 'done';
    const total = reqs.length || items.total, done = reqs.length ? fin : items.closed;
    const task = working[0] ? `Making ${working[0].label}${working.length > 1 ? ` +${working.length - 1}` : ''}` : openItem?.title;
    const text = { queued: 'Waiting', active: 'Working', done: 'Finished', failed: 'Needs attention' }[state];
    out[a] = { id: a, state, role: DUTY[a], status: text, ...(state === 'active' && task ? { task } : state === 'done' && vm.agents[a].lastArtifact ? { task: `Latest: ${vm.agents[a].lastArtifact}` } : {}), done, total };
  }
  // Talk to the Story is off and the persona agent never ran: its stage passing is not work done.
  const P: AgentName = 'character-persona-designer';
  if (!personasOn && vm.agents[P].active === 0 && vm.agents[P].finished === 0) out[P] = { ...out[P], state: 'queued', status: 'Not needed', done: 0, total: 0 };
  const conductor: CardState = status === 'ready' ? 'done' : status === 'failed' ? 'failed' : live ? 'active' : 'queued';
  out[CONDUCTOR] = {
    id: CONDUCTOR, state: conductor, done: 0, total: 0,
    role: direct ? 'Direct mode: steps run in order, no Crew agents' : DUTY[CONDUCTOR],
    status: status === 'awaiting-approval' ? 'Waiting for your approval' : { queued: 'Waiting', active: direct ? 'Running the steps' : 'Coordinating', done: 'All done', failed: 'Stopped' }[conductor],
  };
  return out;
}
