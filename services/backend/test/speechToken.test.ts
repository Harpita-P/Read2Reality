// Unit tests for the Token_Endpoint handler with a mocked upstream fetch and a temp repo root.
import { mkdtempSync, rmSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSpeechTokenHandler } from '../src/serving/speechToken';

const KEY = 'fake-key-1234567890';
let root: string;
let saved: string | undefined;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'speech-token-'));
  saved = process.env.ELEVENLABS_API_KEY;
  process.env.ELEVENLABS_API_KEY = KEY;
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  if (saved === undefined) delete process.env.ELEVENLABS_API_KEY;
  else process.env.ELEVENLABS_API_KEY = saved;
});

async function call(method: string, fetchImpl: typeof fetch) {
  const out = { status: 0, headers: {} as Record<string, unknown>, body: '' };
  const res = {
    writeHead(status: number, headers: Record<string, unknown>) {
      out.status = status;
      out.headers = headers;
    },
    end(text: string) {
      out.body = text;
    },
  } as unknown as ServerResponse;
  await createSpeechTokenHandler({ root, fetch: fetchImpl })({ method } as IncomingMessage, res);
  return out;
}

describe('speech token handler', () => {
  it('returns only { token } with no-store and sends the key upstream only', async () => {
    const f = vi.fn(async () => new Response(JSON.stringify({ token: 'sutkn_abc', extra: 1 }), { status: 200 }));
    const r = await call('POST', f as unknown as typeof fetch);
    expect(r.status).toBe(200);
    expect(JSON.parse(r.body)).toEqual({ token: 'sutkn_abc' });
    expect(r.headers['Cache-Control']).toBe('no-store');
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.elevenlabs.io/v1/single-use-token/realtime_scribe');
    expect((init.headers as Record<string, string>)['xi-api-key']).toBe(KEY);
  });

  it('rejects non-POST with 405 and does not call upstream', async () => {
    const f = vi.fn();
    const r = await call('GET', f as unknown as typeof fetch);
    expect(r.status).toBe(405);
    expect(JSON.parse(r.body).error.code).toBe('METHOD_NOT_ALLOWED');
    expect(f).not.toHaveBeenCalled();
  });

  it('maps provider errors and network failures to a neutral error without the key', async () => {
    const bad = vi.fn(async () => new Response(`denied for ${KEY}`, { status: 401 }));
    const r1 = await call('POST', bad as unknown as typeof fetch);
    const boom = vi.fn(async () => {
      throw new Error(`timeout using ${KEY}`);
    });
    const r2 = await call('POST', boom as unknown as typeof fetch);
    for (const r of [r1, r2]) {
      expect(r.status).toBe(502);
      expect(JSON.parse(r.body).error.code).toBe('SPEECH_UNAVAILABLE');
      expect(r.body).not.toContain(KEY);
    }
  });

  it('returns MISSING_CREDENTIAL without calling upstream when no key is set', async () => {
    delete process.env.ELEVENLABS_API_KEY;
    const f = vi.fn();
    const r = await call('POST', f as unknown as typeof fetch);
    expect(r.status).toBe(503);
    expect(JSON.parse(r.body).error.code).toBe('MISSING_CREDENTIAL');
    expect(f).not.toHaveBeenCalled();
  });
});
