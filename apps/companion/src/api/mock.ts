// DEV-ONLY mock API for local UI work when the real API is unreachable. Never imported in production builds
// (main.tsx imports it behind `import.meta.env.DEV`) and never used for the Crew visualization (Task 5, real SSE only).
// The sample text below is placeholder UI data for development, not product content.
import { setMockActive } from './devMode';
import { pairing } from './client';
import type { JobSnapshot, StoredPage } from './types';

interface MockPage { sentences: string[]; entries: unknown[]; hasImage: boolean; title?: string }
const pages = new Map<string, MockPage>();
const jobs = new Map<string, JobSnapshot>();
const key = (b: string, p: string) => `${b}/${p}`;
const now = () => new Date().toISOString();
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const SAMPLE_VOICES = [
  { voiceId: 'mock-1', name: 'Sample Voice A', description: 'Warm and gentle (mock)', labels: { gender: 'female' } },
  { voiceId: 'mock-2', name: 'Sample Voice B', description: 'Calm and clear (mock)', labels: { gender: 'male' } },
  { voiceId: 'mock-3', name: 'Sample Voice C', description: 'Bright and playful (mock)', labels: {} },
];

async function handle(method: string, url: URL, init?: RequestInit): Promise<Response> {
  const path = url.pathname;
  await wait(250);
  if (path === '/api/session') return reply(200, { valid: true, serverSession: 'dev-mock', startedAt: now() });
  if (path === '/api/jobs' && method === 'GET') return reply(200, [...jobs.values()]);
  if (path === '/api/page-reader/status') return reply(200, { configured: true, model: 'dev-mock' });
  if (path === '/api/page-reader/read' && method === 'POST') {
    await wait(900);
    return reply(200, {
      model: 'dev-mock',
      result: {
        sentences: [{ text: 'DEV MOCK sentence one.' }, { text: 'DEV MOCK sentence two, with a second idea.' }, { text: 'DEV MOCK sentence three.' }],
        visuals: [{ subject: 'sample subject', kind: 'character', attributes: { colors: ['red'], features: ['round'] }, confidence: 0.8 }],
        warnings: ['This is mock data from the dev-only mock layer.'],
      },
    });
  }
  if (path === '/api/voices') return reply(200, SAMPLE_VOICES);
  if (path === '/api/jobs' && method === 'POST') {
    const body = JSON.parse(String(init?.body ?? '{}')) as { input?: { kind?: JobSnapshot['input']['kind'] }; features?: Record<string, boolean> };
    const id = `job-mock${jobs.size + 1}`;
    const job: JobSnapshot = {
      id, bookId: `mock-book-${jobs.size + 1}`, pageId: 'page-1', mode: 'crew', status: 'created', phase: 'plan',
      input: { kind: body.input?.kind ?? 'text' }, features: body.features ?? {}, createdAt: now(), updatedAt: now(),
    };
    jobs.set(id, job);
    return reply(201, job);
  }
  const jm = /^\/api\/jobs\/([^/]+)(?:\/(plan|cancel))?$/.exec(path);
  if (jm) {
    const job = jobs.get(jm[1]!);
    if (!job) return reply(404, { error: { code: 'NOT_FOUND', message: 'No such job.' } });
    if (jm[2] === 'plan') job.status = 'planning';
    if (jm[2] === 'cancel') job.status = 'cancelled';
    return reply(200, job);
  }
  const sm = /^\/api\/stories\/([^/]+)\/([^/]+)(?:\/(image|text|context))?$/.exec(path);
  if (sm) {
    const k = key(sm[1]!, sm[2]!);
    const page = pages.get(k) ?? { sentences: [], entries: [], hasImage: false };
    pages.set(k, page);
    const action = sm[3];
    if (!action) {
      const out: StoredPage = {
        bookId: sm[1]!, pageId: sm[2]!, story: page.sentences.join(' ') || null, sentences: page.sentences, title: page.title ?? null,
        visualContext: page.entries.length ? { entries: page.entries as never } : null, hasImage: page.hasImage, imageType: null, draft: null,
      };
      return reply(200, out);
    }
    if (action === 'image') { page.hasImage = method === 'POST'; return reply(200, method === 'POST' ? { stored: true, imageType: 'image/jpeg', bytes: 1 } : { deleted: true }); }
    const body = JSON.parse(String(init?.body ?? '{}')) as { sentences?: string[]; text?: string; entries?: unknown[] };
    if (action === 'text') {
      page.sentences = body.sentences ?? (body.text ?? '').split(/(?<=[.!?])\s+/).map((s) => s.trim()).filter(Boolean);
      return reply(200, { stored: true, sentences: page.sentences });
    }
    page.entries = body.entries ?? [];
    return reply(200, { stored: page.entries.length > 0 });
  }
  return reply(404, { error: { code: 'NOT_FOUND', message: 'Not mocked.' } });
}

/** Installs the mock when `/api/health` is unreachable. Returns true if installed. */
export async function maybeInstallMock(): Promise<boolean> {
  const real = window.fetch.bind(window);
  let up = false;
  try {
    const r = await real('/api/health', { signal: AbortSignal.timeout(2500) });
    up = r.ok;
  } catch { /* unreachable */ }
  if (up) return false;
  setMockActive(true);
  if (!pairing.getToken()) pairing.setToken('dev-mock-token');
  window.fetch = (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, window.location.href);
    if (!url.pathname.startsWith('/api/')) return real(input, init);
    return handle((init?.method ?? 'GET').toUpperCase(), url, init);
  };
  console.warn('[Read2Reality] API unreachable: using the DEV-ONLY mock API.');
  return true;
}
