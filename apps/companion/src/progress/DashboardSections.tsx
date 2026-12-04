// Dashboard sections built only from recorded progress data.
import type { ReactNode } from 'react';
import type { TrackedSkill } from '@wonderpages/shared';
import { CoverArt } from '../ready/CoverArt';
import { CubeIcon, PenIcon, SpeakerIcon } from '../ui/icons';
import { DASH_LABELS, SKILL_COLORS, type SkillMastery } from './summary';
import { displayWord } from './grouping';
import { relTime, type Entry, type StoryStat } from './insights';
import type { PracticePair } from './wordList';
const PaletteIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M12 3a9 9 0 1 0 0 18c1.4 0 2-1 1.5-2-.6-1.2.2-2.5 1.6-2.5H17a4 4 0 0 0 4-4C21 6.6 17 3 12 3z" /><circle cx="7.5" cy="11" r="1" /><circle cx="10" cy="7" r="1" /><circle cx="15" cy="7.5" r="1" />
  </svg>
);
const ICONS: Record<TrackedSkill, () => ReactNode> = { spelling: PenIcon, 'auditory-semantic': SpeakerIcon, 'color-recognition': PaletteIcon, 'spatial-understanding': CubeIcon };
export function SkillChip({ skill }: { skill: TrackedSkill }) {
  const Icon = ICONS[skill];
  return <span className="ld-ico" style={{ color: SKILL_COLORS[skill], background: `${SKILL_COLORS[skill]}1f` }}>{Icon()}</span>;
}
export function Mastery({ rows }: { rows: SkillMastery[] }) {
  return (
    <section className="ld-card ld-mastery" aria-labelledby="ld-mast-h">
      <h2 id="ld-mast-h">Skill mastery</h2>
      <ul className="ld-bars ld-bars-rich">
        {rows.map((r) => {
          return (
            <li key={r.skill} className="ld-mrow">
              <SkillChip skill={r.skill} />
              <div className="ld-mrow-main">
                <div className="ld-bar-head">
                  <span className="ld-bar-name">{DASH_LABELS[r.skill]}</span>
                  <span className="ld-bar-val">{r.total === 0 ? 'Not practiced yet' : `${r.mastered}/${r.total} mastered · ${r.pct}%`}</span>
                </div>
                <div className={`ld-bar${r.total === 0 ? ' ld-bar-none' : ''}`} role="img" aria-label={`${DASH_LABELS[r.skill]}: ${r.mastered} mastered, ${r.needsPractice} needing practice`}>
                  {r.mastered > 0 && <span className="ld-seg-ok" style={{ flexGrow: r.mastered }} />}
                  {r.needsPractice > 0 && <span className="ld-seg-warn" style={{ flexGrow: r.needsPractice }} />}
                </div>
              </div>
            </li>
          );
        })}
      </ul>
      <p className="ld-key"><span className="ld-swatch ld-seg-ok" aria-hidden="true" />Mastered <span className="ld-swatch ld-seg-warn" aria-hidden="true" />Needs practice</p>
      <p className="ld-note">Mastery reflects first-attempt activity success, not a formal assessment.</p>
    </section>
  );
}
export function RecentActivity({ items, now }: { items: Entry[]; now: number }) {
  if (items.length === 0) return null;
  return (
    <section className="ld-card" aria-labelledby="ld-rec-h">
      <h2 id="ld-rec-h">Recent activity</h2>
      <ul className="ld-feed">
        {items.map((e) => (
          <li key={`${e.word}-${e.skill}`}>
            <SkillChip skill={e.skill} />
            <span className="ld-feed-main"><b>{displayWord(e)}</b><span className="ld-feed-sk">{DASH_LABELS[e.skill]}</span></span>
            <span className={`ld-chip ${e.status === 'mastered' ? 'ld-chip-ok' : 'ld-chip-warn'}`}>{e.status === 'mastered' ? 'Mastered' : 'Needs practice'}</span>
            <time className="ld-when">{relTime(e.at, now)}</time>
          </li>
        ))}
      </ul>
    </section>
  );
}
export function FocusNext({ pairs, onPractice, busy }: { pairs: PracticePair[]; onPractice: (p: PracticePair) => void; busy: boolean }) {
  if (pairs.length === 0) return null;
  return (
    <section className="ld-card" aria-labelledby="ld-foc-h">
      <h2 id="ld-foc-h">Focus next</h2>
      <ul className="ld-feed">
        {pairs.map((p) => (
          <li key={`${p.status.word}-${p.status.skill}`}>
            <SkillChip skill={p.status.skill} />
            <span className="ld-feed-main"><b>{displayWord(p.status)}</b><span className="ld-feed-sk">{DASH_LABELS[p.status.skill]}</span></span>
            <button type="button" className="ld-pbtn" disabled={busy} onClick={() => onPractice(p)} aria-label={`Practice ${displayWord(p.status)} ${DASH_LABELS[p.status.skill]}`}>Practice</button>
          </li>
        ))}
      </ul>
    </section>
  );
}
export function Stories({ stories, covers }: { stories: { bookId: string; title: string; stat: StoryStat }[]; covers: Record<string, string | undefined> }) {
  if (stories.length === 0) return null;
  return (
    <section aria-labelledby="ld-sto-h">
      <h2 id="ld-sto-h" className="ld-h2-lg">Stories</h2>
      <ul className="ld-stories">
        {stories.map((s) => (
          <li key={s.bookId} className="ld-card ld-story">
            <CoverArt url={covers[s.bookId]} label={s.title} size={72} />
            <div>
              <h3>{s.title}</h3>
              <p className="ld-feed-sk">{s.stat.words} words practiced · {s.stat.mastered} mastered · {s.stat.needs} to practice</p>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
