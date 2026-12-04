import { useEffect, useState } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { pairing } from '../api/client';
import { usePairing } from '../api/usePairing';
import { Banner, Button, Card } from '../ui/components';
import { Wordmark } from '../ui/Logo';
export function Pair() {
  const [manual, setManual] = useState('');
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);
  const p = usePairing();
  const reason = (useLocation().state as { reason?: string } | null)?.reason ?? (p.phase === 'unpaired' ? p.reason : undefined);
  useEffect(() => { void pairing.init(); }, []); // a valid stored token on /pair goes straight home
  if (p.phase === 'valid') return <Navigate to="/" replace />;
  async function submit() {
    if (!manual.trim() || busy) return;
    setBusy(true); setProblem(undefined);
    const r = await pairing.submit(manual);
    setBusy(false);
    if (r === 'invalid') setProblem("That code didn't match.");
    else if (r === 'unreachable') setProblem("We couldn't reach the server.");
  }
  return (
    <div className="center fade-in">
      <div style={{ marginBottom: 16 }}><Wordmark large /></div>
      <h1>Scan the pairing code shown in your terminal</h1>
      {reason === 'expired' && <p className="muted">That pairing code has expired.</p>}
      <Card tone="soft" className="stack" style={{ textAlign: 'left' }}>
        <details className="collapse">
          <summary>Enter the code by hand</summary>
          <form className="stack" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
            <label className="label" htmlFor="pair-code">Pairing code</label>
            <input id="pair-code" className="input" autoComplete="off" autoCapitalize="off" spellCheck={false} value={manual} onChange={(e) => setManual(e.target.value)} />
            {problem && <Banner tone="error">{problem}</Banner>}
            <Button disabled={!manual.trim() || busy} onClick={() => void submit()}>{busy ? 'Checking…' : 'Pair'}</Button>
          </form>
        </details>
      </Card>
    </div>
  );
}
