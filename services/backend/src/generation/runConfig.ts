// The person-owned run configuration: budgets and explicit paid-call approvals.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { DEFAULT_CONVERSATION_RUN_CONFIG, type ConversationRunConfig, type GenerationRunConfig } from '@wonderpages/shared';
import { basename } from 'node:path';
import { GenerationError, type Paths } from './paths';

export function defaultRunConfig(bookId: string): GenerationRunConfig {
  return {
    bookId,
    budget: { maxMeshyCredits: 0, maxSounds: 0, maxAttemptsPerRequirement: 2, maxConcurrency: 2 },
    approvals: { meshy: false, elevenlabs: false },
    meshy: { aiModel: 'meshy-6', estimatedPreviewCredits: 20, estimatedRefineCredits: 10 },
  };
}

export function readRunConfig(paths: Paths, bookId: string): GenerationRunConfig {
  if (!existsSync(paths.runConfig)) return defaultRunConfig(bookId);
  const c = JSON.parse(readFileSync(paths.runConfig, 'utf8')) as GenerationRunConfig;
  if (c.bookId !== bookId) throw new GenerationError('RUN_CONFIG_INVALID', 'run.json belongs to another book.');
  const b = c.budget;
  const finite = (n: unknown) => typeof n === 'number' && Number.isFinite(n) && n >= 0;
  if (!finite(b.maxMeshyCredits) || !finite(b.maxSounds) || !(b.maxAttemptsPerRequirement >= 1) || ![1, 2].includes(b.maxConcurrency)) {
    throw new GenerationError('RUN_CONFIG_INVALID', 'run.json has an invalid budget.');
  }
  if (b.maxNarrationCharacters !== undefined && !finite(b.maxNarrationCharacters)) {
    throw new GenerationError('RUN_CONFIG_INVALID', 'run.json maxNarrationCharacters must be a non-negative number.');
  }
  if (b.maxCoverUsd !== undefined && !finite(b.maxCoverUsd)) {
    throw new GenerationError('RUN_CONFIG_INVALID', 'run.json maxCoverUsd must be a non-negative number.');
  }
  if (b.maxKiroCredits !== undefined && !(finite(b.maxKiroCredits) && b.maxKiroCredits > 0)) {
    throw new GenerationError('RUN_CONFIG_INVALID', 'run.json maxKiroCredits must be a positive number.');
  }
  const cv = c.conversation;
  if (cv !== undefined) {
    const counts = [cv.maxConversationTurnsPerSession, cv.maxConversationTurnsPerCharacter, cv.maxConversationTtsCharacters];
    if (counts.some((n) => n !== undefined && !finite(n)) || (cv.enabledPages !== undefined && !(Array.isArray(cv.enabledPages) && cv.enabledPages.every((x) => typeof x === 'string')))) {
      throw new GenerationError('RUN_CONFIG_INVALID', 'run.json conversation section is invalid.');
    }
  }
  return c;
}

/**
 * How many workers may run at once: min(`max`, run.json budget.maxConcurrency). A missing run.json counts as the
 * default (2); an unreadable or invalid one falls back to 1, the cheapest and safest cap.
 */
export function effectiveConcurrency(paths: Paths, bookId: string, max = 2): number {
  const cap = Math.max(1, Math.floor(max));
  try {
    const n = readRunConfig(paths, bookId).budget.maxConcurrency;
    return Number.isInteger(n) && n >= 1 ? Math.min(cap, n) : 1;
  } catch {
    return 1;
  }
}

export function writeRunConfig(paths: Paths, config: GenerationRunConfig): void {
  mkdirSync(dirname(paths.runConfig), { recursive: true });
  writeFileSync(paths.runConfig, JSON.stringify(config, null, 2) + '\n');
}

/**
 * The conversation section of run.json with defaults applied; always safe to call (a missing file
 * means conversations are off).
 *
 * Flag semantics:
 * - `enabled` + `enabledPages`: the parent's runtime authorization for conversations on a page. Survives revocation.
 * - `maxConversationTtsCharacters` and the turn caps: the parent-approved runtime allowance (a combined total with
 *   pregenerated greeting and fallback characters). Survives revocation.
 * - `approved` (true when `approvals.conversation` or the section's own flag is set; `approve --conversation` writes
 *   both): ONLY the generation-time approval to spend on pregenerating greetings and fallbacks. Revoked after every
 *   generate run and not needed at runtime.
 */
export function readConversationConfig(paths: Paths, bookId: string = basename(paths.book)): ConversationRunConfig {
  const cv = readRunConfig(paths, bookId);
  const section = cv.conversation;
  return {
    ...DEFAULT_CONVERSATION_RUN_CONFIG,
    ...(section ?? {}),
    enabledPages: [...(section?.enabledPages ?? [])],
    approved: cv.approvals.conversation === true || section?.approved === true,
  };
}
/** True when a parent enabled conversations for this page (the server re-checks this per turn). */
export function isConversationEnabled(paths: Paths, pageId: string, bookId: string = basename(paths.book)): boolean {
  const cv = readConversationConfig(paths, bookId);
  return cv.enabled && cv.enabledPages.includes(pageId);
}
/** Parent enable or disable of one page; writes run.json and returns the updated section. */
export function setConversationEnabled(paths: Paths, bookId: string, pageId: string, on: boolean): ConversationRunConfig {
  const c = readRunConfig(paths, bookId);
  const cv = readConversationConfig(paths, bookId);
  const pages = new Set(cv.enabledPages);
  if (on) pages.add(pageId);
  else pages.delete(pageId);
  c.conversation = { ...cv, enabledPages: [...pages].sort(), enabled: pages.size > 0 };
  writeRunConfig(paths, c);
  return c.conversation;
}
/** Parent approval of conversation spend (greetings, fallbacks and answers), mirrored in both fields. */
export function setConversationApproval(c: GenerationRunConfig, on: boolean): void {
  c.approvals.conversation = on;
  c.conversation = { ...DEFAULT_CONVERSATION_RUN_CONFIG, ...(c.conversation ?? {}), approved: on };
}
/** Turns every generation-time spend approval off. Budgets, `conversation.enabled` and `enabledPages` stay (runtime conversations keep working). Used after a generate phase so approvals never outlive the run they were given for. */
export function revokeAllApprovals(paths: Paths, bookId: string): void {
  const c = readRunConfig(paths, bookId);
  c.approvals = { ...c.approvals, meshy: false, elevenlabs: false, narration: false, conversation: false, cover: false };
  if (c.conversation) c.conversation = { ...c.conversation, approved: false };
  writeRunConfig(paths, c);
}
