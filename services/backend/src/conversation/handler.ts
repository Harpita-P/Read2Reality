// HTTP surface for Talk to the Story (dev server, same origin):
//   POST /api/conversation/turn                       -> TurnResult JSON (no-store)
//   GET  /api/conversation/audio/<book>/<hash>.mp3    -> cached answer audio (immutable)
// Errors are `{ error: { code, message } }` with neutral messages; the ElevenLabs and Gemini keys are scrubbed.
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { join } from 'node:path';
import { CONVERSATION_CONFIG as C } from '@wonderpages/shared';
import { ELEVENLABS_KEY } from '../generation/elevenLabs';
import { readEnvValue, scrub } from '../generation/env';
import { assertId, bookPaths } from '../generation/paths';
import { GEMINI_KEY } from './geminiRunner';
import { conversationDir, createTurnService, isAnswerHash, TurnError, type TurnService, type TurnServiceOptions } from './turnService';
import type { HistoryTurn } from './turnMessage';

export const CONVERSATION_BASE = '/api/conversation';
export type ConversationHandler = (req: IncomingMessage, res: ServerResponse, next?: () => void) => Promise<void>;
export interface ConversationHandlerOptions extends Omit<TurnServiceOptions, 'root'> {
  root: string;
  service?: TurnService;
}

function send(res: ServerResponse, status: number, body: unknown, extra: Record<string, string> = {}): void {
  const text = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(text), ...extra });
  res.end(text);
}

class BodyTooLarge extends Error {}
async function readBody(req: IncomingMessage): Promise<string> {
  const declared = Number(req.headers?.['content-length']);
  if (Number.isFinite(declared) && declared > C.maxBodyBytes) throw new BodyTooLarge();
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req as AsyncIterable<Buffer | string>) {
    const b = typeof c === 'string' ? Buffer.from(c) : c;
    size += b.length;
    if (size > C.maxBodyBytes) throw new BodyTooLarge();
    chunks.push(b);
  }
  return Buffer.concat(chunks).toString('utf8');
}

type Parsed = { ok: true; value: Parameters<TurnService['turn']>[0] } | { ok: false };
function parseBody(raw: string): Parsed {
  let b: Record<string, unknown>;
  try {
    const j: unknown = JSON.parse(raw);
    if (!j || typeof j !== 'object' || Array.isArray(j)) return { ok: false };
    b = j as Record<string, unknown>;
  } catch {
    return { ok: false };
  }
  const str = (v: unknown, max: number) => (typeof v === 'string' && v.length <= max ? v : undefined);
  const bookId = str(b.bookId, 64);
  const pageId = str(b.pageId, 64);
  const characterId = str(b.characterId, 64);
  const question = str(b.question, C.maxQuestionChars);
  if (bookId === undefined || pageId === undefined || characterId === undefined || question === undefined) return { ok: false };
  const history: HistoryTurn[] = [];
  if (b.history !== undefined) {
    if (!Array.isArray(b.history) || b.history.length > C.historyTurns) return { ok: false };
    for (const t of b.history as unknown[]) {
      const o = t as { role?: unknown; text?: unknown } | null;
      const text = str(o?.text, C.maxQuestionChars * 2);
      if (!o || (o.role !== 'child' && o.role !== 'character') || text === undefined) return { ok: false };
      history.push({ role: o.role, text });
    }
  }
  const sessionId = b.sessionId === undefined ? undefined : str(b.sessionId, 64);
  if (b.sessionId !== undefined && sessionId === undefined) return { ok: false };
  return { ok: true, value: { bookId, pageId, characterId, question, history, ...(sessionId ? { sessionId } : {}) } };
}

export function createConversationHandler(opts: ConversationHandlerOptions): ConversationHandler {
  const service = opts.service ?? createTurnService(opts);
  const secrets = (): string[] => {
    return [ELEVENLABS_KEY, GEMINI_KEY].flatMap((n) => {
      const k = process.env[n] || readEnvValue(join(opts.root, '.env'), n);
      return k ? [k] : [];
    });
  };
  const fail = (res: ServerResponse, status: number, code: string, message: string, extra?: Record<string, string>) =>
    send(res, status, { error: { code, message: scrub(message, secrets()) } }, extra);

  return async (req, res, next) => {
    const path = (req.url ?? '').split(/[?#]/, 1)[0] ?? '';
    try {
      if (path === `${CONVERSATION_BASE}/turn`) {
        if (req.method !== 'POST') return fail(res, 405, 'METHOD_NOT_ALLOWED', 'Only POST is supported.', { Allow: 'POST' });
        let raw: string;
        try {
          raw = await readBody(req);
        } catch (e) {
          if (e instanceof BodyTooLarge) return fail(res, 413, 'BODY_TOO_LARGE', 'The request is too large.');
          throw e;
        }
        const parsed = parseBody(raw);
        if (!parsed.ok) return fail(res, 400, 'INVALID_REQUEST', 'The request is not valid.');
        try {
          return send(res, 200, await service.turn(parsed.value));
        } catch (e) {
          // One line per refused turn: code and status only, never the question or the answer.
          if (e instanceof TurnError) console.log(`[conversation] refused code=${e.code} status=${e.status} character=${parsed.value.characterId.replace(/[^\w-]/g, '_').slice(0, 64)}`);
          else console.log(`[conversation] failed code=INTERNAL_ERROR status=500 character=${parsed.value.characterId.replace(/[^\w-]/g, '_').slice(0, 64)}`);
          throw e;
        }
      }
      const m = /^\/api\/conversation\/audio\/([^/]+)\/([^/]+)\.mp3$/.exec(path);
      if (m) {
        if (req.method !== 'GET' && req.method !== 'HEAD') return fail(res, 405, 'METHOD_NOT_ALLOWED', 'Only GET is supported.', { Allow: 'GET, HEAD' });
        const [, bookId, hash] = m as unknown as [string, string, string];
        let dir: string;
        try {
          dir = conversationDir(bookPaths(opts.root, assertId('book', bookId)));
        } catch {
          return fail(res, 400, 'INVALID_ID', 'Invalid id.');
        }
        if (!isAnswerHash(hash)) return fail(res, 400, 'INVALID_FILE_NAME', 'Invalid file name.');
        const file = join(dir, `${hash}.mp3`);
        if (!existsSync(file) || !existsSync(join(dir, `${hash}.json`))) return fail(res, 404, 'NOT_FOUND', 'Not found.');
        const data = await readFile(file);
        res.writeHead(200, { 'Content-Type': 'audio/mpeg', 'Content-Length': data.length, 'Cache-Control': 'public, max-age=31536000, immutable' });
        res.end(req.method === 'HEAD' ? undefined : data);
        return;
      }
      if (path.startsWith(`${CONVERSATION_BASE}/`) || path === CONVERSATION_BASE) return fail(res, 404, 'NOT_FOUND', 'Not found.');
      next?.();
    } catch (e) {
      if (e instanceof TurnError) return fail(res, e.status, e.code, e.message);
      return fail(res, 500, 'INTERNAL_ERROR', 'Something went wrong.');
    }
  };
}
