import { useEffect, useState } from 'react';
import { Button, Card } from '../ui/components';
import { fetchQuestInfo, type QuestInfo } from './readyApi';

function useCopy() {
  const [copied, setCopied] = useState<string | null>(null);
  return {
    copied,
    copy: async (key: string, text: string) => {
      try {
        await navigator.clipboard.writeText(text);
        setCopied(key);
        setTimeout(() => setCopied((c) => (c === key ? null : c)), 1800);
      } catch {
        setCopied(`fail:${key}`);
      }
    },
  };
}

/** QR for a headset deep link (https://<this host>:5173/?book=..&page=..), same rendering as the lobby QR below. */
export function DeepLinkQr({ bookId, pageId, className }: { bookId: string; pageId: string; className?: string }) {
  const [qr, setQr] = useState<string | null>(null);
  const url = `https://${window.location.hostname}:5173/?book=${encodeURIComponent(bookId)}&page=${encodeURIComponent(pageId)}`;
  useEffect(() => {
    let alive = true;
    import('qrcode')
      .then((m) => m.toDataURL(url, { margin: 1, width: 340, color: { dark: '#3b2a6b', light: '#ffffff' } }))
      .then((u) => alive && setQr(u))
      .catch(() => alive && setQr(null));
    return () => { alive = false; };
  }, [url]);
  return qr ? <img className={className} src={qr} alt={`QR code to open this story on your headset: ${url}`} /> : null;
}
/** "Open on your Meta Quest 3S": adb reverse path first, lobby QR, and a deep link. */
export function LaunchCard({ bookId, pageId }: { bookId: string; pageId: string }) {
  const [info, setInfo] = useState<QuestInfo | null>(null);
  const [qr, setQr] = useState<string | null>(null);
  const { copied, copy } = useCopy();

  useEffect(() => {
    fetchQuestInfo().then(setInfo).catch(() => undefined); // the standard values below apply
  }, []);

  // Fallbacks match the API's own values (adb reverse maps the Quest's localhost:5173 to this computer).
  const adb = info?.adbReverse ?? 'adb reverse tcp:5173 tcp:5173';
  const lobbyUrl = info?.lobbyUrlViaAdb ?? 'https://localhost:5173/?lobby=1';
  const deepLink = `https://localhost:5173/?book=${encodeURIComponent(bookId)}&page=${encodeURIComponent(pageId)}`;

  useEffect(() => {
    let alive = true;
    import('qrcode')
      .then((m) => m.toDataURL(lobbyUrl, { margin: 1, width: 220, color: { dark: '#3b2a6b', light: '#ffffff' } }))
      .then((u) => alive && setQr(u))
      .catch(() => alive && setQr(null));
    return () => { alive = false; };
  }, [lobbyUrl]);

  const CopyBtn = ({ id, text }: { id: string; text: string }) => (
    <Button variant="secondary" small onClick={() => copy(id, text)}>
      {copied === id ? 'Copied!' : copied === `fail:${id}` ? 'Select and copy' : 'Copy'}
    </Button>
  );

  return (
    <Card tone="gold" className="stack rd-launch">
      <h2>Open on your Meta Quest 3S</h2>
      <div className="rd-launch-grid">
        <div className="rd-launch-steps">
          <div className="rd-step"><span className="n">1</span>
            <div>Connect the headset by USB and run:
              <div className="rd-code"><code>{adb}</code><CopyBtn id="adb" text={adb} /></div>
            </div>
          </div>
          <div className="rd-step"><span className="n">2</span>
            <div>Open in Quest Browser:
              <div className="rd-code"><code>{lobbyUrl}</code><CopyBtn id="lobby" text={lobbyUrl} /></div>
            </div>
          </div>
          <div className="rd-step"><span className="n">3</span><div>Tap <strong>Open your story</strong>, then <strong>Enter XR</strong>.</div></div>
        </div>
        {qr && (
          <figure className="rd-qr">
            <img src={qr} width={150} height={150} alt={`QR code for ${lobbyUrl}`} />
          </figure>
        )}
      </div>
      <details className="collapse">
        <summary>Direct link</summary>
        <div className="rd-code"><code>{deepLink}</code><CopyBtn id="deep" text={deepLink} /></div>
      </details>
    </Card>
  );
}
