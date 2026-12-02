import { describe, expect, it } from 'vitest';
import { SESSION_KEY, TOKEN_KEY, createPairing, extractPairParam } from './pairing';

const mem = (init: Record<string, string> = {}) => {
  const m = new Map(Object.entries(init));
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
};
type Reply = number | 'network';
const api = (replies: Reply[] | ((auth: string | null) => Reply)) => {
  const calls: (string | null)[] = [];
  const fetchFn = async (_u: string, init?: RequestInit) => {
    const auth = (init?.headers as Record<string, string> | undefined)?.authorization ?? null;
    calls.push(auth);
    const r = typeof replies === 'function' ? replies(auth) : replies[Math.min(calls.length - 1, replies.length - 1)]!;
    if (r === 'network') throw new TypeError('fetch failed');
    return new Response(r === 200 ? JSON.stringify({ valid: true, serverSession: 's1', startedAt: 'x' }) : '{}', { status: r });
  };
  return { fetchFn, calls };
};

describe('pairing', () => {
  it('accepts a stored token the server confirms', async () => {
    const storage = mem({ [TOKEN_KEY]: 'tok' });
    const p = createPairing({ storage, ...api([200]) });
    await p.init();
    expect(p.getState()).toEqual({ phase: 'valid', serverSession: 's1' });
    expect(storage.getItem(SESSION_KEY)).toBe('s1');
  });
  it('drops a stale token (401) and shows the expired reason', async () => {
    const storage = mem({ [TOKEN_KEY]: 'old' });
    const p = createPairing({ storage, ...api([401]) });
    await p.init();
    expect(p.getState()).toEqual({ phase: 'unpaired', reason: 'expired' });
    expect(storage.getItem(TOKEN_KEY)).toBeNull();
  });
  it('keeps the token and offers a retry when the server is unreachable', async () => {
    const storage = mem({ [TOKEN_KEY]: 'tok' });
    const a = api(['network', 502, 200]);
    const p = createPairing({ storage, ...a });
    await p.init();
    expect(p.getState().phase).toBe('unreachable');
    expect(storage.getItem(TOKEN_KEY)).toBe('tok');
    await p.init(true); // 502 from a proxy with nothing behind it
    expect(p.getState().phase).toBe('unreachable');
    await p.init(true);
    expect(p.getState().phase).toBe('valid');
  });
  it('without a token goes to pairing without calling the server', async () => {
    const a = api([200]);
    const p = createPairing({ storage: mem(), ...a });
    await p.init();
    expect(p.getState()).toEqual({ phase: 'unpaired' });
    expect(a.calls).toHaveLength(0);
  });
  it('?pair= replaces the stored token and is validated', async () => {
    const storage = mem({ [TOKEN_KEY]: 'old' });
    const a = api((auth) => (auth === 'Bearer new' ? 200 : 401));
    const p = createPairing({ storage, ...a });
    p.adopt('new');
    await p.init();
    expect(a.calls).toEqual(['Bearer new']);
    expect(p.getState().phase).toBe('valid');
    expect(storage.getItem(TOKEN_KEY)).toBe('new');
    expect(extractPairParam('https://h:5174/generate?x=1&pair=abc%20#t')).toEqual({ token: 'abc', cleaned: '/generate?x=1#t' });
  });
  it('a stray 401 does not wipe a pairing the server still accepts, and concurrent 401s share one check', async () => {
    const storage = mem({ [TOKEN_KEY]: 'tok' });
    const a = api([200]);
    const p = createPairing({ storage, ...a });
    await p.init();
    const before = a.calls.length;
    await Promise.all([p.onUnauthorized(), p.onUnauthorized(), p.onUnauthorized()]);
    expect(a.calls.length - before).toBe(1);
    expect(p.getState().phase).toBe('valid');
    expect(storage.getItem(TOKEN_KEY)).toBe('tok');
  });
  it('a 401 confirmed by /api/session clears the pairing; a network failure keeps it', async () => {
    const s1 = mem({ [TOKEN_KEY]: 'tok' });
    const p1 = createPairing({ storage: s1, ...api([200, 401]) });
    await p1.init();
    await p1.onUnauthorized();
    expect(p1.getState()).toEqual({ phase: 'unpaired', reason: 'expired' });
    expect(s1.getItem(TOKEN_KEY)).toBeNull();
    const s2 = mem({ [TOKEN_KEY]: 'tok' });
    const p2 = createPairing({ storage: s2, ...api([200, 'network']) });
    await p2.init();
    await p2.onUnauthorized();
    expect(p2.getState().phase).toBe('valid');
    expect(s2.getItem(TOKEN_KEY)).toBe('tok');
  });
  it('manual entry stores the code only after the server accepts it', async () => {
    const storage = mem();
    const p = createPairing({ storage, ...api((auth) => (auth === 'Bearer good' ? 200 : 401)) });
    expect(await p.submit('bad')).toBe('invalid');
    expect(storage.getItem(TOKEN_KEY)).toBeNull();
    expect(await p.submit(' good ')).toBe('ok');
    expect(storage.getItem(TOKEN_KEY)).toBe('good');
    expect(await createPairing({ storage: mem(), ...api(['network']) }).submit('x')).toBe('unreachable');
  });
  it('moves a token left in per-tab storage by the older build', async () => {
    const storage = mem();
    const p = createPairing({ storage, legacyStorage: mem({ [TOKEN_KEY]: 'legacy' }), ...api([200]) });
    await p.init();
    expect(storage.getItem(TOKEN_KEY)).toBe('legacy');
    expect(p.getState().phase).toBe('valid');
  });
});
