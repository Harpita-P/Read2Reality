// Token_Endpoint: mints a single-use ElevenLabs realtime Scribe token so the permanent key stays on the server.
// Responses are `{ token }` or `{ error: { code, message } }`; the key is scrubbed from every message.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { requireSecret, scrub } from '../generation/env';

export interface SpeechTokenHandlerOptions {
  /** Repository root holding the gitignored `.env`. */
  root: string;
  /** Injectable for tests; defaults to global fetch. */
  fetch?: typeof fetch;
  /** Upstream timeout in ms, default 10000. */
  timeoutMs?: number;
}
export type SpeechTokenHandler = (req: IncomingMessage, res: ServerResponse, next?: () => void) => Promise<void>;

const TOKEN_URL = 'https://api.elevenlabs.io/v1/single-use-token/realtime_scribe';
const KEY_NAME = 'ELEVENLABS_API_KEY';

function send(res: ServerResponse, status: number, body: unknown, extra: Record<string, string> = {}): void {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(text),
    ...extra,
  });
  res.end(text);
}

function fail(res: ServerResponse, status: number, code: string, message: string, secrets: readonly string[] = [], extra?: Record<string, string>): void {
  send(res, status, { error: { code, message: scrub(message, secrets) } }, extra);
}

export function createSpeechTokenHandler(opts: SpeechTokenHandlerOptions): SpeechTokenHandler {
  const doFetch = opts.fetch ?? fetch;
  const timeoutMs = opts.timeoutMs ?? 10_000;
  return async (req, res) => {
    if (req.method !== 'POST') {
      return fail(res, 405, 'METHOD_NOT_ALLOWED', 'Only POST is supported.', [], { Allow: 'POST' });
    }
    let key: string;
    try {
      key = requireSecret(opts.root, KEY_NAME);
    } catch {
      return fail(res, 503, 'MISSING_CREDENTIAL', 'Speech recognition is not configured.');
    }
    try {
      const upstream = await doFetch(TOKEN_URL, {
        method: 'POST',
        headers: { 'xi-api-key': key },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!upstream.ok) return fail(res, 502, 'SPEECH_UNAVAILABLE', 'Speech recognition is unavailable.', [key]);
      const data = (await upstream.json()) as { token?: unknown };
      if (typeof data.token !== 'string' || !data.token) {
        return fail(res, 502, 'SPEECH_UNAVAILABLE', 'Speech recognition is unavailable.', [key]);
      }
      send(res, 200, { token: data.token });
    } catch {
      fail(res, 502, 'SPEECH_UNAVAILABLE', 'Speech recognition is unavailable.', [key]);
    }
  };
}
