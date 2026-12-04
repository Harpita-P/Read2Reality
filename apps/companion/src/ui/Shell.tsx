import type { ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { isMockActive } from '../api/devMode';
import { Banner } from './components';
import { Wordmark } from './Logo';
import { BookIcon, CheckIcon } from './icons';
const STEPS = [
  { label: 'Input', paths: ['/'] },
  { label: 'Review', paths: ['/review'] },
  { label: 'Generate', paths: ['/generate'] },
  { label: 'Ready', paths: ['/ready'] },
];
export function Stepper({ current }: { current: number }) {
  return (
    <ol className="stepper" aria-label="Progress">
      {STEPS.map((s, i) => (
        <li key={s.label} className={i < current ? 'done' : i === current ? 'current' : ''} aria-current={i === current ? 'step' : undefined}>
          <span className="st-top">
            <span className="st-dot">{i < current ? <CheckIcon /> : i + 1}</span>
            <span className="st-label">{s.label}</span>
          </span>
          <span className="st-line" aria-hidden="true" />
        </li>
      ))}
    </ol>
  );
}
export function Shell({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  const idx = STEPS.findIndex((s) => s.paths.includes(pathname));
  const dashboard = pathname === '/progress'; // own theme; no stepper
  return (
    <div className={`shell${dashboard ? ' shell--ld' : ''}${pathname === '/' ? ' shell--home' : ''}`}>
      <header className="topbar">
        <Link to="/" className="brand" aria-label="Read2Reality home"><Wordmark /></Link>
        {!dashboard && pathname !== '/pair' && <nav className="topnav" aria-label="Main"><Link to="/progress" aria-label="Learning Dashboard"><BookIcon /><span>Learning Dashboard</span></Link></nav>}
      </header>
      {!dashboard && idx >= 0 && <div className="stepper-row"><Stepper current={idx} /></div>}
      <main className="main">
        {isMockActive() && (
          <div style={{ marginBottom: 16 }}>
            <Banner tone="dev" title="Demo data" />
          </div>
        )}
        {children}
      </main>
      <footer className="footer"><Link to="/privacy">Privacy</Link></footer>
    </div>
  );
}
