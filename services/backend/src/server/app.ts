// Api_Server assembly: security pipeline, routes, and the three existing handlers mounted unchanged.
// Routes: /api/health, /api/progress/**, /api/session (Bearer check), /api/quest/*, /api/previews/*, /api/jobs/**, /api/stories/**, /api/page-reader/*, plus the legacy handlers.
// Pipeline per request: Origin/Host (mutating) -> rate limit -> Bearer (see requiresAuth) -> body limit -> handler.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { createConversationHandler, type ConversationHandler } from '../conversation/handler';
import { requireSecret } from '../generation/env';
import { JobEventHub, registerEventRoutes } from '../events/hub';
import type { VoiceInfo } from '../generation/elevenLabs';
import { JobManager, registerJobRoutes, type JobManagerOptions } from '../jobs';
import { pipelineOptions, registerPipelineRoutes, type PipelineRef } from '../jobs/pipeline';
import { createPageReaderHandler, type PageReaderHandlerOptions } from '../pagereader/handler';
import { registerProgressRoutes } from '../progress';
import { createStoriesHandler } from '../stories/handler';
import { IMAGE_LIMIT } from './router';
import { createExperienceHandler } from '../serving/experienceServer';
import { createSpeechTokenHandler } from '../serving/speechToken';
import { registerExperienceMetaRoutes } from '../serving/meta';
import { createPreviewSigner, sendPreviewFile, type PreviewSigner } from './previews';
import { ApiError, JSON_LIMIT, readJson, Router, sendError, sendJson } from './router';
import { allowedHosts, checkBearer, checkOriginHost, COMPANION_PORT, isMutating, lanAddresses, RATE_LIMITS, RateLimiter, requiresAuth, routeGroup, RUNTIME_PORT } from './security';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface ApiServerOptions {
  root: string;
  port: number;
  token: string;
  /** Random id for this server run (default: minted at start). Not derived from the token. */
  serverSession?: string;
  /** Test hooks. */
  jobs?: JobManager;
  jobOptions?: Partial<JobManagerOptions>;
  signer?: PreviewSigner;
  lan?: () => string[];
  /** Overrides for the page-reader handler (tests inject a fake reader; production uses Gemini). */
  pageReader?: Partial<PageReaderHandlerOptions>;
  /** Voice list source for GET /api/voices (default: the free ElevenLabs voice list). */
  voices?: () => Promise<VoiceInfo[]>;
  /** Event hub settings (Crew home, poll and heartbeat intervals). */
  events?: { crewHome?: string; pollMs?: number; heartbeatMs?: number };
}

export interface ApiDeps {
  root: string;
  serverSession: string;
  startedAt: string;
  port: number;
  jobs: JobManager;
  signer: PreviewSigner;
  lan: () => string[];
  hub: JobEventHub;
  pageReader?: Partial<PageReaderHandlerOptions>;
  voices?: () => Promise<VoiceInfo[]>;
}

export interface ApiServer {
  server: Server;
  router: Router;
  deps: ApiDeps;
  close(): Promise<void>;
}

const PROVIDER_KEYS = { meshy: 'MESHY_API_KEY', elevenlabs: 'ELEVENLABS_API_KEY', gemini: 'GEMINI_API_KEY' } as const;

function rootVersion(root: string): string {
  try {
    return String((JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version?: unknown }).version ?? '0.0.0');
  } catch {
    return '0.0.0';
  }
}

/** Registers the routes owned by this server. */
export function registerRoutes(router: Router, deps: ApiDeps): void {
  router.get('/api/health', (c) => {
    // Booleans only: whether a key is configured (env or .env), never the value.
    const providers = Object.fromEntries(
      Object.entries(PROVIDER_KEYS).map(([name, key]) => {
        try {
          requireSecret(deps.root, key);
          return [name, true];
        } catch {
          return [name, false];
        }
      }),
    );
    sendJson(c.res, 200, { ok: true, version: rootVersion(deps.root), providers });
  });

  const questInfo = (c: { res: ServerResponse }) => {
    const lan = deps.lan();
    sendJson(c.res, 200, {
      companionUrls: lan.map((ip) => `https://${ip}:${COMPANION_PORT}/`),
      lobbyUrls: lan.map((ip) => `https://${ip}:${RUNTIME_PORT}/?lobby=1`),
      // With adb reverse the headset reaches the dev server on its own localhost.
      adbReverse: `adb reverse tcp:${RUNTIME_PORT} tcp:${RUNTIME_PORT}`,
      lobbyUrlViaAdb: `https://localhost:${RUNTIME_PORT}/?lobby=1`,
    });
  };
  // Token check for the companion: 200 only when the Bearer is the current server run's token (the auth step runs first
  // and answers 401 otherwise). The id changes at every start and says nothing about the token.
  router.get('/api/session', (c) => sendJson(c.res, 200, { valid: true, serverSession: deps.serverSession, startedAt: deps.startedAt }));
  router.get('/api/quest/info', questInfo);
  router.get('/api/quest/lobby-info', questInfo); // alias used in design.md

  router.get('/api/previews/sign', async (c) => {
    const path = c.url.searchParams.get('path');
    if (!path) throw new ApiError(400, 'INVALID_REQUEST', 'path is required.');
    const { token, expiresAt } = await deps.signer.sign(path);
    sendJson(c.res, 200, { url: `/api/previews/${token}`, expiresAt });
  });
  // The signed token is the credential here (img/audio/model-viewer cannot send headers).
  router.get('/api/previews/:token', async (c) => {
    const { file, ext } = await deps.signer.open(c.params.token!);
    await sendPreviewFile(c.req, c.res, file, ext);
  });

  registerExperienceMetaRoutes(router, deps.root); // PATCH title; GET stays with the experience handler
  registerProgressRoutes(router, { root: deps.root }); // Spec 9: POST is open (see progress/handler.ts), GET/DELETE need the token
  registerJobRoutes(router, deps.jobs, deps.hub);
  registerEventRoutes(router, deps.hub, deps.jobs); // SSE: GET /api/jobs/:id/events
  registerPipelineRoutes(router, deps.jobs, { root: deps.root, ...(deps.voices ? { voices: deps.voices } : {}) }); // /plan, /voices, GET /api/voices

  // Task 2 handlers, mounted unchanged. Bearer, Origin/Host, rate limit and the declared-size check run before them
  // (see requiresAuth: every /api/stories route needs the token; /api/page-reader/status is open).
  const notFound = (c: { res: ServerResponse }) => () => sendError(c.res, new ApiError(404, 'NOT_FOUND', 'Not found.'));
  const stories = createStoriesHandler({ root: deps.root });
  const pageReader = createPageReaderHandler({ root: deps.root, ...(deps.pageReader ?? {}) });
  const mountStories = (c: { req: IncomingMessage; res: ServerResponse }) => stories(c.req, c.res, notFound(c));
  router.get('/api/stories/:book/:page', mountStories);
  router.post('/api/stories/:book/:page/image', mountStories, { raw: true, maxBody: IMAGE_LIMIT });
  router.delete('/api/stories/:book/:page/image', mountStories);
  router.post('/api/stories/:book/:page/text', mountStories);
  router.put('/api/stories/:book/:page/context', mountStories);
  router.get('/api/page-reader/status', (c) => pageReader(c.req, c.res, notFound(c)));
  router.post('/api/page-reader/read', (c) => pageReader(c.req, c.res, notFound(c)));
}

export function createApiServer(opts: ApiServerOptions): ApiServer {
  const lan = opts.lan ?? lanAddresses;
  // Production: the manager gets the real two-phase pipeline hooks. A manager passed in by a test keeps its own.
  const ref: PipelineRef = {};
  const jobs = opts.jobs ?? new JobManager({ root: opts.root, ...pipelineOptions(opts.root, ref), ...opts.jobOptions });
  ref.manager = jobs;
  const signer = opts.signer ?? createPreviewSigner({ root: opts.root });
  const hub = new JobEventHub({ root: opts.root, jobs, ...(opts.events ?? {}) });
  const deps: ApiDeps = { root: opts.root, serverSession: opts.serverSession ?? randomBytes(9).toString('base64url'), startedAt: new Date().toISOString(), port: opts.port, jobs, signer, lan, hub, ...(opts.pageReader ? { pageReader: opts.pageReader } : {}), ...(opts.voices ? { voices: opts.voices } : {}) };
  const router = new Router();
  registerRoutes(router, deps);
  const limiter = new RateLimiter();

  // Existing handlers, mounted unchanged and created on first use (as the Vite middleware did).
  const experience = createExperienceHandler({ root: opts.root, basePath: '/api/experiences' });
  const speech = createSpeechTokenHandler({ root: opts.root });
  let conversation: ConversationHandler | undefined;
  const legacy = (path: string): ((req: IncomingMessage, res: ServerResponse, next: () => void) => Promise<void>) | undefined => {
    if (path === '/api/experiences' || path.startsWith('/api/experiences/')) return experience;
    if (path === '/api/speech/token') return speech;
    if (path === '/api/conversation' || path.startsWith('/api/conversation/')) return (conversation ??= createConversationHandler({ root: opts.root }));
    return undefined;
  };

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let url: URL;
    try {
      url = new URL(req.url ?? '/', 'http://localhost');
    } catch {
      throw new ApiError(400, 'INVALID_REQUEST', 'Bad request.');
    }
    const method = req.method ?? 'GET';
    const path = url.pathname;
    const ip = req.socket.remoteAddress ?? 'unknown';
    const match = router.match(method, path);
    const mutating = isMutating(method);

    if (mutating) checkOriginHost(req, allowedHosts(deps.port, lan()));
    const group = routeGroup(path);
    if (mutating || /^\/api\/(jobs|previews|session)(\/|$)/.test(path)) limiter.hit(`${ip}|${group}`, RATE_LIMITS[group] ?? 120);
    if (requiresAuth(method, path)) {
      try {
        checkBearer(req, url, opts.token);
      } catch (e) {
        limiter.hit(`${ip}|auth-fail`, RATE_LIMITS['auth-fail']!);
        throw e;
      }
    }
    const limit = match?.options.maxBody ?? JSON_LIMIT;
    const declared = req.headers['content-length'];
    if (declared !== undefined && Number(declared) > limit) throw new ApiError(413, 'BODY_TOO_LARGE', 'The request is too large.');
    if (match?.options.raw && mutating && declared === undefined && req.headers['transfer-encoding']) {
      throw new ApiError(411, 'LENGTH_REQUIRED', 'Content-Length is required.');
    }

    if (match) {
      await match.handler({ req, res, url, params: match.params, ip, json: <T,>() => readJson<T>(req, limit) });
      return;
    }
    const h = legacy(path);
    if (h) {
      await h(req, res, () => sendError(res, new ApiError(404, 'NOT_FOUND', 'Not found.')));
      return;
    }
    if (router.hasPath(path)) throw new ApiError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed.');
    throw new ApiError(404, 'NOT_FOUND', 'Not found.');
  }

  const server = createServer((req, res) => {
    handle(req, res).catch((err) => sendError(res, err));
  });
  server.headersTimeout = 15_000;
  server.requestTimeout = 120_000; // covers receiving a 12 MB upload over Wi-Fi; responses (SSE) are not limited
  server.keepAliveTimeout = 5_000;

  return {
    server,
    router,
    deps,
    close: () =>
      new Promise((r) => {
        hub.close();
        jobs.close();
        server.close(() => r());
        server.closeAllConnections?.();
      }),
  };
}
