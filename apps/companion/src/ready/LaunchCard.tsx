import { useEffect, useState } from 'react';
import { Banner, Button, Card } from '../ui/components';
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

/** "Open on your Meta Quest 3S": adb reverse path first, lobby QR, and a deep link. */
export function LaunchCard({ bookId, pageId }: { bookId: string; pageId: string }) {
  const [info, setInfo] = useState<QuestInfo | null>(null);
  const [infoFailed, setInfoFailed] = useState(false);
  const [qr, setQr] = useState<string | null>(null);
  const { copied, copy } = useCopy();

  useEffect(() => {
    fetchQuestInfo().then(setInfo).catch(() => setInfoFailed(true));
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
      {infoFailed && <Banner tone="warn">Couldn't read the headset address from the server. The standard values are shown.</Banner>}
      <div className="rd-launch-grid">
        <div className="rd-launch-steps">
          <div className="rd-step"><span className="n">1</span>
            <div>Connect the headset by USB, then run this on the computer:
              <div className="rd-code"><code>{adb}</code><CopyBtn id="adb" text={adb} /></div>
            </div>
          </div>
          <div className="rd-step"><span className="n">2</span>
            <div>In Quest Browser, open:
              <div className="rd-code"><code>{lobbyUrl}</code><CopyBtn id="lobby" text={lobbyUrl} /></div>
            </div>
          </div>
          <div className="rd-step"><span className="n">3</span><div>Tap <strong>Open your story</strong>, then <strong>Enter XR</strong> in the headset.</div></div>
        </div>
        {qr && (
          <figure className="rd-qr">
            <img src={qr} width={150} height={150} alt={`QR code for ${lobbyUrl}`} />
            <figcaption className="small muted">Scan to type less</figcaption>
          </figure>
        )}
      </div>
      <details className="collapse">
        <summary>Direct link and notes</summary>
        <div className="label">Direct link to this story</div>
        <div className="rd-code"><code>{deepLink}</code><CopyBtn id="deep" text={deepLink} /></div>
        <p className="small muted" style={{ marginTop: 8 }}>
          Enter XR has to be tapped inside the headset; it can't be started from here. Launching wirelessly isn't supported yet.
          {info?.lobbyUrls?.length ? ' The lobby over Wi-Fi may work if your network allows it, but USB is the tested path.' : ''}
        </p>
      </details>
    </Card>
  );
}
