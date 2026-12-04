import { Link } from 'react-router-dom';
import { Card } from '../ui/components';
export function Privacy() {
  return (
    <div className="home stack fade-in">
      <h1>Privacy</h1>
      <Card>
        <ul className="privacy-list">
          <li>Photos and text are processed by AI services to create the experience.</li>
          <li>Your stories are stored on this device and its Read2Reality server. Page photos can be deleted any time.</li>
          <li>Vocabulary progress stays on this device. You can clear it in the Learning Dashboard.</li>
          <li>Character conversations are off unless you turn them on. When on, your child's questions are processed by AI services to create spoken answers.</li>
          <li>Please review AI-generated content before your child uses it.</li>
          <li>Read2Reality is not a clinical tool.</li>
        </ul>
      </Card>
      <div><Link to="/">← Home</Link></div>
    </div>
  );
}
