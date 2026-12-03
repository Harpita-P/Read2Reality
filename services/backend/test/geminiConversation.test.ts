// Gemini conversation runner and its turn-service wiring, with mocked fetch only (no real calls).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CONVERSATION_CONFIG as C, type CharacterPersona } from '@wonderpages/shared';
import { buildTurnPrompt, createGeminiRunner, createTurnService, CONVERSATION_MODEL_ENV, DEFAULT_CONVERSATION_MODEL, GEMINI_KEY } from '../src/conversation';
import type { NarrationProvider } from '../src/generation/providers';
const KEY = 'gem-secret-key-123456';
const persona: CharacterPersona = {
  entityRef: 'bat', name: 'Bo', storyContext: 'A bat.', attributes: [], personality: 'kind', style: 'gentle', knowledgeDomains: [], boundaries: [],
  voice: { voiceId: 'v1', modelId: 'm1', description: 'soft', settings: { speed: 0.9, stability: 0.5, similarityBoost: 0.7, style: 0.2 } },
  greeting: 'Hi!',
};
const reply = (obj: unknown, status = 200) => new Response(JSON.stringify(status === 200 ? { candidates: [{ content: { parts: [{ text: JSON.stringify(obj) }] } }] } : { error: { message: `bad ${KEY}` } }), { status });
let root: string;
const saved: Record<string, string | undefined> = {};
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'gemconv-'));
  for (const k of [GEMINI_KEY, CONVERSATION_MODEL_ENV]) saved[k] = process.env[k];
  process.env[GEMINI_KEY] = KEY;
  delete process.env[CONVERSATION_MODEL_ENV];
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  for (const [k, v] of Object.entries(saved)) (v === undefined ? delete process.env[k] : (process.env[k] = v));
});
const prompt = () => buildTurnPrompt(persona, 'A bat in a barn.', ['Bats sleep in the day.'], 'What do you eat?', [{ role: 'child', text: 'hi' }, { role: 'character', text: 'Hello!' }]);
describe('gemini runner', () => {
  it('sends the documented request and returns the parsed JSON', async () => {
    const f = vi.fn(async () => reply({ answer: 'I eat bugs.', onTopic: true }));
    const r = await createGeminiRunner({ root, fetchImpl: f })(prompt());
    expect(r).toEqual({ ok: true, value: { answer: 'I eat bugs.', onTopic: true } });
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`https://generativelanguage.googleapis.com/v1beta/models/${DEFAULT_CONVERSATION_MODEL}:generateContent`);
    expect((init.headers as Record<string, string>)['x-goog-api-key']).toBe(KEY);
    expect(url).not.toContain(KEY);
    const body = JSON.parse(init.body as string);
    expect(body.systemInstruction.parts[0].text).toContain('<persona>');
    expect(body.contents.map((c: { role: string }) => c.role)).toEqual(['user', 'model', 'user']);
    expect(body.contents[2].parts[0].text).toContain('<child_question>');
    expect(body.generationConfig).toMatchObject({ responseMimeType: 'application/json', temperature: 0.4, maxOutputTokens: 256, thinkingConfig: { thinkingLevel: 'MINIMAL' } });
    expect(body.generationConfig.responseJsonSchema.required).toEqual(['answer', 'onTopic']);
    expect(init.body).not.toContain(KEY);
  });
  it('honours CONVERSATION_MODEL and tries the fallback list only on 404/400', async () => {
    process.env[CONVERSATION_MODEL_ENV] = 'gemini-custom';
    const urls: string[] = [];
    const f = vi.fn(async (u: string) => {
      urls.push(u);
      return urls.length < 3 ? reply({}, urls.length === 1 ? 404 : 400) : reply({ answer: 'I am Bo.', onTopic: true });
    });
    const run = createGeminiRunner({ root, fetchImpl: f });
    expect((await run(prompt())).ok).toBe(true);
    expect(urls.map((u) => u.split('/models/')[1]!.split(':')[0])).toEqual(['gemini-custom', DEFAULT_CONVERSATION_MODEL, 'gemini-3.1-flash-lite']);
    await run(prompt());
    expect(urls[3]).toContain('gemini-3.1-flash-lite'); // remembers the working model
  });
  it.each([
    ['server error', async () => reply({}, 500), 'HTTP_500'],
    ['rate limit', async () => reply({}, 429), 'HTTP_429'],
    ['invalid JSON', async () => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'not json' }] } }] })), 'INVALID_JSON'],
    ['no candidates', async () => new Response('{}'), 'INVALID_JSON'],
    ['network error', async () => Promise.reject(new Error(`down ${KEY}`)), 'NETWORK'],
  ] as const)('fails neutrally on %s without leaking the key', async (_n, impl, code) => {
    const lines: string[] = [];
    const spy = vi.spyOn(console, 'log').mockImplementation((m: unknown) => void lines.push(String(m)));
    try {
      const r = await createGeminiRunner({ root, fetchImpl: impl as never })(prompt());
      expect(r).toEqual({ ok: false, code });
    } finally {
      spy.mockRestore();
    }
    expect(lines.join('\n')).not.toContain(KEY);
  });
  it('times out and reports a missing key without any request', async () => {
    const slow = vi.fn((_u: string, init: RequestInit) => new Promise<Response>((_, rej) => init.signal!.addEventListener('abort', () => rej(new Error('aborted')))));
    expect(await createGeminiRunner({ root, fetchImpl: slow as never, timeoutMs: 20 })(prompt())).toEqual({ ok: false, code: 'TIMEOUT' });
    delete process.env[GEMINI_KEY];
    const f = vi.fn();
    expect(await createGeminiRunner({ root, fetchImpl: f as never })(prompt())).toEqual({ ok: false, code: 'NO_KEY' });
    expect(f).not.toHaveBeenCalled();
  });
});
describe('turn service with Gemini', () => {
  const audio = (text: string) => ({ text, audioPath: 'narration/x.mp3', words: [], durationSeconds: 1 });
  function setup() {
    mkdirSync(join(root, '.generation', 'b1'), { recursive: true });
    writeFileSync(join(root, '.generation', 'b1', 'run.json'), JSON.stringify({
      bookId: 'b1', budget: { maxMeshyCredits: 0, maxSounds: 0, maxAttemptsPerRequirement: 2, maxConcurrency: 2 }, approvals: { meshy: false, elevenlabs: false },
      meshy: { aiModel: 'm', estimatedPreviewCredits: 1, estimatedRefineCredits: 1 },
      conversation: { enabled: true, approved: true, enabledPages: ['p1'], maxConversationTurnsPerSession: 2, maxConversationTurnsPerCharacter: 5, maxConversationTtsCharacters: 2000 },
    }));
    mkdirSync(join(root, 'experiences', 'b1', 'p1'), { recursive: true });
    writeFileSync(join(root, 'experiences', 'b1', 'p1', 'experience.json'), JSON.stringify({ characters: [{ persona, greeting: audio('Hi!'), fallback: audio(C.fallbackAnswer), enabled: true }] }));
  }
  const make = (impl: () => Promise<Response>) => {
    setup();
    let tts = 0;
    const provider: NarrationProvider = { async synthesize() { tts++; return { audio: new Uint8Array(1600), format: 'mp3', reported: {} }; } };
    let t = 0;
    const f = vi.fn(impl);
    const service = createTurnService({ root, runner: createGeminiRunner({ root, fetchImpl: f as never }), tts: provider, now: () => (t += 10_000) });
    return { service, f, tts: () => tts };
  };
  const req = { bookId: 'b1', pageId: 'p1', characterId: 'bat', question: 'What do you eat?' };
  it('passes a valid reply through validation and caches identical answers', async () => {
    const { service, f, tts } = make(async () => reply({ answer: 'I eat yummy bugs at night.', onTopic: true }));
    expect(await service.turn(req)).toMatchObject({ answer: 'I eat yummy bugs at night.', fallback: false, cached: false });
    expect(await service.turn(req)).toMatchObject({ cached: true });
    expect(f).toHaveBeenCalledTimes(2);
    expect(tts()).toBe(1);
  });
  it.each([
    ['over-length', () => reply({ answer: Array.from({ length: 40 }, () => 'I run').join(' '), onTopic: true })],
    ['unsafe', () => reply({ answer: 'I will visit https://x.example now.', onTopic: true })],
    ['off topic', () => reply({ answer: 'I like bugs.', onTopic: false })],
    ['http error', () => reply({}, 500)],
    ['network error', () => Promise.reject(new Error(`down ${KEY}`))],
  ] as const)('falls back on %s with no TTS', async (_n, impl) => {
    const { service, tts } = make(impl as never);
    const r = await service.turn(req);
    expect(r).toMatchObject({ fallback: true, answer: C.fallbackAnswer });
    expect(JSON.stringify(r)).not.toContain(KEY);
    expect(tts()).toBe(0);
  });
  it('falls back without a key and applies the per-session limit without calling Gemini', async () => {
    delete process.env[GEMINI_KEY];
    const a = make(async () => reply({ answer: 'I eat bugs.', onTopic: true }));
    expect(await a.service.turn(req)).toMatchObject({ fallback: true });
    expect(a.f).not.toHaveBeenCalled();
    process.env[GEMINI_KEY] = KEY;
    const { service, f } = make(async () => reply({ answer: 'I eat yummy bugs at night.', onTopic: true }));
    await service.turn(req);
    await service.turn(req);
    expect(await service.turn(req)).toMatchObject({ limit: true, answer: C.limitMessage });
    expect(f).toHaveBeenCalledTimes(2);
  });
});
