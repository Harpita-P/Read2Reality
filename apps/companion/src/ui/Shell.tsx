import type { ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { isMockActive } from '../api/devMode';
import { Banner } from './components';
import { Wordmark } from './Logo';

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
          {s.label}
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
    <div className={`shell${dashboard ? ' shell--ld' : ''}`}>
      <header className="topbar">
        <Link to="/" className="brand" aria-label="Read2Reality home"><Wordmark /></Link>
        {!dashboard && pathname !== '/pair' && <nav className="topnav" aria-label="Main"><Link to="/progress">Vocabulary progress</Link></nav>}
      </header>
      <main className="main">
        {isMockActive() && (
          <div style={{ marginBottom: 16 }}>
            <Banner tone="dev" title="DEV MOCK API">The server isn't reachable, so this development build is using fake data. Nothing is saved or generated.</Banner>
          </div>
        )}
        {!dashboard && idx >= 0 && <Stepper current={idx} />}
        {children}
      </main>
      <footer className="footer">Read2Reality helps parents encourage reading. It is not a clinical tool. Please review generated content before sharing it with your child.</footer>
    </div>
  );
}
