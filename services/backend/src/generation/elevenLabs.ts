// ElevenLabs sound effects over REST. The key is read by code (never by an agent), sent only in
// the request header and scrubbed from every error message.
import { requireSecret, scrub } from './env';
import { GenerationError } from './paths';
import { ProviderError, type SoundProvider } from './providers';

export const ELEVENLABS_SOUND_URL = 'https://api.elevenlabs.io/v1/sound-generation';
export const ELEVENLABS_KEY = 'ELEVENLABS_API_KEY';
export const ELEVENLABS_TIMEOUT_MS = 120_000;

export function elevenLabsProvider(root: string, fetchImpl: typeof fetch = fetch): SoundProvider {
  return {
    async generate(prompt, durationSeconds) {
      let key: string;
      try {
        key = requireSecret(root, ELEVENLABS_KEY);
      } catch (e) {
        // Nothing was sent, so this is a definite failure (no charge); the message names only the variable.
        if (e instanceof GenerationError) throw new ProviderError(e.code, e.message, true);
        throw e;
      }
      const clean = (text: string) => scrub(text, [key]).slice(0, 300);
      let res: Response;
      try {
        res = await fetchImpl(`${ELEVENLABS_SOUND_URL}?output_format=mp3_44100_128`, {
          method: 'POST',
          headers: { 'xi-api-key': key, 'content-type': 'application/json', accept: 'audio/mpeg' },
          body: JSON.stringify({ text: prompt, duration_seconds: durationSeconds }),
          signal: AbortSignal.timeout(ELEVENLABS_TIMEOUT_MS),
        });
      } catch (e) {
        // The request may have been received and charged: the outcome is unknown.
        throw new ProviderError('ELEVENLABS_TRANSPORT', clean(String((e as Error)?.message ?? e)), false);
      }
      if (!res.ok) {
        const body = clean(await res.text().catch(() => ''));
        // 4xx: rejected before generation (definite). 5xx: the provider may have started work (unknown).
        throw new ProviderError('ELEVENLABS_HTTP', `HTTP ${res.status}: ${body}`, res.status >= 400 && res.status < 500);
      }
      const reported: Record<string, number> = {};
      for (const h of ['character-cost', 'x-character-count', 'credits-used']) {
        const raw = res.headers.get(h);
        const v = Number(raw);
        if (raw !== null && Number.isFinite(v)) reported[h] = v;
      }
      let audio: Uint8Array;
      try {
        audio = new Uint8Array(await res.arrayBuffer());
      } catch (e) {
        throw new ProviderError('ELEVENLABS_TRANSPORT', clean(String((e as Error)?.message ?? e)), false);
      }
      return { audio, format: 'mp3', reported };
    },
  };
}
