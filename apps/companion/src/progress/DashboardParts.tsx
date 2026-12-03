import type { ReactNode } from 'react';
import { DASH_LABELS, SKILL_COLORS, type Overview, type SkillMastery, type SkillShare } from './summary';
import { displayWord } from './grouping';
import { STATUS_TEXT, type WordCard } from './wordList';
import { CubeIcon, LiveViewer, WordTypeIcon } from './WordPreview';

export function Metric({ value, label, tone }: { value: number; label: string; tone?: 'ok' | 'warn' }) {
  return (
    <div className={`ld-card ld-metric${tone ? ` ld-${tone}` : ''}`}>
      <b className="ld-num">{value}</b>
      <span>{label}</span>
    </div>
  );
}

export function Overview3({ o }: { o: Overview }) {
  return (
    <section className="ld-metrics" aria-label="Overview">
      <Metric value={o.words} label="Words practiced" />
      <Metric value={o.mastered} label="Skills mastered" tone="ok" />
      <Metric value={o.needsPractice} label="Skills needing practice" tone="warn" />
    </section>
  );
}

const R = 15.9155; // circumference 100, so dash lengths are percentages
export function Composition({ shares, pairs }: { shares: SkillShare[]; pairs: number }) {
  let offset = 0;
  return (
    <section className="ld-card ld-comp" aria-labelledby="ld-comp-h">
      <h2 id="ld-comp-h">Skill practice composition</h2>
      <div className="ld-comp-body">
        <svg viewBox="0 0 42 42" className="ld-donut" role="img" aria-label={`${pairs} practiced word-skill pairs: ${shares.map((s) => `${DASH_LABELS[s.skill]} ${s.pct}%`).join(', ')}`}>
          <circle cx="21" cy="21" r={R} fill="none" stroke="#efe8e3" strokeWidth="6" />
          {shares.filter((s) => s.count > 0).map((s) => {
            const len = (s.count / pairs) * 100;
            const el = (
              <circle key={s.skill} cx="21" cy="21" r={R} fill="none" stroke={SKILL_COLORS[s.skill]} strokeWidth="6"
                strokeDasharray={`${len} ${100 - len}`} strokeDashoffset={-offset} transform="rotate(-90 21 21)" />
            );
            offset += len;
            return el;
          })}
          <text x="21" y="21.5" textAnchor="middle" className="ld-donut-n">{pairs}</text>
          <text x="21" y="26" textAnchor="middle" className="ld-donut-l">pairs</text>
        </svg>
        <ul className="ld-legend">
          {shares.map((s) => (
            <li key={s.skill} className={s.count === 0 ? 'ld-dim' : ''}>
              <span className="ld-swatch" style={{ background: SKILL_COLORS[s.skill] }} aria-hidden="true" />
              <span className="ld-lg-name">{DASH_LABELS[s.skill]}</span>
              <span className="ld-lg-val">{s.pct}% · {s.count}</span>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

export function Mastery({ rows }: { rows: SkillMastery[] }) {
  return (
    <section className="ld-card ld-mastery" aria-labelledby="ld-mast-h">
      <h2 id="ld-mast-h">Skill mastery overview</h2>
      <ul className="ld-bars">
        {rows.map((r) => (
          <li key={r.skill}>
            <div className="ld-bar-head">
              <span className="ld-bar-name">{DASH_LABELS[r.skill]}</span>
              <span className="ld-bar-val">
                {r.total === 0 ? 'Not practiced yet' : `${r.mastered} of ${r.total} mastered · ${r.pct}%`}
              </span>
            </div>
            <div className={`ld-bar${r.total === 0 ? ' ld-bar-none' : ''}`} role="img"
              aria-label={r.total === 0 ? `${DASH_LABELS[r.skill]}: not practiced yet` : `${DASH_LABELS[r.skill]}: ${r.mastered} mastered, ${r.needsPractice} needing practice`}>
              {r.mastered > 0 && <span className="ld-seg-ok" style={{ flexGrow: r.mastered }} />}
              {r.needsPractice > 0 && <span className="ld-seg-warn" style={{ flexGrow: r.needsPractice }} />}
            </div>
          </li>
        ))}
      </ul>
      <p className="ld-key"><span className="ld-swatch ld-seg-ok" aria-hidden="true" />Mastered <span className="ld-swatch ld-seg-warn" aria-hidden="true" />Needs practice</p>
    </section>
  );
}

export function Insights({ lines }: { lines: string[] }) {
  if (lines.length === 0) return null;
  return (
    <section className="ld-card ld-insights" aria-labelledby="ld-ins-h">
      <h2 id="ld-ins-h">Learning insights</h2>
      <p>{lines.join(' ')}</p>
    </section>
  );
}

export interface WordPreviewState { path?: string; poster?: string }
export function WordTile({ word, preview, active, onToggle }: { word: WordCard; preview?: WordPreviewState; active: boolean; onToggle: () => void }): ReactNode {
  const label = displayWord(word);
  const path = preview?.path;
  return (
    <li className="ld-word">
      {path ? (
        <button type="button" className={`ld-thumb${active ? ' ld-thumb-live' : ''}`} onClick={onToggle} aria-label={active ? `Close 3D view of ${label}` : `View ${label} in 3D`} aria-pressed={active}>
          {active ? <LiveViewer path={path} label={label} />
            : preview?.poster ? <img src={preview.poster} alt="" /> : word.wordType ? <WordTypeIcon type={word.wordType} /> : <CubeIcon />}
        </button>
      ) : (
        <div className="ld-thumb ld-thumb-static" aria-hidden="true">{word.wordType ? <WordTypeIcon type={word.wordType} /> : <CubeIcon />}</div>
      )}
      <div className="ld-word-main">
        <h3>{label}</h3>
        <ul className="ld-skills">
          {word.skills.map((s) => (
            <li key={s.skill} className={s.status === 'mastered' ? 'ld-s-ok' : 'ld-s-warn'}>
              <span className="ld-dot" aria-hidden="true" />
              <span className="ld-sk">{DASH_LABELS[s.skill]}{s.detail && (s.skill === 'color-recognition' || s.skill === 'spatial-understanding') && <span className="ld-detail"> · {s.detail}</span>}</span>
              <span className="ld-st">{STATUS_TEXT[s.status]}</span>
            </li>
          ))}
        </ul>
      </div>
    </li>
  );
}
