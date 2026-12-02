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
        <ol className="rd-steps">
          <li>Connect the headset to this computer by USB.</li>
          <li>
            On the computer, run this command:
            <div className="rd-code"><code>{adb}</code><CopyBtn id="adb" text={adb} /></div>
          </li>
          <li>
            In Quest Browser, open the lobby address:
            <div className="rd-code"><code>{lobbyUrl}</code><CopyBtn id="lobby" text={lobbyUrl} /></div>
          </li>
          <li>Tap <strong>Open your story</strong>.</li>
          <li>Tap <strong>Enter XR</strong> in the headset.</li>
        </ol>
        {qr && (
          <figure className="rd-qr">
            <img src={qr} width={220} height={220} alt={`QR code for ${lobbyUrl}`} />
            <figcaption className="small muted">Handy for typing the address on the headset.</figcaption>
          </figure>
        )}
      </div>
      <div>
        <div className="label">Direct link to this story</div>
        <div className="rd-code"><code>{deepLink}</code><CopyBtn id="deep" text={deepLink} /></div>
      </div>
      <p className="small muted">
        Enter XR has to be tapped inside the headset; it can't be started from here. Launching wirelessly isn't supported yet.
        {info?.lobbyUrls?.length ? ' The lobby over Wi-Fi may work if your network allows it, but USB is the tested path.' : ''}
      </p>
    </Card>
  );
}
