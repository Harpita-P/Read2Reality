// Api_Server security: Pairing_Token Bearer auth, Origin/Host allowlist, rate limits, Approval_Nonce helpers.
//
// Threat model note: both Vite dev servers proxy `/api`, so every request reaches this server from
// 127.0.0.1 and the API cannot tell the phone from the headset. Therefore:
//  - POST /api/progress/:book/:page is open too (outcomes only; reads and deletes need the token);
//  - GET /api/experiences/**, GET /api/conversation/audio/** and the Quest-side POSTs to /api/speech/token
//    and /api/conversation/turn stay open exactly as before (the headset has no Pairing_Token);
//  - everything that writes, every /api/jobs/** route (including SSE) and /api/previews/sign need the token;
//  - mutating routes also pass the Origin/Host allowlist, which stops other web pages and DNS rebinding.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { networkInterfaces } from 'node:os';
import { ApiError } from './router';

export const COMPANION_PORT = 5174;
export const RUNTIME_PORT = 5173;

/** Quest-side POSTs that predate the API server; they stay token-free (see the note above). */
const OPEN_POSTS = new Set(['/api/speech/token', '/api/conversation/turn']);

export function newToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

/** Constant-time string comparison (hashes first so lengths do not leak). */
export function safeEqual(a: string, b: string): boolean {
  const ha = createHash('sha256').update(a).digest();
  const hb = createHash('sha256').update(b).digest();
  return timingSafeEqual(ha, hb);
}

export const isMutating = (method: string): boolean => method !== 'GET' && method !== 'HEAD';

/** Whether a request needs the Pairing_Token. Central so registered and mounted routes follow one rule. */
export function requiresAuth(method: string, path: string): boolean {
  if (path === '/api/jobs' || path.startsWith('/api/jobs/')) return true;
  if (path === '/api/previews/sign' || path === '/api/voices' || path === '/api/session') return true; // /api/session: lets the companion check a stored token
  if (path === '/api/stories' || path.startsWith('/api/stories/')) return true; // story text and uploads are private, reads included
  // Progress: the Quest POST is open (no token on the headset; known limitation, see progress/handler.ts); reads and deletes need it.
  if (path === '/api/progress' || path.startsWith('/api/progress/')) return !(method === 'POST' && /^\/api\/progress\/[^/]+\/[^/]+$/.test(path));
  if (OPEN_POSTS.has(path)) return false;
  return isMutating(method);
}

/** Pulls the presented token: `Authorization: Bearer`, or `?token=` for the SSE events route only. */
export function presentedToken(req: IncomingMessage, url: URL): string | undefined {
  const h = req.headers.authorization;
  const m = h ? /^Bearer\s+(\S+)$/i.exec(h) : null;
  if (m) return m[1];
  if (req.method === 'GET' && /^\/api\/jobs\/[^/]+\/events$/.test(url.pathname)) return url.searchParams.get('token') ?? undefined;
  return undefined;
}

export function checkBearer(req: IncomingMessage, url: URL, expected: string): void {
  const token = presentedToken(req, url);
  if (!token || !safeEqual(token, expected)) {
    throw new ApiError(401, 'UNAUTHORIZED', 'A valid pairing token is required.', { 'WWW-Authenticate': 'Bearer' });
  }
}

export function lanAddresses(): string[] {
  const out: string[] = [];
  for (const list of Object.values(networkInterfaces())) {
    for (const i of list ?? []) if (i.family === 'IPv4' && !i.internal) out.push(i.address);
  }
  // Private ranges first, so the printed URL is the one a phone can reach.
  const priv = (a: string) => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a);
  return out.sort((a, b) => Number(priv(b)) - Number(priv(a)));
}

/** Allowed `host:port` pairs for Origin and Host on mutating routes. */
export function allowedHosts(apiPort: number, lan: readonly string[] = lanAddresses()): Set<string> {
  const names = ['localhost', '127.0.0.1', '[::1]', ...lan];
  const ports = [COMPANION_PORT, RUNTIME_PORT, apiPort];
  return new Set(names.flatMap((n) => ports.map((p) => `${n}:${p}`)));
}

/** Host is required and must be allowlisted; Origin, when present, must be http(s) on an allowlisted host:port. */
export function checkOriginHost(req: IncomingMessage, allowed: Set<string>): void {
  const host = (req.headers.host ?? '').toLowerCase();
  if (!allowed.has(host)) throw new ApiError(403, 'FORBIDDEN_HOST', 'This host is not allowed.');
  const origin = req.headers.origin;
  if (origin === undefined) return;
  let u: URL;
  try {
    u = new URL(origin);
  } catch {
    throw new ApiError(403, 'FORBIDDEN_ORIGIN', 'This origin is not allowed.');
  }
  const port = u.port || (u.protocol === 'https:' ? '443' : '80');
  if ((u.protocol !== 'http:' && u.protocol !== 'https:') || !allowed.has(`${u.hostname}:${port}`.toLowerCase())) {
    throw new ApiError(403, 'FORBIDDEN_ORIGIN', 'This origin is not allowed.');
  }
}

/** Fixed-window in-memory limiter keyed by caller and route group. */
export class RateLimiter {
  private hits = new Map<string, { count: number; resetAt: number }>();
  constructor(private now: () => number = Date.now) {}
  /** Throws 429 when `key` exceeded `limit` in the current window. */
  hit(key: string, limit: number, windowMs = 60_000): void {
    const t = this.now();
    if (this.hits.size > 2000) for (const [k, v] of this.hits) if (v.resetAt <= t) this.hits.delete(k);
    let e = this.hits.get(key);
    if (!e || e.resetAt <= t) {
      e = { count: 0, resetAt: t + windowMs };
      this.hits.set(key, e);
    }
    if (++e.count > limit) {
      const retry = Math.max(1, Math.ceil((e.resetAt - t) / 1000));
      throw new ApiError(429, 'RATE_LIMITED', 'Too many requests. Try again shortly.', { 'Retry-After': String(retry) });
    }
  }
}

/** Per-minute limits by route group. */
export const RATE_LIMITS: Record<string, number> = { jobs: 600, stories: 60, previews: 600, session: 120, write: 120, progress: 240, 'auth-fail': 20 };

export function routeGroup(path: string): string {
  const g = path.split('/')[2] ?? '';
  return g === 'jobs' || g === 'stories' || g === 'previews' || g === 'session' || g === 'progress' ? g : 'write';
}
