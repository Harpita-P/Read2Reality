import { Link } from 'react-router-dom';
import './progress.css';
/** Prominent link from the home screen to the Learning Dashboard. No counts, no fetch. */
export function ProgressEntry() {
  return (
    <Link to="/progress" className="pg-entry" aria-label="Open vocabulary progress">
      <span className="icon c-green" aria-hidden="true">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round"><path d="M4 20V10" /><path d="M10 20V4" /><path d="M16 20v-7" /><path d="M22 20H2" /></svg>
      </span>
      <span className="grow"><strong>Vocabulary progress</strong><span className="small muted" style={{ display: 'block' }}>See the words your child is learning and review flashcards.</span></span>
      <span aria-hidden="true" className="pg-arrow">›</span>
    </Link>
  );
}
