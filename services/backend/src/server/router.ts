// Small router for the Api_Server: method + path patterns with `:params`, JSON helpers and error mapping.
// Errors always leave as `{ error: { code, message } }`; unexpected errors never expose their message.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { GenerationError } from '../generation/paths';

export const JSON_LIMIT = 1024 * 1024;
export const IMAGE_LIMIT = 12 * 1024 * 1024;

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly headers: Record<string, string> = {},
  ) {
    super(message);
  }
}

export interface RouteOptions {
  /** Maximum request body in bytes (default JSON_LIMIT). Raw handlers such as image upload use IMAGE_LIMIT. */
  maxBody?: number;
  /** Raw handlers read the body themselves, so a chunked body without Content-Length is refused (411). */
  raw?: boolean;
}

export interface RequestContext {
  req: IncomingMessage;
  res: ServerResponse;
  url: URL;
  params: Record<string, string>;
  ip: string;
  /** Reads and parses the JSON body within the route's size limit. */
  json<T = unknown>(): Promise<T>;
}
export type RouteHandler = (ctx: RequestContext) => Promise<void> | void;

interface Route {
  method: string;
  segments: string[];
  options: RouteOptions;
  handler: RouteHandler;
}

export interface Match {
  options: RouteOptions;
  handler: RouteHandler;
  params: Record<string, string>;
}

export class Router {
  private routes: Route[] = [];

  add(method: string, pattern: string, handler: RouteHandler, options: RouteOptions = {}): this {
    this.routes.push({ method, segments: pattern.split('/').filter(Boolean), options, handler });
    return this;
  }
  get = (p: string, h: RouteHandler, o?: RouteOptions) => this.add('GET', p, h, o);
  post = (p: string, h: RouteHandler, o?: RouteOptions) => this.add('POST', p, h, o);
  put = (p: string, h: RouteHandler, o?: RouteOptions) => this.add('PUT', p, h, o);
  delete = (p: string, h: RouteHandler, o?: RouteOptions) => this.add('DELETE', p, h, o);

  /** HEAD matches GET routes. Path segments are decoded once; a segment that fails to decode never matches. */
  match(method: string, path: string): Match | undefined {
    const m = method === 'HEAD' ? 'GET' : method;
    const parts = path.split('/').filter(Boolean);
    for (const r of this.routes) {
      if (r.method !== m || r.segments.length !== parts.length) continue;
      const params: Record<string, string> = {};
      let ok = true;
      for (let i = 0; i < parts.length && ok; i++) {
        const want = r.segments[i]!;
        if (want.startsWith(':')) {
          try {
            params[want.slice(1)] = decodeURIComponent(parts[i]!);
          } catch {
            ok = false;
          }
        } else ok = want === parts[i];
      }
      if (ok) return { options: r.options, handler: r.handler, params };
    }
    return undefined;
  }
  /** True when some route has this path under any method (to answer 405 instead of 404). */
  hasPath(path: string): boolean {
    return ['GET', 'POST', 'PUT', 'DELETE'].some((m) => this.match(m, path));
  }
}

export function sendJson(res: ServerResponse, status: number, body: unknown, extra: Record<string, string> = {}): void {
  if (res.headersSent) return;
  const payload = Buffer.from(JSON.stringify(body));
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': payload.length,
    'Cache-Control': 'no-store',
    ...extra,
  });
  res.end(res.req?.method === 'HEAD' ? undefined : payload);
}

export function sendError(res: ServerResponse, err: unknown): void {
  if (res.headersSent) {
    res.destroy();
    return;
  }
  if (err instanceof ApiError) return sendJson(res, err.status, { error: { code: err.code, message: err.message } }, err.headers);
  if (err instanceof GenerationError) return sendJson(res, 400, { error: { code: err.code, message: err.message } });
  process.stderr.write(`api: unexpected error (${err instanceof Error ? err.name : typeof err})\n`);
  sendJson(res, 500, { error: { code: 'INTERNAL_ERROR', message: 'Something went wrong.' } });
}

export async function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > limit) throw new ApiError(413, 'BODY_TOO_LARGE', 'The request is too large.');
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limit) throw new ApiError(413, 'BODY_TOO_LARGE', 'The request is too large.');
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

export async function readJson<T>(req: IncomingMessage, limit: number): Promise<T> {
  const body = await readBody(req, limit);
  try {
    return JSON.parse(body.toString('utf8')) as T;
  } catch {
    throw new ApiError(400, 'INVALID_JSON', 'The request body is not valid JSON.');
  }
}
