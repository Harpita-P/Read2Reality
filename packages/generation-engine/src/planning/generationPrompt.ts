// Plain-text screen for Agent-written Generation_Prompts (assets and sounds). Shared by the scene
// plan validator and the discovery validator.
import { SCENE_PLAN_LIMITS } from '@wonderpages/shared';

export type GenerationPromptKind = 'sound' | 'asset';
export type PromptRejection = 'type' | 'length' | 'url' | 'markup' | 'control' | 'instruction';

export const PROMPT_BOUNDS: Record<GenerationPromptKind, { min: number; max: number }> = {
  sound: SCENE_PLAN_LIMITS.soundPromptChars,
  asset: SCENE_PLAN_LIMITS.assetPromptChars,
};

// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u;

/** Phrases addressed to the user or the model. Matched case-insensitively on word boundaries. */
export const GENERATION_PROMPT_DENY_LIST: readonly RegExp[] = [
  /\bignore (?:all |any |the )?(?:previous|prior|above|earlier)\b/i,
  /\bdisregard\b/i,
  /\byou (?:must|should|need to|have to|will)\b/i,
  /\bplease\b/i,
  /\binstructions?\b/i,
  /\bsystem prompt\b/i,
  /\bas an ai\b/i,
  /\bassistant\b/i,
];

/**
 * Strict plain-text check for an Agent-written Generation_Prompt. Returns every reason the text is
 * rejected (empty `reasons` never occurs on failure).
 */
export function validateGenerationPrompt(
  text: unknown,
  kind: GenerationPromptKind,
): { ok: true } | { ok: false; reasons: PromptRejection[] } {
  if (typeof text !== 'string') return { ok: false, reasons: ['type'] };
  const reasons: PromptRejection[] = [];
  const { min, max } = PROMPT_BOUNDS[kind];
  if (text.length < min || text.length > max) reasons.push('length');
  if (text.includes('://') || /www\./i.test(text)) reasons.push('url');
  if (text.includes('<') || text.includes('>')) reasons.push('markup');
  if (CONTROL_CHARS.test(text)) reasons.push('control');
  if (GENERATION_PROMPT_DENY_LIST.some((re) => re.test(text))) reasons.push('instruction');
  return reasons.length === 0 ? { ok: true } : { ok: false, reasons };
}
