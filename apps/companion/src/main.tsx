import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { capturePairingToken } from './api/client';
import '@fontsource/fredoka/500.css';
import '@fontsource/fredoka/600.css';
import './styles.css';
import './typefix.css';

// The pairing QR opens https://<lan-ip>:5174/?pair=<token>: store the token (replacing any older one) and remove it from the URL; App validates it against /api/session.
capturePairingToken();

async function boot() {
  // Dev only: when the API isn't reachable, fall back to a clearly labelled mock so the UI can be worked on.
  // Tree-shaken out of production builds.
  if (import.meta.env.DEV) {
    await (await import('./api/mock')).maybeInstallMock();
  }
  createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
}
void boot();
