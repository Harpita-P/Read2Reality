// Turn_Service: one child question in, one validated in-character answer out (text, audio, word timings).
// Order: ids, question, enable and approval, budgets, rate limit, Gemini reply, answer validation, TTS (cached).
// The child's question is never written anywhere; the cache holds only the character's answer.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { validateAnswer } from '@wonderpages/generation-engine';
import {
  CONVERSATION_CONFIG as C,
  type CharacterPackageEntry,
  type CharacterPersona,
  type ConversationRunConfig,
  type ExperiencePackage,
  type NarrationWord,
} from '@wonderpages/shared';
import { isSafeFileRef } from '@wonderpages/xr-behaviors';
import { bookConversationAllowance, conversationAllowance, runtimeAnswerCharacters } from '../generation/conversationBudget';
import { elevenLabsNarrationProvider } from '../generation/elevenLabs';
import { Ledger } from '../generation/ledger';
import { narrationDuration, narrationWords } from '../generation/narration';
import { assertId, bookPaths, GenerationError, type Paths } from '../generation/paths';
import type { NarrationProvider } from '../generation/providers';
import { readRunConfig } from '../generation/runConfig';
import { createGeminiRunner, type TurnRunner } from './geminiRunner';
import { buildTurnPrompt, sanitizeQuestion, type HistoryTurn } from './turnMessage';

export const OUTPUT_FORMAT = 'mp3_44100_128';
export const AUDIO_BASE = '/api/conversation/audio';
const EXPERIENCES_BASE = '/api/experiences';
const HASH = /^[a-f0-9]{32}$/;
const SESSION_ID = /^[A-Za-z0-9_-]{8,64}$/;

export interface TurnRequest {
  bookId: string;
  pageId: string;
  characterId: string;
  question: string;
  history?: readonly HistoryTurn[];
  /** Client-generated session id; without it one in-memory session per page is used. */
  sessionId?: string;
}

export interface TurnResult {
  answer: string;
  audioUrl: string | null;
  words: NarrationWord[];
  durationSeconds: number;
  cached: boolean;
  fallback: boolean;
  /** True when a budget was exhausted: `answer` is the limit message and no inference or TTS ran. */
  limit?: boolean;
  latencyMs: number;
}

export class TurnError extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export interface TurnServiceOptions {
  root: string;
  runner?: TurnRunner;
  tts?: NarrationProvider;
  now?: () => number;
}

export interface TurnService {
  turn(req: TurnRequest): Promise<TurnResult>;
}

interface Session {
  turns: number;
  perCharacter: Map<string, number>;
  lastAt: number;
  inFlight: boolean;
}

interface AnswerMeta {
  key: string;
  answer: string;
  words: NarrationWord[];
  durationSeconds: number;
}

export const conversationDir = (paths: Paths): string => join(paths.book, 'conversation');
export const answerHash = (answer: string, v: CharacterPersona['voice']): string =>
  createHash('sha256').update(JSON.stringify([answer, v.voiceId, v.modelId, v.settings])).digest('hex').slice(0, 32);
export const isAnswerHash = (h: string): boolean => HASH.test(h);

/** Local adapter over run.json until the shared reader lands: the conversation section and its approval. */
function readConversation(paths: Paths, bookId: string): ConversationRunConfig | undefined {
  const cfg = readRunConfig(paths, bookId);
  const c = cfg.conversation;
  if (!c) return undefined;
  const approvals = cfg.approvals as { conversation?: boolean };
  return { ...c, approved: c.approved === true || approvals.conversation === true };
}

function readJson<T>(file: string): T | undefined {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T;
  } catch {
    return undefined;
  }
}

interface Loaded {
  persona: CharacterPersona;
  entry?: CharacterPackageEntry;
  storyContext: string;
  facts: string[];
}

function loadCharacter(paths: Paths, pageId: string, characterId: string): Loaded | undefined {
  const pkg = readJson<ExperiencePackage>(join(paths.experience(pageId), 'experience.json'));
  const entry = pkg?.characters?.find((c) => c.persona.entityRef === characterId);
  const stored = readJson<{ personas?: CharacterPersona[] }>(join(paths.page(pageId), 'personas.json'));
  const persona = entry?.persona ?? stored?.personas?.find((p) => p.entityRef === characterId);
  if (!persona) return undefined;
  const sentences = pkg?.plan?.sentences?.map((s) => s.text) ?? readJson<{ sentences?: { text: string }[] }>(join(paths.page(pageId), 'analysis.json'))?.sentences?.map((s) => s.text) ?? [];
  const analysis = readJson<{ discoveries?: { entityRef: string; facts?: { text: string }[] }[] }>(join(paths.page(pageId), 'analysis.json'));
  const facts = (analysis?.discoveries ?? []).filter((d) => d.entityRef === characterId).flatMap((d) => (d.facts ?? []).map((f) => f.text));
  return { persona, ...(entry ? { entry } : {}), storyContext: [persona.storyContext, ...sentences].join(' '), facts };
}

export function createTurnService(opts: TurnServiceOptions): TurnService {
  const now = opts.now ?? Date.now;
  const runner = opts.runner ?? createGeminiRunner({ root: opts.root });
  let ttsProvider = opts.tts;
  const sessions = new Map<string, Session>();
  const debug = process.env.WONDERPAGES_DEBUG_CONVERSATION === '1';

  const usageFile = (paths: Paths) => join(conversationDir(paths), 'usage.json');
  /** Combined allowance: pregenerated greetings and fallbacks plus runtime answers, against the one maximum. */
  const allowance = (paths: Paths, bookId: string, max: number) => {
    let ledgerAllowance;
    try {
      ledgerAllowance = bookConversationAllowance(paths, new Ledger(paths.ledger, paths.lock, bookId), max);
    } catch {
      ledgerAllowance = conversationAllowance(max, 0, runtimeAnswerCharacters(paths));
    }
    return ledgerAllowance;
  };
  const addChars = (paths: Paths, n: number): void => {
    mkdirSync(conversationDir(paths), { recursive: true });
    writeFileSync(usageFile(paths), JSON.stringify({ ttsCharacters: runtimeAnswerCharacters(paths) + n }) + '\n');
  };

  function fallbackResult(loaded: Loaded, bookId: string, pageId: string, latencyMs: number): TurnResult {
    const fb = loaded.entry?.fallback;
    const ok = fb && isSafeFileRef(fb.audioPath, 'narration');
    return {
      answer: fb?.text ?? C.fallbackAnswer,
      audioUrl: ok ? `${EXPERIENCES_BASE}/${bookId}/${pageId}/files/${fb.audioPath}` : null,
      words: ok ? fb.words : [],
      durationSeconds: ok ? fb.durationSeconds : 0,
      cached: true,
      fallback: true,
      latencyMs,
    };
  }

  async function synthesize(paths: Paths, bookId: string, loaded: Loaded, answer: string) {
    const v = loaded.persona.voice;
    const hash = answerHash(answer, v);
    const dir = conversationDir(paths);
    const meta = readJson<AnswerMeta>(join(dir, `${hash}.json`));
    if (meta && existsSync(join(dir, `${hash}.mp3`))) return { hash, meta, cached: true as const };
    ttsProvider ??= elevenLabsNarrationProvider(opts.root);
    const r = await ttsProvider.synthesize({
      text: answer,
      voiceId: v.voiceId,
      modelId: v.modelId,
      outputFormat: OUTPUT_FORMAT,
      settings: { speed: v.settings.speed, stability: v.settings.stability, similarity_boost: v.settings.similarityBoost, style: v.settings.style },
    });
    const durationSeconds = narrationDuration(r.audio.byteLength, OUTPUT_FORMAT, r.alignment);
    const { words } = narrationWords(answer, r.alignment, durationSeconds);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${hash}.mp3`), r.audio);
    const out: AnswerMeta = { key: `${bookId}:conversation:${hash}`, answer, words, durationSeconds };
    writeFileSync(join(dir, `${hash}.json`), JSON.stringify(out) + '\n');
    addChars(paths, answer.length);
    return { hash, meta: out, cached: false as const };
  }

  return {
    async turn(req) {
      const t0 = now();
      let paths: Paths;
      try {
        paths = bookPaths(opts.root, assertId('book', req.bookId));
        assertId('page', req.pageId);
        assertId('character', req.characterId);
      } catch (e) {
        throw new TurnError('INVALID_ID', 400, e instanceof GenerationError ? e.message : 'Invalid id.');
      }
      const question = sanitizeQuestion(req.question ?? '');
      if (question.length === 0) throw new TurnError('EMPTY_QUESTION', 400, 'Please ask a question.');

      const conv = readConversation(paths, req.bookId);
      // Runtime access is the parent's enable flag plus the page list. `approved` only covers generation-time spend
      // (greetings, fallbacks) and is revoked after every generate run, so it is not checked here. The remaining
      // TTS allowance is enforced below (LIMIT response).
      if (!conv || !conv.enabled || !conv.enabledPages.includes(req.pageId)) {
        throw new TurnError('CONVERSATION_DISABLED', 403, 'Conversations are not enabled for this page.');
      }
      const loaded = loadCharacter(paths, req.pageId, req.characterId);
      if (!loaded) throw new TurnError('UNKNOWN_CHARACTER', 404, 'This character cannot talk.');

      const sKey = `${req.bookId}:${req.sessionId && SESSION_ID.test(req.sessionId) ? req.sessionId : req.pageId}`;
      const s = sessions.get(sKey) ?? { turns: 0, perCharacter: new Map(), lastAt: -Infinity, inFlight: false };
      sessions.set(sKey, s);
      const limited = (): TurnResult => ({ answer: C.limitMessage, audioUrl: null, words: [], durationSeconds: 0, cached: false, fallback: false, limit: true, latencyMs: now() - t0 });
      if (
        s.turns >= conv.maxConversationTurnsPerSession ||
        (s.perCharacter.get(req.characterId) ?? 0) >= conv.maxConversationTurnsPerCharacter ||
        allowance(paths, req.bookId, conv.maxConversationTtsCharacters).remaining <= 0
      ) {
        return limited();
      }
      if (s.inFlight) throw new TurnError('TURN_IN_PROGRESS', 429, 'Please wait for the current answer.');
      if (t0 - s.lastAt < C.timeouts.minTurnSpacingMs) throw new TurnError('RATE_LIMITED', 429, 'Please wait a moment before asking again.');

      s.inFlight = true;
      s.lastAt = t0;
      s.turns++;
      s.perCharacter.set(req.characterId, (s.perCharacter.get(req.characterId) ?? 0) + 1);
      try {
        const history = (req.history ?? []).slice(-C.historyTurns);
        const run = await runner(buildTurnPrompt(loaded.persona, loaded.storyContext, loaded.facts, question, history));
        const value = run.ok ? (run.value as { answer?: unknown; onTopic?: unknown } | null) : null;
        const checked = value && value.onTopic === true ? validateAnswer(value.answer) : undefined;
        let result: TurnResult;
        if (!checked || !checked.ok) {
          result = fallbackResult(loaded, req.bookId, req.pageId, 0);
        } else if (checked.answer.length > allowance(paths, req.bookId, conv.maxConversationTtsCharacters).remaining && !existsSync(join(conversationDir(paths), `${answerHash(checked.answer, loaded.persona.voice)}.mp3`))) {
          result = { ...limited(), latencyMs: 0 };
        } else {
          try {
            const { hash, meta, cached } = await synthesize(paths, req.bookId, loaded, checked.answer);
            result = { answer: meta.answer, audioUrl: `${AUDIO_BASE}/${req.bookId}/${hash}.mp3`, words: meta.words, durationSeconds: meta.durationSeconds, cached, fallback: false, latencyMs: 0 };
          } catch {
            // TTS failed: show the validated answer as text only.
            result = { answer: checked.answer, audioUrl: null, words: [], durationSeconds: 0, cached: false, fallback: false, latencyMs: 0 };
          }
        }
        result.latencyMs = now() - t0;
        console.log(`[conversation] latency=${result.latencyMs}ms cached=${result.cached}${debug ? ` question=${JSON.stringify(question)}` : ''}`);
        return result;
      } finally {
        s.inFlight = false;
      }
    },
  };
}
