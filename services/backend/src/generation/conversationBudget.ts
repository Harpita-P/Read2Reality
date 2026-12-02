// One combined conversation text-to-speech allowance: pregenerated greeting and fallback characters
// (ledger: spent plus reserved) and runtime answer characters (conversation/usage.json) together must
// not exceed `maxConversationTtsCharacters`. Used by the ledger step and the turn service.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { totals } from './ledger';
import type { Ledger } from './ledger';
import type { Paths } from './paths';

const usageFile = (paths: Paths): string => join(paths.book, 'conversation', 'usage.json');

/** Characters of runtime answers synthesized so far. */
export function runtimeAnswerCharacters(paths: Paths): number {
  try {
    if (!existsSync(usageFile(paths))) return 0;
    const n = (JSON.parse(readFileSync(usageFile(paths), 'utf8')) as { ttsCharacters?: unknown }).ttsCharacters;
    return typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : 0;
  } catch {
    return 0;
  }
}

export interface ConversationAllowance {
  max: number;
  /** Greetings and fallbacks, spent and reserved. */
  pregenerated: number;
  runtime: number;
  used: number;
  remaining: number;
}

/** Pure arithmetic over the three numbers. */
export function conversationAllowance(max: number, pregenerated: number, runtime: number): ConversationAllowance {
  const used = pregenerated + runtime;
  return { max, pregenerated, runtime, used, remaining: Math.max(0, max - used) };
}

/** The combined allowance of a book, read from its ledger and usage file. */
export function bookConversationAllowance(paths: Paths, ledger: Ledger, max: number): ConversationAllowance {
  const t = totals(ledger.read());
  return conversationAllowance(max, t.conversationSpent + t.conversationReserved, runtimeAnswerCharacters(paths));
}
