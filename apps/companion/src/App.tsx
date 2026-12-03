import { useEffect } from 'react';
import { BrowserRouter, Navigate, Outlet, Route, Routes } from 'react-router-dom';
import { ApiError, api, pairing } from './api/client';
import { usePairing } from './api/usePairing';
import { JobProvider, useJob } from './state/JobContext';
import { Pair } from './screens/Pair';
import { Generate } from './screens/Generate';
import { Progress } from './screens/Progress';
import { Ready } from './screens/Ready';
import { Review } from './screens/Review';
import { Start } from './screens/Start';
import { Banner, Button, Card, Spinner } from './ui/components';
import { Shell } from './ui/Shell';

/** After pairing is confirmed, checks the stored job still exists on the server; a missing one is dropped quietly. */
function StoredJobCheck({ serverSession }: { serverSession: string }) {
  const { state, dispatch } = useJob();
  useEffect(() => {
    if (!state.jobId) return;
    let live = true;
    api.getJob(state.jobId).then((snap) => { if (live) dispatch({ type: 'patch', patch: { snapshot: snap } }); }).catch((e) => {
      if (live && e instanceof ApiError && e.status === 404) dispatch({ type: 'reset' });
    });
    return () => { live = false; };
  }, [serverSession]); // eslint-disable-line react-hooks/exhaustive-deps -- once per server session
  return null;
}

/** Validates the stored pairing once on load, then lets the routes through. Only a definite 401 sends the parent to /pair. */
function RequirePairing() {
  const p = usePairing();
  useEffect(() => { void pairing.init(); }, []);
  if (p.phase === 'idle' || p.phase === 'checking') return <Card className="row"><Spinner label="Checking" /> <span>Checking your pairing…</span></Card>;
  if (p.phase === 'unreachable') {
    return (
      <Card className="stack">
        <Banner tone="warn" title="Can't reach the server">
          Check that the Read2Reality API is running and that this device is on the same Wi-Fi. Your pairing is kept.
        </Banner>
        <div><Button onClick={() => void pairing.init(true)}>Try again</Button></div>
      </Card>
    );
  }
  if (p.phase === 'unpaired') return <Navigate to="/pair" replace state={p.reason ? { reason: p.reason } : null} />;
  return <><StoredJobCheck serverSession={p.serverSession} /><Outlet /></>;
}

export function App() {
  return (
    <BrowserRouter>
      <JobProvider>
        <Shell>
          <Routes>
            <Route path="/pair" element={<Pair />} />
            <Route element={<RequirePairing />}>
              <Route path="/" element={<Start />} />
              <Route path="/review" element={<Review />} />
              <Route path="/generate" element={<Generate />} />
              <Route path="/ready" element={<Ready />} />
              <Route path="/progress" element={<Progress />} />
            </Route>
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </Shell>
      </JobProvider>
    </BrowserRouter>
  );
}
