// Pairing store: the token lives in localStorage (shared by every tab of this browser) and is only trusted after the
// server accepted it. The API mints a new token at every start, so a stored token is checked with GET /api/session.
// Storage and fetch are injected so the logic is testable without a browser.
export const TOKEN_KEY = 'r2r.token';
export const SESSION_KEY = 'r2r.session';

export type PairingState =
  | { phase: 'idle' }
  | { phase: 'checking' }
  | { phase: 'valid'; serverSession: string }
  | { phase: 'unpaired'; reason?: 'expired' }
  | { phase: 'unreachable' };

export type CheckResult = { kind: 'valid'; serverSession: string } | { kind: 'unauthorized' } | { kind: 'unreachable' };

export interface PairingDeps {
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
  /** Previous per-tab storage, read once to migrate an older token. */
  legacyStorage?: Pick<Storage, 'getItem' | 'removeItem'>;
  fetchFn: (input: string, init?: RequestInit) => Promise<Response>;
}

export function createPairing(deps: PairingDeps) {
  const { storage, fetchFn } = deps;
  let state: PairingState = { phase: 'idle' };
  let inflight: Promise<CheckResult> | undefined;
  let initOnce: Promise<void> | undefined;
  const listeners = new Set<() => void>();
  const set = (s: PairingState) => { state = s; listeners.forEach((l) => l()); };

  function migrate(): void {
    try {
      const old = deps.legacyStorage?.getItem(TOKEN_KEY);
      if (old && !storage.getItem(TOKEN_KEY)) storage.setItem(TOKEN_KEY, old);
      if (old) deps.legacyStorage?.removeItem(TOKEN_KEY);
    } catch { /* storage unavailable */ }
  }
  const getToken = (): string | null => { try { return storage.getItem(TOKEN_KEY); } catch { return null; } };
  const setToken = (t: string): void => { storage.setItem(TOKEN_KEY, t); };
  const clearToken = (): void => { storage.removeItem(TOKEN_KEY); storage.removeItem(SESSION_KEY); };

  /** One call to /api/session with `token`. Never fires the app-wide 401 event (this is the check itself). */
  async function check(token: string): Promise<CheckResult> {
    let res: Response;
    try {
      res = await fetchFn('/api/session', { headers: { accept: 'application/json', authorization: `Bearer ${token}` } });
    } catch { return { kind: 'unreachable' }; }
    if (res.status === 401) return { kind: 'unauthorized' };
    if (!res.ok) return { kind: 'unreachable' }; // proxy 502/504 while the API restarts is not a verdict on the token
    try {
      const body = (await res.json()) as { valid?: unknown; serverSession?: unknown };
      if (body.valid === true && typeof body.serverSession === 'string') return { kind: 'valid', serverSession: body.serverSession };
    } catch { /* not our API */ }
    return { kind: 'unreachable' };
  }

  /** Validates the stored token. Concurrent callers share one request. */
  function validateStored(): Promise<CheckResult> {
    const token = getToken();
    if (!token) return Promise.resolve({ kind: 'unauthorized' });
    inflight ??= check(token).finally(() => { inflight = undefined; });
    return inflight;
  }

  function apply(r: CheckResult, keepOnUnreachable: boolean): void {
    if (r.kind === 'valid') { storage.setItem(SESSION_KEY, r.serverSession); set({ phase: 'valid', serverSession: r.serverSession }); }
    else if (r.kind === 'unauthorized') { clearToken(); set({ phase: 'unpaired', reason: 'expired' }); }
    else if (!keepOnUnreachable) set({ phase: 'unreachable' });
  }

  return {
    getState: () => state,
    subscribe: (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; },
    getToken, setToken, clearToken,

    /** `?pair=<token>` always replaces the stored token and forces a fresh validation. */
    adopt(token: string): void { setToken(token); initOnce = undefined; set({ phase: 'idle' }); },

    /** App start: validate the stored token once. */
    init(force = false): Promise<void> {
      migrate();
      if (force) initOnce = undefined;
      initOnce ??= (async () => {
        if (!getToken()) { set({ phase: 'unpaired' }); return; }
        set({ phase: 'checking' });
        apply(await validateStored(), false);
      })();
      return initOnce;
    },

    /**
     * A request came back 401. Re-check before discarding anything: only a 401 from /api/session wipes the pairing,
     * and a network failure keeps it. The state stays 'valid' while the check runs, so screens are not unmounted.
     */
    async onUnauthorized(): Promise<void> {
      if (state.phase !== 'valid') return;
      apply(await validateStored(), true);
    },

    /** Manual code entry: the code is stored only after the server accepts it. */
    async submit(code: string): Promise<'ok' | 'invalid' | 'unreachable'> {
      const token = code.trim();
      if (!token) return 'invalid';
      const r = await check(token);
      if (r.kind === 'valid') { setToken(token); apply(r, false); return 'ok'; }
      return r.kind === 'unauthorized' ? 'invalid' : 'unreachable';
    },
  };
}

export type Pairing = ReturnType<typeof createPairing>;

/** Moves `?pair=<token>` out of a URL. Returns the token (if any) and the URL without it. */
export function extractPairParam(href: string): { token?: string; cleaned?: string } {
  const url = new URL(href);
  const t = url.searchParams.get('pair');
  if (t === null) return {};
  url.searchParams.delete('pair');
  const cleaned = url.pathname + (url.search || '') + url.hash;
  return t.trim() ? { token: t.trim(), cleaned } : { cleaned };
}
