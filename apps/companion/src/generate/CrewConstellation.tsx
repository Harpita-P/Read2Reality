import { useEffect, useState, type ReactNode } from 'react';
import { api } from '../api/client';
import type { AgentName, CostReport, JobMode, JobStatus } from '../api/types';
import { ModelPreview } from '../ready/Previews';
import { Chip } from '../ui/components';
import { CONDUCTOR, ROLE, SPECIALISTS, deriveAgentCards, isLive, type AgentCard } from './agentStatus';
import type { Connection } from './useJobEvents';
import { STAGES, STAGE_LABEL, normalizeStage, progressOf, type ArtifactView, type JobViewModel, type RequirementView } from './viewModel';
import '../ready/ready.css';
import './generate.css';
const AVATAR: Record<AgentName, string> = {
  'wonderpages-conductor': '/agents/kiro-conductor.png', 'storybook-analyst': '/agents/kiro-storybook-analyst.png',
  'scene-architect': '/agents/kiro-scene-architect.png', 'asset-generator': '/agents/kiro-asset-generator.png',
  'sound-designer': '/agents/kiro-sound-designer.png', 'character-persona-designer': '/agents/kiro-persona-designer.png',
};
/** Identity colours: each agent keeps one hue, distinct from the red/green state colours. */
const HUE: Record<AgentName, string> = {
  'wonderpages-conductor': '#d4381c', 'storybook-analyst': '#3b6fd4', 'scene-architect': '#7b5ea7',
  'asset-generator': '#d99a00', 'sound-designer': '#2f8f6b', 'character-persona-designer': '#c2549b',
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
        return <li key={s} className={`cn-stage ${st}`} aria-current={st === 'current' ? 'step' : undefined}><span className="cn-stage-dot" />{STAGE_LABEL[s]}</li>;
      })}
    </ol>
  );
}
// ---- crew map ------------------------------------------------------------------------------------------
function AgentNode({ card, label }: { card: AgentCard; label?: string }) {
  const { id, state } = card;
  return (
    <div className={`cn-node ${state}${id === CONDUCTOR ? ' lead' : ''}`} style={{ ['--c' as string]: HUE[id] }} aria-label={`${label ?? ROLE[id]}: ${card.status}`}>
      <div className="cn-avatar">
        <img src={AVATAR[id]} alt="" width={64} height={64} loading="eager" />
        {state === 'done' && <span className="cn-badge ok" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M5 12l5 5 9-10" /></svg></span>}
        {state === 'failed' && <span className="cn-badge bad" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M12 7v6M12 17h.01" /></svg></span>}
      </div>
      <div className="cn-meta">
        <strong className="cn-name">{label ?? ROLE[id]}</strong>
        <span className="cn-duty">{card.role}</span>
        <span className={`cn-state ${state}`}>{state === 'active' && <i className="cn-live-dot" aria-hidden="true" />}{id === CONDUCTOR || card.status === 'Not needed' ? card.status : STATE_LABEL[state]}</span>
        {card.task && <span className="cn-task" title={card.task}>{card.task}</span>}
        {card.total > 0 && <span className="cn-count">{card.done}/{card.total} done</span>}
      </div>
    </div>
  );
}
function CrewMap({ cards, direct }: { cards: Record<AgentName, AgentCard>; direct: boolean }) {
  return (
    <div className="cn-crew">
      <div className="cn-lead"><AgentNode card={cards[CONDUCTOR]} label={direct ? 'Direct mode' : 'Conductor'} /></div>
      <svg className="cn-lines" viewBox="0 0 1000 100" preserveAspectRatio="none" aria-hidden="true">
        {SPECIALISTS.map((a, i) => (
          <line key={a} className={`cn-line ${cards[a].state}`} style={{ ['--c' as string]: HUE[a] }} x1="500" y1="0" x2={100 + i * 200} y2="100" />
        ))}
      </svg>
      <ol className="cn-specs" aria-label="Crew agents">
        {SPECIALISTS.map((a) => <li key={a} className={`cn-spec ${cards[a].state}`}><AgentNode card={cards[a]} /></li>)}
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
    <div className="cn-artifacts" aria-label="Finished pieces">
      {items.map((a) => (
        <button type="button" key={a.id} className="cn-artifact" style={{ ['--c' as string]: ARTIFACT_HUE[a.kind] }} onClick={() => onOpen(a)}>
          <span className="cn-art-ico"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={ARTIFACT_ICON[a.kind]} /></svg></span>
          <span className="cn-art-t"><b>{a.label}</b><small>{ARTIFACT_NOUN[a.kind]}</small></span>
        </button>
      ))}
    </div>
  );
}
// ---- main ----------------------------------------------------------------------------------------------
export interface CrewVisualizationProps {
  vm: JobViewModel;
  connection: Connection;
  mode: JobMode;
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
}
export function CrewVisualization({ vm, connection, mode, status, snapshotStage, report, mocked, requirementActions, personasOn = true }: CrewVisualizationProps) {
  const [open, setOpen] = useState<ArtifactView>();
  const direct = mode === 'direct';
  const stage = vm.stage ?? normalizeStage(snapshotStage) ?? normalizeStage(status);
  const progress = progressOf(vm, stage);
  const cards = deriveAgentCards(vm, mode, status, stage, personasOn);
  const empty = vm.eventCount === 0;
  const cost = vm.cost;
  const problem = vm.requirementOrder.some((k) => ['failed', 'ambiguous'].includes(vm.requirements[k]!.status));
  const made = vm.requirementOrder.filter((k) => ['succeeded', 'skipped'].includes(vm.requirements[k]!.status)).length;
  const workingNow = SPECIALISTS.filter((a) => cards[a].state === 'active').length;
  return (
    <section className="cn-panel" aria-label="Live generation activity">
      <header className="cn-head">
        <div className="row">
          <span className={`cn-mode ${direct ? 'direct' : 'crew'}`}>{direct ? 'Direct mode' : 'Kiro Crew'}</span>
          {connection === 'reconnecting' && <span className="cn-conn" role="status">Reconnecting…</span>}
          {connection === 'open' && <span className="cn-conn ok">Live</span>}
          {isLive(status) && <span className="cn-sub">{workingNow ? `${workingNow} agent${workingNow > 1 ? 's' : ''} working` : 'Coordinating'}</span>}
        </div>
        <div className="cn-progress-row">
          <div className="cn-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress * 100)} aria-label="Overall progress"><span style={{ width: `${progress * 100}%` }} /></div>
          <b>{Math.round(progress * 100)}%</b>
        </div>
      </header>
      <StageRail current={stage} done={status === 'ready'} />
      <CrewMap cards={cards} direct={direct} />
      {direct && <p className="cn-note">Direct mode: no Crew agents are used. The server runs these steps itself, in order. Progress below comes from the real step data.</p>}
      {empty && (
        <p className="cn-empty">
          {mocked
            ? 'Live agent activity appears when the real API is connected.'
            : connection === 'reconnecting' ? 'Reconnecting…' : 'Waiting for the first live update from the server…'}
        </p>
      )}
      {cost && (
        <div className="cn-cost" aria-label="Spend so far">
          <div><b>{cost.meshyCredits}</b>{cost.capMeshyCredits !== undefined ? <span className="cn-cap"> / {cost.capMeshyCredits}</span> : null}<small>Meshy credits</small></div>
          <div><b>{cost.sounds}</b><small>sounds</small></div>
          <div><b>{cost.narrationCharacters}</b><small>narration chars</small></div>
          {cost.conversationCharacters > 0 && <div><b>{cost.conversationCharacters}</b><small>talk chars</small></div>}
        </div>
      )}
      <Artifacts items={vm.artifacts} onOpen={setOpen} />
      {(vm.requirementOrder.length > 0 || vm.log.length > 0) && (
        <details className="cn-more" {...(problem ? { open: true } : {})}>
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
