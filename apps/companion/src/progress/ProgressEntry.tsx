import { Link } from 'react-router-dom';
import { Card } from '../ui/components';
import './progress.css';
/** Compact home-screen link to the Vocabulary progress screen. No counts, no fetch. */
export function ProgressEntry() {
  return (
    <Link to="/progress" style={{ textDecoration: 'none', color: 'inherit' }}>
      <Card className="pg-entry">
        <div style={{ flex: 1 }}><h3 style={{ margin: 0 }}>Vocabulary progress</h3></div>
        <span aria-hidden="true">›</span>
      </Card>
    </Link>
  );
}
