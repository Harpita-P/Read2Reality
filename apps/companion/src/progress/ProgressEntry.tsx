import { Link } from 'react-router-dom';
import { ChartIcon } from '../ui/icons';
import './progress.css';
/** Secondary link from the home screen to the Learning Dashboard. No counts, no fetch. */
export function ProgressEntry() {
  return (
    <Link to="/progress" className="pg-entry pg-entry--small">
      <span className="icon c-green" aria-hidden="true"><ChartIcon /></span>
      <span className="grow"><strong>Learning Dashboard</strong></span>
      <span aria-hidden="true" className="pg-arrow">›</span>
    </Link>
  );
}
