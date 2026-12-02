import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import { api } from '../api/client';
import type { AgentName, CostReport, JobMode, JobStatus } from '../api/types';
import { Chip } from '../ui/components';
import type { Connection } from './useJobEvents';
import {
  AGENTS, AGENT_LABEL, STAGES, STAGE_LABEL, agentState, itemCounts, progressOf, normalizeStage,
  type AgentView, type ArtifactView, type JobViewModel, type RequirementView, type Stamp,
} from './viewModel';
import './generate.css';

// ---- geometry ------------------------------------------------------------------------------------------
const CX = 300, CY = 215;
const POS = Object.fromEntries(AGENTS.map((a, i) => {
  const ang = ((i * 72 - 90) * Math.PI) / 180;
  return [a, { x: Math.round(CX + 215 * Math.cos(ang)), y: Math.round(CY + 140 * Math.sin(ang)) }];
})) as Record<AgentName, { x: number; y: number }>;
const COLOR: Record<AgentName, string> = {
  'wonderpages-conductor': '#fff4d6', 'storybook-analyst': '#8ec5ff', 'scene-architect': '#b9a8ee',
  'character-persona-designer': '#ff9ec4', 'asset-generator': '#ffd98a', 'sound-designer': '#7fe0cf',
};
const ICON: Record<AgentName, string> = {
  'wonderpages-conductor': 'M12 3l2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5z',
  'storybook-analyst': 'M4 5h6a2 2 0 0 1 2 2v12a2 2 0 0 0-2-2H4zM20 5h-6a2 2 0 0 0-2 2v12a2 2 0 0 1 2-2h6z',
  'scene-architect': 'M12 3l8 4.5v9L12 21l-8-4.5v-9zM12 12l8-4.5M12 12v9M12 12L4 7.5',
  'character-persona-designer': 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM8.5 10h.01M15.5 10h.01M8 14.5c1 1.5 2.4 2.2 4 2.2s3-.7 4-2.2',
  'asset-generator': 'M12 3l9 6-9 12L3 9zM3 9h18M12 3l-3 6 3 12 3-12-3-6',
  'sound-designer': 'M4 9v6h4l5 4V5L8 9zM16.5 8.5a5 5 0 0 1 0 7M19 6a8.5 8.5 0 0 1 0 12',
};
const ARTIFACT_ICON: Record<ArtifactView['kind'], string> = {
  model: ICON['asset-generator'], sound: ICON['sound-designer'], narration: ICON['sound-designer'], persona: ICON['character-persona-designer'],
};
const ARTIFACT_NOUN: Record<ArtifactView['kind'], string> = { model: '3D model', sound: 'Sound', narration: 'Narration', persona: 'Persona' };

const FRESH_MS = 6000;
const fresh = (s?: Stamp): s is Stamp => !!s && Date.now() - Date.parse(s.ts) < FRESH_MS;

function useReducedMotion(): boolean {
  return useSyncExternalStore(
    (cb) => { const m = window.matchMedia('(prefers-reduced-motion: reduce)'); m.addEventListener('change', cb); return () => m.removeEventListener('change', cb); },
    () => window.matchMedia('(prefers-reduced-motion: reduce)').matches,
    () => false,
  );
}

const Glyph = ({ d, x, y, size = 26, color }: { d: string; x: number; y: number; size?: number; color: string }) => (
  <g transform={`translate(${x - size / 2} ${y - size / 2}) scale(${size / 24})`} fill="none" stroke={color} strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={d} />
  </g>
);
const Sparkle = ({ x, y }: { x: number; y: number }) => (
  <g className="cn-sparkle" transform={`translate(${x} ${y})`} aria-hidden="true">
    {[0, 60, 120, 180, 240, 300].map((a) => <line key={a} x1="0" y1="-40" x2="0" y2="-50" transform={`rotate(${a})`} />)}
  </g>
);
const Pulse = ({ id, path, color }: { id: number; path: string; color: string }) => (
  <circle key={id} r="5" fill={color} className="cn-pulse">
    <animateMotion dur="1.1s" path={path} fill="freeze" calcMode="spline" keySplines="0.4 0 0.2 1" keyTimes="0;1" />
    <animate attributeName="opacity" values="1;1;0" keyTimes="0;0.8;1" dur="1.1s" fill="freeze" />
  </circle>
);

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

// ---- constellation -------------------------------------------------------------------------------------
function Constellation({ vm, conductorActive, reduced }: { vm: JobViewModel; conductorActive: boolean; reduced: boolean }) {
  const ring = AGENTS.map((a, i) => [a, AGENTS[(i + 1) % AGENTS.length]!] as const);
  return (
    <svg className="cn-svg" viewBox="0 0 600 440" role="img" aria-label="Crew agents and their current state">
      <defs>
        <radialGradient id="cn-core" cx="50%" cy="50%" r="50%"><stop offset="0%" stopColor="#fff4d6" stopOpacity=".35" /><stop offset="100%" stopColor="#fff4d6" stopOpacity="0" /></radialGradient>
      </defs>
      <circle cx={CX} cy={CY} r="120" fill="url(#cn-core)" />
      {/* stage-order edges: Crew has no dependency field, so these are labelled as order only */}
      {ring.map(([a, b]) => (
        <line key={`${a}-${b}`} className="cn-edge cn-edge-order" x1={POS[a].x} y1={POS[a].y} x2={POS[b].x} y2={POS[b].y}><title>stage order</title></line>
      ))}
      <text className="cn-edge-label" x={(POS[AGENTS[3]!].x + POS[AGENTS[4]!].x) / 2} y={POS[AGENTS[3]!].y + 6} textAnchor="middle">stage order</text>
      {AGENTS.map((a) => (
        <line key={a} className={`cn-edge${agentState(vm.agents[a]) === 'running' ? ' live' : ''}`} x1={CX} y1={CY} x2={POS[a].x} y2={POS[a].y} />
      ))}
      {!reduced && AGENTS.map((a) => {
        const v = vm.agents[a], p = POS[a];
        return (
          <g key={`p-${a}`}>
            {fresh(v.lastOut) && <Pulse id={v.lastOut.id} color={COLOR[a]} path={`M${CX},${CY} L${p.x},${p.y}`} />}
            {fresh(v.lastBack) && <Pulse id={v.lastBack.id} color="#ffffff" path={`M${p.x},${p.y} L${CX},${CY}`} />}
          </g>
        );
      })}
      {/* conductor */}
      <g className={`cn-node${conductorActive ? ' running' : ''}`} style={{ ['--c' as string]: COLOR['wonderpages-conductor'] }}>
        <circle className="cn-ring" cx={CX} cy={CY} r="52" />
        <circle className="cn-body" cx={CX} cy={CY} r="42" />
        <Glyph d={ICON['wonderpages-conductor']} x={CX} y={CY} size={34} color="#fff4d6" />
        <text className="cn-name" x={CX} y={CY + 66} textAnchor="middle">Conductor</text>
      </g>
      {AGENTS.map((a) => {
        const { x, y } = POS[a], st = agentState(vm.agents[a]);
        const { total, closed } = itemCounts(vm, a);
        return (
          <g key={a} className={`cn-node ${st}`} style={{ ['--c' as string]: COLOR[a] }}>
            <circle className="cn-ring" cx={x} cy={y} r="42" />
            <circle className="cn-body" cx={x} cy={y} r="34" />
            <Glyph d={ICON[a]} x={x} y={y} color={COLOR[a]} />
            {st === 'done' && <g className="cn-badge"><circle cx={x + 26} cy={y - 26} r="10" fill="#2a9d93" /><path d={`M${x + 21},${y - 26} l4,4 l7,-8`} fill="none" stroke="#fff" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" /></g>}
            {st === 'failed' && <g className="cn-badge"><circle cx={x + 26} cy={y - 26} r="10" fill="#d4476a" /><path d={`M${x + 26},${y - 31} v6 M${x + 26},${y - 21} h.01`} stroke="#fff" strokeWidth="2.4" strokeLinecap="round" /></g>}
            {!reduced && vm.agents[a].lastBack && vm.agents[a].lastOutcome !== 'failed' && fresh(vm.agents[a].lastBack) && <Sparkle key={vm.agents[a].lastBack!.id} x={x} y={y} />}
            <text className="cn-name" x={x} y={y + 56} textAnchor="middle">{AGENT_LABEL[a]}</text>
            <text className="cn-count" x={x} y={y + 72} textAnchor="middle">{total ? `${closed}/${total} done` : st === 'running' ? 'working…' : 'waiting'}</text>
          </g>
        );
      })}
    </svg>
  );
}

// ---- panels --------------------------------------------------------------------------------------------
const STATE_TEXT = { idle: 'Waiting', running: 'Working', done: 'Done', failed: 'Needs attention' } as const;
function AgentList({ vm }: { vm: JobViewModel }) {
  return (
    <ul className="cn-agents">
      {AGENTS.map((a) => {
        const v: AgentView = vm.agents[a], st = agentState(v), { total, closed } = itemCounts(vm, a);
        return (
          <li key={a} className={`cn-agent ${st}`} style={{ ['--c' as string]: COLOR[a] }}>
            <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke={COLOR[a]} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={ICON[a]} /></svg>
            <div className="grow">
              <strong>{AGENT_LABEL[a]}</strong>
              <div className="cn-sub">{STATE_TEXT[st]}{total ? ` · ${closed}/${total} tasks` : ''}</div>
            </div>
            {v.lastArtifact && <span className="cn-chip" title="Latest result">{v.lastArtifact}</span>}
          </li>
        );
      })}
    </ul>
  );
}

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
  useEffect(() => {
    let live = true;
    api.signPreview(artifact.previewPath).then((r) => live && setUrl(r.url)).catch(() => live && setErr(true));
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', key);
    return () => { live = false; window.removeEventListener('keydown', key); };
  }, [artifact.previewPath, onClose]);
  const audio = artifact.kind === 'sound' || artifact.kind === 'narration';
  return (
    <div className="cn-modal-bg" onClick={onClose}>
      <div className="cn-modal" role="dialog" aria-modal="true" aria-label={`${ARTIFACT_NOUN[artifact.kind]}: ${artifact.label}`} onClick={(e) => e.stopPropagation()}>
        <h3>{artifact.label}</h3>
        <p className="cn-sub">{ARTIFACT_NOUN[artifact.kind]}</p>
        {err && <p>The preview couldn't be loaded.</p>}
        {!err && !url && <p className="cn-sub">Loading…</p>}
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
        <button type="button" key={a.id} className="cn-artifact" onClick={() => onOpen(a)}>
          <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={ARTIFACT_ICON[a.kind]} /></svg>
          <span>{a.label}</span><small>{ARTIFACT_NOUN[a.kind]}</small>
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
}
export function CrewVisualization({ vm, connection, mode, status, snapshotStage, report, mocked, requirementActions }: CrewVisualizationProps) {
  const reduced = useReducedMotion();
  const [open, setOpen] = useState<ArtifactView>();
  const direct = mode === 'direct';
  const stage = vm.stage ?? normalizeStage(snapshotStage) ?? normalizeStage(status);
  const progress = progressOf(vm, stage);
  const live = status === 'planning' || status === 'generating' || status === 'packaging';
  const conductorActive = !direct && live;
  const empty = vm.eventCount === 0;
  const cost = vm.cost;

  return (
    <section className="cn-panel" aria-label="Live generation activity">
      <header className="cn-head">
        <div className="row">
          <span className={`cn-mode ${direct ? 'direct' : 'crew'}`}>{direct ? 'Direct mode — no Crew agents' : 'Crew mode'}</span>
          {connection === 'reconnecting' && <span className="cn-conn" role="status">Reconnecting…</span>}
          {connection === 'open' && <span className="cn-conn ok">Live</span>}
        </div>
        <div className="cn-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress * 100)} aria-label="Overall progress">
          <span style={{ width: `${progress * 100}%` }} />
        </div>
      </header>
      <StageRail current={stage} done={status === 'ready'} />
      <div className="cn-body-grid">
        {!direct && <div className="cn-stage-area"><Constellation vm={vm} conductorActive={conductorActive} reduced={reduced} /></div>}
        <div className="cn-side">
          {!direct && <AgentList vm={vm} />}
          {empty && (
            <p className="cn-empty">
              {mocked
                ? 'Live agent activity appears when the real API is connected.'
                : connection === 'reconnecting' ? 'Reconnecting…' : 'Waiting for the first live update from the server…'}
            </p>
          )}
          {cost && (
            <div className="cn-cost" aria-label="Spend so far">
              <div><b>{cost.meshyCredits}</b>{cost.capMeshyCredits !== undefined ? ` / ${cost.capMeshyCredits}` : ''}<small>Meshy credits</small></div>
              <div><b>{cost.sounds}</b><small>sounds</small></div>
              <div><b>{cost.narrationCharacters}</b><small>narration chars</small></div>
              {cost.conversationCharacters > 0 && <div><b>{cost.conversationCharacters}</b><small>talk chars</small></div>}
            </div>
          )}
        </div>
      </div>
      <Requirements vm={vm} {...(report ? { report } : {})} {...(requirementActions ? { actions: requirementActions } : {})} />
      <Artifacts items={vm.artifacts} onOpen={setOpen} />
      {vm.log.length > 0 && (
        <details className="cn-log">
          <summary>Activity log <Chip>{vm.log.length}</Chip></summary>
          <ol>{[...vm.log].reverse().slice(0, 15).map((l) => <li key={l.id} className={l.tone}>{l.text}</li>)}</ol>
        </details>
      )}
      {open && <Preview artifact={open} onClose={() => setOpen(undefined)} />}
    </section>
  );
}
