// Per-page parent feature toggles and voice choices: `.generation/<book>/pages/<page>/features.json`.
// Written by the job layer before a run (or by hand); read by the plan phase, `plan-narration` and personas.
// When the file is absent (legacy runs, `direct`, tests) nothing here changes behavior.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanCreativeDirection, DEFAULT_JOB_FEATURES, type JobFeatures, type VoiceChoices } from '@wonderpages/shared';
import type { Paths } from './paths';

export interface PageFeatures extends JobFeatures {
  voices?: VoiceChoices;
  /** Parent's free-text creative direction (sanitized); passed to the agents as data. */
  creativeDirection?: string;
}

export const featuresFile = (paths: Paths, pageId: string): string => join(paths.page(pageId), 'features.json');

const VOICE_ID = /^[A-Za-z0-9]{8,40}$/;
const SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/;

/** Validates the voice choices: ids look like ElevenLabs ids and slugs like entity slugs. */
export function cleanVoiceChoices(v: unknown): VoiceChoices {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return {};
  const o = v as Record<string, unknown>;
  const out: VoiceChoices = {};
  if (o.narratorVoiceId !== undefined) {
    if (typeof o.narratorVoiceId !== 'string' || !VOICE_ID.test(o.narratorVoiceId)) throw new Error('narratorVoiceId is not a valid voice id.');
    out.narratorVoiceId = o.narratorVoiceId;
  }
  if (o.characterVoiceIds !== undefined) {
    if (o.characterVoiceIds === null || typeof o.characterVoiceIds !== 'object' || Array.isArray(o.characterVoiceIds)) throw new Error('characterVoiceIds must be an object.');
    const entries = Object.entries(o.characterVoiceIds as Record<string, unknown>);
    if (entries.length > 12) throw new Error('Too many character voices.');
    out.characterVoiceIds = {};
    for (const [slug, id] of entries) {
      if (!SLUG.test(slug) || typeof id !== 'string' || !VOICE_ID.test(id)) throw new Error('characterVoiceIds has an invalid entry.');
      out.characterVoiceIds[slug] = id;
    }
  }
  return out;
}

const cd = (v: unknown): string | undefined => {
  try {
    return cleanCreativeDirection(v);
  } catch {
    return undefined;
  }
};
/** The page's creative direction, or undefined. */
export const readCreativeDirection = (paths: Paths, pageId: string): string | undefined => readPageFeatures(paths, pageId)?.creativeDirection;
/** The stored features, or undefined when the page has none (legacy behavior). */
export function readPageFeatures(paths: Paths, pageId: string): PageFeatures | undefined {
  const f = featuresFile(paths, pageId);
  if (!existsSync(f)) return undefined;
  try {
    const j = JSON.parse(readFileSync(f, 'utf8')) as Partial<PageFeatures>;
    const b = (v: unknown, d: boolean) => (typeof v === 'boolean' ? v : d);
    return {
      narration: b(j.narration, DEFAULT_JOB_FEATURES.narration),
      discoveries: b(j.discoveries, DEFAULT_JOB_FEATURES.discoveries),
      activities: b(j.activities, DEFAULT_JOB_FEATURES.activities),
      conversations: b(j.conversations, DEFAULT_JOB_FEATURES.conversations),
      ...(j.voices ? { voices: cleanVoiceChoices(j.voices) } : {}),
      ...(cd(j.creativeDirection) ? { creativeDirection: cd(j.creativeDirection)! } : {}),
    };
  } catch {
    return undefined;
  }
}

/** Features for the plan phase: the stored file, else the defaults. */
export const planFeatures = (paths: Paths, pageId: string): PageFeatures => readPageFeatures(paths, pageId) ?? { ...DEFAULT_JOB_FEATURES };

export function writePageFeatures(paths: Paths, pageId: string, f: PageFeatures): void {
  const file = featuresFile(paths, pageId);
  mkdirSync(join(file, '..'), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(f, null, 2) + '\n');
  renameSync(tmp, file);
}

/** Merges toggles (and optional voices) into the stored file, keeping what is not given. */
export function updatePageFeatures(paths: Paths, pageId: string, toggles: Partial<JobFeatures>, voices?: VoiceChoices, creativeDirection?: string): PageFeatures {
  const cur = planFeatures(paths, pageId);
  const next: PageFeatures = { ...cur };
  for (const k of ['narration', 'discoveries', 'activities', 'conversations'] as const) if (typeof toggles[k] === 'boolean') next[k] = toggles[k]!;
  if (voices !== undefined) next.voices = { ...cur.voices, ...voices };
  if (creativeDirection !== undefined) {
    if (creativeDirection) next.creativeDirection = creativeDirection;
    else delete next.creativeDirection;
  }
  writePageFeatures(paths, pageId, next);
  return next;
}
