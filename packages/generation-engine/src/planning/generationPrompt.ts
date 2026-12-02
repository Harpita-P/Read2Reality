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

/** Fixed words an asset prompt may always use (the "single subject, no background, child-friendly storybook style" frame, plus function words). */
export const ASSET_PROMPT_BOILERPLATE_WORDS: ReadonlySet<string> = new Set([
  'single', 'subject', 'no', 'background', 'child', 'friendly', 'childfriendly', 'storybook', 'style', 'illustration',
  'a', 'an', 'the', 'of', 'with', 'and', 'in', 'on', 'at', 'to', 'is', 'are', 'its', 'their', 'his', 'her',
]);

/** Lowercase letter/digit words of a text; apostrophes and hyphens split words ("child-friendly" -> child, friendly). */
export function promptWords(text: string): string[] {
  return text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}

/** Simple plural/singular variants so "hens" in the story grounds "hen" in a prompt and the reverse. */
function wordForms(w: string): string[] {
  const forms = [w, `${w}s`, `${w}es`];
  if (w.endsWith('s') && w.length > 3) forms.push(w.slice(0, -1));
  if (w.endsWith('es') && w.length > 4) forms.push(w.slice(0, -2));
  if (w.endsWith('ies') && w.length > 4) forms.push(`${w.slice(0, -3)}y`);
  return forms;
}

/**
 * Words of an asset prompt that come neither from the story text, nor from the entity's appearance
 * text, nor from the fixed boilerplate frame. Empty means the prompt is grounded.
 */
export function ungroundedPromptWords(prompt: string, storyText: string, appearanceText: string | undefined): string[] {
  const allowed = new Set<string>(ASSET_PROMPT_BOILERPLATE_WORDS);
  for (const w of promptWords(storyText)) allowed.add(w);
  if (appearanceText) for (const w of promptWords(appearanceText)) allowed.add(w);
  return [...new Set(promptWords(prompt).filter((w) => !wordForms(w).some((f) => allowed.has(f))))];
}

/** Appearance text: bounded plain text, no URL, markup, control characters or instructions. */
export function validateAppearanceText(text: unknown, maxChars: number): { ok: true } | { ok: false; reasons: PromptRejection[] } {
  if (typeof text !== 'string') return { ok: false, reasons: ['type'] };
  const reasons: PromptRejection[] = [];
  if (text.trim().length === 0 || text.length > maxChars) reasons.push('length');
  if (text.includes('://') || /www\./i.test(text)) reasons.push('url');
  if (text.includes('<') || text.includes('>')) reasons.push('markup');
  if (CONTROL_CHARS.test(text)) reasons.push('control');
  if (GENERATION_PROMPT_DENY_LIST.some((re) => re.test(text))) reasons.push('instruction');
  return reasons.length === 0 ? { ok: true } : { ok: false, reasons };
}

/**
 * Whether Color & Paint may use `illustration` grounding for `color`: the entity's appearance must be
 * confirmed by a parent and its text must contain the color as a whole word.
 */
export function illustrationColorGrounding(
  appearance: { text: string; confirmed: boolean } | undefined,
  color: string,
): 'ok' | 'no-appearance' | 'unconfirmed' | 'color-missing' {
  if (!appearance) return 'no-appearance';
  if (appearance.confirmed !== true) return 'unconfirmed';
  return promptWords(appearance.text).includes(color.toLowerCase()) ? 'ok' : 'color-missing';
}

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
