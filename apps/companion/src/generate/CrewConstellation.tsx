import { useEffect, useState, type ReactNode } from 'react';
import { api } from '../api/client';
import type { AgentName, CostReport, JobStatus } from '../api/types';
import { ModelPreview } from '../ready/Previews';
import { Chip } from '../ui/components';
import { AlertIcon, CheckIcon, ClockIcon } from '../ui/icons';
import { CONDUCTOR, ROLE, SPECIALISTS, deriveAgentCards, isLive, type AgentCard } from './agentStatus';
import type { Connection } from './useJobEvents';
import { STAGES, STAGE_LABEL, normalizeStage, progressOf, type AgentView, type ArtifactView, type JobViewModel, type RequirementView } from './viewModel';
import '../ready/ready.css';
import './generate.css';
const AVATAR: Record<AgentName, string> = {
  'wonderpages-conductor': '/agents/kiro-conductor.png', 'storybook-analyst': '/agents/kiro-storybook-analyst.png',
  'scene-architect': '/agents/kiro-scene-architect.png', 'asset-generator': '/agents/kiro-asset-generator.png',
  'sound-designer': '/agents/kiro-sound-designer.png', 'character-persona-designer': '/agents/kiro-persona-designer.png',
};
/** Identity colours: each agent keeps one hue, distinct from the red/green state colours. */
const HUE: Record<AgentName, string> = {
  'wonderpages-conductor': '#d4381c', 'storybook-analyst': '#2f5ba8', 'scene-architect': '#6b3fa0',
  'asset-generator': '#b07a10', 'sound-designer': '#1f7a6b', 'character-persona-designer': '#b03a6f',
};
/** Solid card backgrounds per specialist. */
const BG: Record<AgentName, string> = {
  'wonderpages-conductor': '#D4381C', 'storybook-analyst': '#244B78', 'scene-architect': '#654878',
  'asset-generator': '#A87516', 'sound-designer': '#236E70', 'character-persona-designer': '#963C65',
};
const ARTIFACT_NOUN: Record<ArtifactView['kind'], string> = { model: '3D model', sound: 'Sound', narration: 'Narration', persona: 'Persona' };
const ARTIFACT_HUE: Record<ArtifactView['kind'], string> = { model: HUE['asset-generator'], sound: HUE['sound-designer'], narration: HUE['sound-designer'], persona: HUE['character-persona-designer'] };
const ARTIFACT_ICON: Record<ArtifactView['kind'], string> = {
  model: 'M12 3l8 4.5v9L12 21l-8-4.5v-9zM12 12l8-4.5M12 12v9M12 12L4 7.5',
  sound: 'M4 9v6h4l5 4V5L8 9zM16.5 8.5a5 5 0 0 1 0 7M19 6a8.5 8.5 0 0 1 0 12',
  narration: 'M4 9v6h4l5 4V5L8 9zM16.5 8.5a5 5 0 0 1 0 7M19 6a8.5 8.5 0 0 1 0 12',
  persona: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM8.5 10h.01M15.5 10h.01M8 14.5c1 1.5 2.4 2.2 4 2.2s3-.7 4-2.2',
};
const STATE_LABEL: Record<AgentCard['state'], string> = { queued: 'Queued', active: 'Active', done: 'Done', failed: 'Needs attention' };
// ---- stage rail ----------------------------------------------------------------------------------------
function StageRail({ current, done }: { current?: ReturnType<typeof normalizeStage>; done: boolean }) {
  const idx = current ? STAGES.indexOf(current) : -1;
  return (
    <ol className="cn-rail" aria-label="Stages">
      {STAGES.map((s, i) => {
        const st = done || i < idx ? 'done' : i === idx ? 'current' : 'todo';
        return <li key={s} className={`cn-stage ${st}`} aria-current={st === 'current' ? 'step' : undefined}>{st === 'done' ? <CheckIcon /> : <i className="cn-sdot" aria-hidden="true" />}{STAGE_LABEL[s]}</li>;
      })}
    </ol>
  );
}
// ---- crew map ------------------------------------------------------------------------------------------
/** Ring bound to the real overall progress the view model already computes. */
function ProgressRing({ value }: { value: number }) {
  const pct = Math.round(value * 100), C = 2 * Math.PI * 36;
  return (
    <div className="cn-ring" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label="Overall progress">
      <svg viewBox="0 0 84 84" aria-hidden="true">
        <circle cx="42" cy="42" r="36" className="cn-ring-track" />
        <circle cx="42" cy="42" r="36" className="cn-ring-bar" strokeDasharray={C} strokeDashoffset={C * (1 - value)} transform="rotate(-90 42 42)" />
      </svg>
      <b>{pct}%</b>
    </div>
  );
}
function Conductor({ card, progress, stageLabel, agentsDone, itemsDone, itemsTotal }: { card: AgentCard; progress: number; stageLabel: string; agentsDone: number; itemsDone: number; itemsTotal: number }) {
  const line = card.state === 'active' ? 'Coordinating the crew' : card.status;
  return (
    <div className={`cn-conductor ${card.state}`} aria-label={`Kiro Conductor: ${line}`}>
      <img className="cn-ghost" src={AVATAR[CONDUCTOR]} alt="" width={120} height={120} loading="eager" />
      <div className="cn-cond-text">
        <strong>Kiro Conductor</strong>
        <span>{line}</span>
        <ul className="cn-stats" aria-label="Run summary">
          <li>Stage: {stageLabel}</li>
          <li>Agents done: {agentsDone}/{SPECIALISTS.length}</li>
          <li>Items: {itemsDone}/{itemsTotal}</li>
        </ul>
      </div>
      <ProgressRing value={progress} />
    </div>
  );
}
function Chipstate({ card }: { card: AgentCard }) {
  const { state } = card;
  const notNeeded = card.status === 'Not needed';
  const label = notNeeded ? card.status : STATE_LABEL[state];
  return (
    <span className={`cn-chipstate ${state}`}>
      {state === 'done' && <span className="cn-ok" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M6 12.5l4 4 8-9" /></svg></span>}
      {state === 'active' && <i className="cn-spin" aria-hidden="true" />}
      {state === 'queued' && <ClockIcon />}
      {state === 'failed' && <AlertIcon />}
      {label}
    </span>
  );
}
interface Output { text: string; st: 'done' | 'working' | 'todo' }
const REQ_KIND_OF: Partial<Record<AgentName, RequirementView['kind'][]>> = { 'asset-generator': ['asset'], 'sound-designer': ['sound', 'narration'] };
/** What the agent has produced or is producing, from requirements (makers) or its work items (planners). */
function outputsOf(vm: JobViewModel, a: AgentName): Output[] {
  const kinds = REQ_KIND_OF[a];
  if (kinds) {
    const reqs = vm.requirementOrder.map((k) => vm.requirements[k]!).filter((r) => kinds.includes(r.kind));
    const rank = (r: RequirementView) => (r.status === 'succeeded' || r.status === 'skipped' ? 0 : r.status === 'submitting' || r.status === 'submitted' ? 1 : 2);
    return reqs.map((r) => ({ text: r.label, st: (['done', 'working', 'todo'] as const)[rank(r)]! })).sort((x, y) => ['done', 'working', 'todo'].indexOf(x.st) - ['done', 'working', 'todo'].indexOf(y.st));
  }
  const out: Output[] = vm.itemOrder.map((id) => vm.items[id]!).filter((it) => it.agent === a)
    .map((it) => ({ text: it.title, st: it.status === 'closed' || it.status === 'reported' ? 'done' : 'working' }));
  if (a === 'character-persona-designer') vm.artifacts.filter((x) => x.kind === 'persona').forEach((x) => out.push({ text: x.label, st: 'done' }));
  return out;
}
const secs = (ms: number) => (ms >= 60_000 ? `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s` : `${(ms / 1000).toFixed(1)}s`);
/** Run time from the real agent-started/agent-finished stamps; undefined unless both exist and differ. */
function durationOf(v: AgentView): string | undefined {
  if (!v.lastOut || !v.lastBack || v.lastBack.id < v.lastOut.id) return undefined;
  const ms = Date.parse(v.lastBack.ts) - Date.parse(v.lastOut.ts);
  return Number.isFinite(ms) && ms >= 50 ? secs(ms) : undefined;
}
function AgentNode({ card, vm }: { card: AgentCard; vm: JobViewModel }) {
  const { id, state } = card;
  const task = (card.task ?? card.role).replace(/^Latest: /, '');
  const notNeeded = card.status === 'Not needed';
  const outs = notNeeded ? [] : outputsOf(vm, id);
  const shown = outs.length > 3 ? [...outs.slice(0, 2), { text: `+${outs.length - 2} more`, st: 'more' as const }] : outs;
  const known = card.total > 0;
  const pct = known ? Math.min(100, Math.round((card.done / card.total) * 100)) : state === 'done' ? 100 : 0;
  const shimmer = !known && state === 'active';
  const foot = notNeeded ? 'Not needed' : state === 'done' ? (durationOf(vm.agents[id]) ?? 'Complete') : state === 'active' ? 'Working…' : state === 'failed' ? 'Stopped' : 'Waiting';
  return (
    <div className={`cn-node ${state}`} style={{ ['--c' as string]: BG[id] }} aria-label={`${ROLE[id]}: ${card.status}`}>
      <div className="cn-top">
        <img className="cn-ghost" src={AVATAR[id]} alt="" width={110} height={110} loading="eager" />
        <Chipstate card={card} />
      </div>
      <strong className="cn-name">{ROLE[id]}</strong>
      <p className="cn-task" title={task}>{task}</p>
      <div className="cn-prog">
        <span className={`cn-bar${shimmer ? ' shimmer' : ''}`} role="progressbar" aria-label={`${ROLE[id]} progress`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={shimmer ? undefined : pct}><i style={shimmer ? undefined : { width: `${pct}%` }} /></span>
        {known && <span className="cn-count">{card.done}/{card.total}</span>}
      </div>
      <ul className="cn-outs" aria-label="Outputs">
        {shown.length === 0 && <li className="none">{notNeeded ? 'Skipped for this story' : 'Nothing yet'}</li>}
        {shown.map((o, i) => (
          <li key={i} className={o.st}>
            {o.st === 'more' ? <span className="cn-oi" /> : <span className="cn-oi" aria-hidden="true">{o.st === 'done' ? <svg viewBox="0 0 24 24"><path d="M6 12.5l4 4 8-9" /></svg> : <i />}</span>}
            <span className="cn-ot" title={o.text}>{o.text}</span>
          </li>
        ))}
      </ul>
      <div className="cn-foot"><span className={`cn-dur ${state}`}>{foot}</span></div>
    </div>
  );
}
function CrewMap({ cards, progress, vm, stageLabel }: { cards: Record<AgentName, AgentCard>; progress: number; vm: JobViewModel; stageLabel: string }) {
  const states = SPECIALISTS.map((a) => cards[a].state);
  const stem = states.includes('active') ? 'active' : states.every((x) => x === 'done') ? 'done' : '';
  const agentsDone = states.filter((x) => x === 'done').length;
  const items = vm.itemOrder.map((id) => vm.items[id]!);
  const itemsDone = items.filter((it) => it.status === 'closed' || it.status === 'reported').length;
  return (
    <div className="cn-crew">
      <Conductor card={cards[CONDUCTOR]} progress={progress} stageLabel={stageLabel} agentsDone={agentsDone} itemsDone={itemsDone} itemsTotal={items.length} />
      <div className={`cn-stem ${stem}`} aria-hidden="true" />
      <ol className="cn-specs" aria-label="Crew agents">
        {SPECIALISTS.map((a) => <li key={a} className={`cn-spec ${cards[a].state}`} style={{ ['--c' as string]: BG[a] }}><AgentNode card={cards[a]} vm={vm} /></li>)}
      </ol>
    </div>
  );
}
// ---- panels --------------------------------------------------------------------------------------------
const REQ_TEXT: Record<RequirementView['status'], string> = {
  pending: 'Queued', reserved: 'Queued', submitting: 'Working', submitted: 'Working', succeeded: 'Ready', failed: 'Failed', ambiguous: 'Unsure', skipped: 'Skipped',
};
function costLine(r: RequirementView, report?: CostReport): string | undefined {
  if (r.reused || r.cached) return 'free (reused)';
  const c = report?.requirements.find((x) => x.key === r.key);
  if (!c) return undefined;
  if (c.status === 'procedural') return 'built in the headset (free)';
  if (c.estCredits) return `≈${c.estCredits} credits`;
  if (c.estChars) return `≈${c.estChars} characters`;
  return undefined;
}
function Requirements({ vm, report, actions }: { vm: JobViewModel; report?: CostReport; actions?: (r: RequirementView) => ReactNode }) {
  if (!vm.requirementOrder.length) return null;
  return (
    <ul className="cn-reqs" aria-label="Things being made">
      {vm.requirementOrder.map((k) => {
        const r = vm.requirements[k]!, cost = costLine(r, report);
        return (
          <li key={k} className={`cn-req ${r.status}`}>
            <span className="cn-req-dot" aria-hidden="true" />
            <span className="grow"><strong>{r.label}</strong> <span className="cn-sub">{r.kind}{r.role ? ` · ${r.role}` : ''}</span></span>
            {(r.reused || r.cached) ? <span className="cn-badge-txt reused">reused</span> : r.status === 'succeeded' ? <span className="cn-badge-txt new">new</span> : null}
            {cost && <span className="cn-sub">{cost}</span>}
            <span className="cn-status">{REQ_TEXT[r.status]}</span>
            {actions?.(r)}
          </li>
        );
      })}
    </ul>
  );
}

function Preview({ artifact, onClose }: { artifact: ArtifactView; onClose: () => void }) {
  const [url, setUrl] = useState<string>();
  const [err, setErr] = useState(false);
  const audio = artifact.kind === 'sound' || artifact.kind === 'narration';
  const model = artifact.kind === 'model';
  useEffect(() => {
    let live = true;
    if (!model) api.signPreview(artifact.previewPath).then((r) => live && setUrl(r.url)).catch(() => live && setErr(true));
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', key);
    return () => { live = false; window.removeEventListener('keydown', key); };
  }, [artifact.previewPath, model, onClose]);
  return (
    <div className="cn-modal-bg" onClick={onClose}>
      <div className="cn-modal" role="dialog" aria-modal="true" aria-label={`${ARTIFACT_NOUN[artifact.kind]}: ${artifact.label}`} onClick={(e) => e.stopPropagation()}>
        <h3>{artifact.label}</h3>
        <p className="cn-sub">{ARTIFACT_NOUN[artifact.kind]}</p>
        {model && <ModelPreview model={{ path: artifact.previewPath }} label={artifact.label} />}
        {err && <p>The preview couldn't be loaded.</p>}
        {!model && !err && !url && <p className="cn-sub">Loading…</p>}
        {url && audio && <audio controls src={url} autoPlay />}
        {url && !audio && <a className="btn btn-secondary" href={url} target="_blank" rel="noreferrer">Open file</a>}
        <button type="button" className="btn btn-ghost" onClick={onClose}>Close</button>
      </div>
    </div>
  );
}
function Artifacts({ items, onOpen }: { items: ArtifactView[]; onOpen: (a: ArtifactView) => void }) {
  if (!items.length) return null;
  return (
    <div className="cn-assets">
      <h2 className="cn-assets-h">Generated Assets</h2>
      <div className="cn-artifacts" aria-label="Finished pieces">
      {items.map((a) => (
        <button type="button" key={a.id} className="cn-artifact" style={{ ['--c' as string]: ARTIFACT_HUE[a.kind] }} onClick={() => onOpen(a)}>
          <span className="cn-art-ico"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={ARTIFACT_ICON[a.kind]} /></svg></span>
          <span className="cn-art-t"><b>{a.label}</b><small>{ARTIFACT_NOUN[a.kind]}</small></span>
        </button>
      ))}
      </div>
    </div>
  );
}
// ---- main ----------------------------------------------------------------------------------------------
export interface CrewVisualizationProps {
  vm: JobViewModel;
  connection: Connection;
  status: JobStatus;
  /** Latest stage from the polled snapshot, used only until the first stage event arrives. */
  snapshotStage?: string | null;
  report?: CostReport;
  /** The dev mock API is active: there is no real event stream. */
  mocked?: boolean;
  /** Per-requirement action buttons (retry/reconcile). */
  requirementActions?: (r: RequirementView) => ReactNode;
  /** Talk to the Story is on for this job; when off, the Persona Designer is shown as not needed. */
  personasOn?: boolean;
  /** Small status chips shown in the Generated Assets area (for example the cover state). */
  extra?: ReactNode;
}
export function CrewVisualization({ vm, connection, status, snapshotStage, report, mocked, requirementActions, personasOn = true, extra }: CrewVisualizationProps) {
  const [open, setOpen] = useState<ArtifactView>();
  const stage = vm.stage ?? normalizeStage(snapshotStage) ?? normalizeStage(status);
  const progress = progressOf(vm, stage);
  const cards = deriveAgentCards(vm, status, personasOn);
  const empty = vm.eventCount === 0;
  const problem = vm.requirementOrder.some((k) => ['failed', 'ambiguous'].includes(vm.requirements[k]!.status));
  const made = vm.requirementOrder.filter((k) => ['succeeded', 'skipped'].includes(vm.requirements[k]!.status)).length;
  const workingNow = SPECIALISTS.filter((a) => cards[a].state === 'active').length;
  return (
    <section className="cn-panel" aria-label="Live generation activity">
      <header className="cn-head">
        <div className="cn-title-row">
          <h1>Kiro Crew</h1>
          {isLive(status) && <span className="cn-pill" role="status">{connection === 'open' ? 'Live' : 'Reconnecting…'}</span>}
          {isLive(status) && <span className="cn-pill">{workingNow ? `${workingNow} agent${workingNow > 1 ? 's' : ''} working` : 'Coordinating'}</span>}
        </div>
        <p className="cn-subtitle">Our AI agent crew is turning your story into an interactive mixed reality experience.</p>
      </header>
      <div className="cn-board">
      <StageRail current={stage} done={status === 'ready'} />
      <CrewMap cards={cards} progress={progress} vm={vm} stageLabel={status === 'ready' ? 'Complete' : stage ? STAGE_LABEL[stage] : 'Starting'} />
      {empty && (
        <p className="cn-pill cn-empty">
          {mocked
            ? 'Demo data'
            : connection === 'reconnecting' ? 'Reconnecting…' : 'Connecting…'}
        </p>
      )}
      <Artifacts items={vm.artifacts} onOpen={setOpen} />
      {extra}
      </div>
      {(vm.requirementOrder.length > 0 || vm.log.length > 0) && (
        <details className="cn-more wp-panel" {...(problem ? { open: true } : {})}>
          <summary>Troubleshooting details{vm.requirementOrder.length > 0 && <Chip>{made}/{vm.requirementOrder.length} made</Chip>}</summary>
          <Requirements vm={vm} {...(report ? { report } : {})} {...(requirementActions ? { actions: requirementActions } : {})} />
          {vm.log.length > 0 && (
            <div className="cn-log">
              <h4>Activity log</h4>
              <ol>{[...vm.log].reverse().slice(0, 15).map((l) => <li key={l.id} className={l.tone}>{l.text}</li>)}</ol>
            </div>
          )}
        </details>
      )}
      {open && <Preview artifact={open} onClose={() => setOpen(undefined)} />}
    </section>
  );
}
