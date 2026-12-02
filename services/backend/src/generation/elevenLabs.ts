// ElevenLabs sound effects over REST. The key is read by code (never by an agent), sent only in
// the request header and scrubbed from every error message.
import { requireSecret, scrub } from './env';
import { GenerationError } from './paths';
import { ProviderError, type CharacterAlignment, type NarrationProvider, type SoundProvider } from './providers';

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

export const ELEVENLABS_API = 'https://api.elevenlabs.io';
export const ELEVENLABS_TTS_TIMEOUT_MS = 180_000;
const charCost = (res: Response): Record<string, number> => {
  const reported: Record<string, number> = {};
  for (const h of ['character-cost', 'x-character-count', 'credits-used']) {
    const raw = res.headers.get(h);
    const v = Number(raw);
    if (raw !== null && Number.isFinite(v)) reported[h] = v;
  }
  return reported;
};
const numArray = (v: unknown): number[] | undefined => (Array.isArray(v) && v.every((n) => typeof n === 'number' && Number.isFinite(n)) ? (v as number[]) : undefined);
/** Character timings from either alignment object; undefined when absent or malformed. */
export function parseAlignment(raw: unknown): CharacterAlignment | undefined {
  const a = raw as { characters?: unknown; character_start_times_seconds?: unknown; character_end_times_seconds?: unknown } | null | undefined;
  if (!a || !Array.isArray(a.characters) || !a.characters.every((c) => typeof c === 'string')) return undefined;
  const starts = numArray(a.character_start_times_seconds);
  const ends = numArray(a.character_end_times_seconds);
  if (!starts || !ends || starts.length !== a.characters.length || ends.length !== a.characters.length) return undefined;
  return { characters: a.characters as string[], starts, ends };
}
/** Text to speech with character timings (`/with-timestamps`). Same error semantics as sounds. */
export function elevenLabsNarrationProvider(root: string, fetchImpl: typeof fetch = fetch): NarrationProvider {
  return {
    async synthesize(req) {
      let key: string;
      try {
        key = requireSecret(root, ELEVENLABS_KEY);
      } catch (e) {
        if (e instanceof GenerationError) throw new ProviderError(e.code, e.message, true);
        throw e;
      }
      const clean = (text: string) => scrub(text, [key]).slice(0, 300);
      const url = `${ELEVENLABS_API}/v1/text-to-speech/${encodeURIComponent(req.voiceId)}/with-timestamps?output_format=${encodeURIComponent(req.outputFormat)}`;
      let res: Response;
      try {
        res = await fetchImpl(url, {
          method: 'POST',
          headers: { 'xi-api-key': key, 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify({ text: req.text, model_id: req.modelId, ...(req.settings ? { voice_settings: req.settings } : {}) }),
          signal: AbortSignal.timeout(ELEVENLABS_TTS_TIMEOUT_MS),
        });
      } catch (e) {
        throw new ProviderError('ELEVENLABS_TRANSPORT', clean(String((e as Error)?.message ?? e)), false);
      }
      if (!res.ok) {
        const body = clean(await res.text().catch(() => ''));
        throw new ProviderError('ELEVENLABS_HTTP', `HTTP ${res.status}: ${body}`, res.status >= 400 && res.status < 500);
      }
      // The request succeeded and was charged: an unreadable body is an unknown outcome, not a clean failure.
      let json: { audio_base64?: unknown; alignment?: unknown; normalized_alignment?: unknown };
      try {
        json = (await res.json()) as typeof json;
      } catch (e) {
        throw new ProviderError('ELEVENLABS_TRANSPORT', clean(String((e as Error)?.message ?? e)), false);
      }
      if (typeof json.audio_base64 !== 'string' || json.audio_base64.length === 0) {
        throw new ProviderError('ELEVENLABS_BAD_RESPONSE', 'The response had no audio_base64.', false);
      }
      const audio = new Uint8Array(Buffer.from(json.audio_base64, 'base64'));
      const alignment = parseAlignment(json.alignment);
      return { audio, format: 'mp3', ...(alignment ? { alignment } : {}), reported: charCost(res) };
    },
  };
}
// ---------------------------------------------------------------------------- free, read-only lists
export interface VoiceInfo {
  voiceId: string;
  name: string;
  category?: string;
  description?: string;
  labels: Record<string, string>;
  previewUrl?: string;
}
export interface ModelInfo {
  modelId: string;
  name: string;
  canDoTts: boolean;
  description?: string;
}
async function getJson(root: string, path: string, fetchImpl: typeof fetch): Promise<unknown> {
  const key = requireSecret(root, ELEVENLABS_KEY);
  let res: Response;
  try {
    res = await fetchImpl(`${ELEVENLABS_API}${path}`, { headers: { 'xi-api-key': key, accept: 'application/json' }, signal: AbortSignal.timeout(30_000) });
  } catch (e) {
    throw new GenerationError('ELEVENLABS_TRANSPORT', scrub(String((e as Error)?.message ?? e), [key]).slice(0, 300));
  }
  if (!res.ok) throw new GenerationError('ELEVENLABS_HTTP', `HTTP ${res.status}: ${scrub(await res.text().catch(() => ''), [key]).slice(0, 200)}`);
  return res.json();
}
/** GET /v1/voices (free). */
export async function listVoices(root: string, fetchImpl: typeof fetch = fetch): Promise<VoiceInfo[]> {
  const j = (await getJson(root, '/v1/voices', fetchImpl)) as { voices?: Record<string, any>[] };
  return (j.voices ?? []).map((v) => ({
    voiceId: String(v.voice_id),
    name: String(v.name ?? ''),
    ...(v.category ? { category: String(v.category) } : {}),
    ...(v.description ? { description: String(v.description) } : {}),
    labels: Object.fromEntries(Object.entries((v.labels ?? {}) as Record<string, unknown>).map(([k, x]) => [k, String(x)])),
    ...(v.preview_url ? { previewUrl: String(v.preview_url) } : {}),
  }));
}
/** GET /v1/models (free). */
export async function listModels(root: string, fetchImpl: typeof fetch = fetch): Promise<ModelInfo[]> {
  const j = (await getJson(root, '/v1/models', fetchImpl)) as Record<string, any>[];
  return (Array.isArray(j) ? j : []).map((m) => ({ modelId: String(m.model_id), name: String(m.name ?? ''), canDoTts: m.can_do_text_to_speech === true, ...(m.description ? { description: String(m.description).slice(0, 160) } : {}) }));
}
