// Live character replies through the Gemini API (REST generateContent), replacing the Kiro CLI call.
// Request (Gemini API docs, generateContent reference):
//   POST https://generativelanguage.googleapis.com/v1beta/models/<model>:generateContent
//   header  x-goog-api-key: <GEMINI_API_KEY>   (read by code, never logged)
//   body    { systemInstruction:{parts:[{text}]}, contents:[{role:'user'|'model',parts:[{text}]}],
//             generationConfig:{ responseMimeType:'application/json', responseJsonSchema, temperature, maxOutputTokens,
//             thinkingConfig:{thinkingLevel:'MINIMAL'} } }
//   reply   candidates[0].content.parts[].text  (JSON text)
// Any failure resolves to `{ ok: false, code }`; the turn service then serves the pregenerated fallback line.
import { join } from 'node:path';
import { CONVERSATION_CONFIG as C } from '@wonderpages/shared';
import { readEnvValue, scrub } from '../generation/env';
import { CONVERSATION_RESPONSE_SCHEMA, type TurnPrompt } from './turnMessage';
export const GEMINI_KEY = 'GEMINI_API_KEY';
export const CONVERSATION_MODEL_ENV = 'CONVERSATION_MODEL';
export const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta';
/** Gemini 3.5 Flash-Lite: stable low-latency model; $0.30 / $2.50 per 1M input / output tokens (Gemini API pricing page). */
export const DEFAULT_CONVERSATION_MODEL = 'gemini-3.5-flash-lite';
/** Tried in order, only after a 404 or 400 from the previous model. */
export const CONVERSATION_MODEL_FALLBACKS: readonly string[] = ['gemini-3.1-flash-lite'];
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
/** Resolves with the parsed JSON object of the model's reply, or a neutral failure code. */
export type TurnRunner = (prompt: TurnPrompt) => Promise<{ ok: true; value: unknown } | { ok: false; code: string }>;
export type FetchFn = (url: string, init: RequestInit) => Promise<Response>;
export interface GeminiRunnerOptions {
  /** Repository root, used to find the key and model in the workspace `.env`. */
  root: string;
  fetchImpl?: FetchFn;
  timeoutMs?: number;
  model?: string;
}
/** `CONVERSATION_MODEL` (env or .env) first when valid, then the default and the fallbacks. */
export function conversationModels(root: string, override?: string): string[] {
  const wanted = override || process.env[CONVERSATION_MODEL_ENV] || readEnvValue(join(root, '.env'), CONVERSATION_MODEL_ENV);
  const first = wanted && MODEL_ID.test(wanted) ? [wanted] : [];
  return [...new Set([...first, DEFAULT_CONVERSATION_MODEL, ...CONVERSATION_MODEL_FALLBACKS])];
}
export function buildGeminiBody(prompt: TurnPrompt): Record<string, unknown> {
  return {
    systemInstruction: { parts: [{ text: prompt.system }] },
    contents: prompt.turns.map((t) => ({ role: t.role, parts: [{ text: t.text }] })),
    generationConfig: {
      responseMimeType: 'application/json',
      responseJsonSchema: CONVERSATION_RESPONSE_SCHEMA,
      temperature: 0.4,
      maxOutputTokens: 256,
      thinkingConfig: { thinkingLevel: 'MINIMAL' },
    },
  };
}
/** The JSON object in candidates[0] (thought parts skipped); undefined when absent or not JSON. */
export function parseGeminiReply(json: unknown): unknown {
  const parts = (json as { candidates?: { content?: { parts?: unknown } }[] } | null)?.candidates?.[0]?.content?.parts;
  if (!Array.isArray(parts)) return undefined;
  const text = parts
    .filter((p) => p && typeof p.text === 'string' && p.thought !== true)
    .map((p) => p.text as string)
    .join('');
  try {
    const v: unknown = JSON.parse(text);
    return v && typeof v === 'object' && !Array.isArray(v) ? v : undefined;
  } catch {
    return undefined;
  }
}
export function createGeminiRunner(opts: GeminiRunnerOptions): TurnRunner {
  const doFetch = opts.fetchImpl ?? ((url, init) => fetch(url, init));
  let good: string | undefined; // the model that last answered, so a 404 is not repeated on every turn
  return async (prompt) => {
    const key = process.env[GEMINI_KEY] || readEnvValue(join(opts.root, '.env'), GEMINI_KEY);
    if (!key) return { ok: false, code: 'NO_KEY' };
    const models = good ? [good] : conversationModels(opts.root, opts.model);
    const body = JSON.stringify(buildGeminiBody(prompt));
    const signal = AbortSignal.timeout(opts.timeoutMs ?? C.timeouts.geminiMs);
    for (const [i, model] of models.entries()) {
      let res: Response;
      let text: string;
      try {
        res = await doFetch(`${GEMINI_API_BASE}/models/${model}:generateContent`, {
          method: 'POST',
          headers: { 'x-goog-api-key': key, 'content-type': 'application/json' },
          body,
          signal,
        });
        text = await res.text();
      } catch (e) {
        const timedOut = signal.aborted;
        console.log(`[conversation] gemini ${timedOut ? 'timeout' : scrub(e instanceof Error ? e.message : 'network error', [key]).slice(0, 120)}`);
        return { ok: false, code: timedOut ? 'TIMEOUT' : 'NETWORK' };
      }
      if (!res.ok) {
        console.log(`[conversation] gemini http ${res.status} model=${model}`);
        if ((res.status === 404 || res.status === 400) && i < models.length - 1) {
          good = undefined;
          continue;
        }
        return { ok: false, code: `HTTP_${res.status}` };
      }
      let json: unknown;
      try {
        json = JSON.parse(text);
      } catch {
        return { ok: false, code: 'INVALID_JSON' };
      }
      const value = parseGeminiReply(json);
      if (value === undefined) return { ok: false, code: 'INVALID_JSON' };
      good = model;
      return { ok: true, value };
    }
    return { ok: false, code: 'NO_MODEL' };
  };
}
