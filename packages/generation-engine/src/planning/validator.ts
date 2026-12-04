// Scene & Interaction Planner: intent validator. Hand-written, in the style of
// `analysis/validator.ts`: collects every issue, rejects unknown fields, never partially accepts.
//
// Issue-code conventions (the shared union has no dedicated codes for these, so existing codes are
// reused consistently):
//   MISSING_FIELD            a required field, or a required value (e.g. the target word among the
//                            accepted answers), is absent
//   UNKNOWN_FIELD            a field outside the declared contract
//   ACTIVITY_CATEGORY_MISMATCH  a field that belongs to a different Activity_Category
//   INVALID_TYPE             wrong JSON type, or a string/number whose format is invalid
//   INVALID_ENUM             not an allowed enum literal, or a forbidden value (answer collision,
//                            recall leak, disallowed prompt content, distractor overlap)
//   LIMIT_EXCEEDED           a count/length/range bound violated
//   DANGLING_REFERENCE       a slug, sound id, sentence id or vocabulary word that does not exist
//   DUPLICATE_*              a repeated identifier (slug / answer / distractor)
//   PLACEMENT_UNRESOLVABLE   relation/affordance/clearance/elevation/placement failures
//   ACTIVITY_GROUNDING_INVALID  grounding or visibility failures
import {
  SCENE_PLAN_AGENT_OUTPUT_SCHEMA_VERSION,
  SCENE_PLAN_LIMITS,
  ENTITY_EFFECTS,
  COLOR_AND_PAINT_LIMITS,
  PALETTE_COLORS,
  type EntityCategory,
  type PaletteColor,
  type PlanValidationIssueCode,
  type ScenePlanIntent,
  type SpatialRelation,
  type StageAnchorName,
  type StageConfig,
  type StorybookAnalysis,
} from '@wonderpages/shared';
import { matchesSpokenAnswer, normalizeSpoken } from '@wonderpages/xr-behaviors';
import {
  PROMPT_BOUNDS,
  illustrationColorGrounding,
  ungroundedPromptWords,
  validateGenerationPrompt,
  type GenerationPromptKind,
} from './generationPrompt';
import { validateDiscoveryIntents, storyAssetsFromIntentAssets } from './discovery';
import { deriveFootprint, withinReachBox } from './placement';
import { entityNameForms, independentRecallPrompt } from './prompts';
import { DEFAULT_STAGE_CONFIG } from './stageConfig';
import { normalizeWord } from './wordBuilding';

export { validateGenerationPrompt, GENERATION_PROMPT_DENY_LIST } from './generationPrompt';
export type { GenerationPromptKind, PromptRejection } from './generationPrompt';

export interface PlanValidationIssue {
  path: string;
  code: PlanValidationIssueCode;
  message: string;
}

export interface PlanValidationOptions {
  /**
   * `see-and-speak` is retired for new Scene Architect output. 'allow' (default) accepts it as a
   * legacy activity so stored plans and old fixtures still validate; 'reject' reports
   * ACTIVITY_CATEGORY_RETIRED and is what the agent-output paths use.
   */
  legacySeeAndSpeak?: 'allow' | 'reject';
}

export type PlanValidationResult =
  | { ok: true; intent: ScenePlanIntent }
  | { ok: false; issues: PlanValidationIssue[] };

type Obj = Record<string, unknown>;

export const SPATIAL_RELATIONS: readonly SpatialRelation[] = [
  'near', 'beside', 'inside', 'on', 'under', 'above', 'below', 'in-front-of', 'behind', 'give-to',
];
export const STAGE_ANCHOR_NAMES: readonly StageAnchorName[] = [
  'left', 'center', 'right', 'front-left', 'front-center', 'front-right',
];
export const ENTITY_CATEGORIES: readonly EntityCategory[] = [
  'animal', 'toy', 'food', 'vehicle', 'clothing', 'furniture', 'nature', 'person', 'place', 'object',
];
const ACTIVITY_CATEGORIES = ['see-and-speak', 'spatial-placement', 'sound-association', 'word-building', 'color-and-paint'] as const;
type ActivityCategoryName = (typeof ACTIVITY_CATEGORIES)[number];

const SLUG_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const MAX_SLUG_CHARS = 64;
const MAX_WORD_CHARS = 64;
const ANSWER_FORMAT = /^[\p{L}'-]+(?: [\p{L}'-]+)*$/u;
const PROCEDURAL_TOKEN = /^[A-Za-z0-9#][A-Za-z0-9# -]{0,31}$/;

const TOP_KEYS = ['schemaVersion', 'entityAffordances', 'defaultPlacements', 'sentences', 'assets', 'sounds'] as const;
/** Optional Word Discovery intents; absent in old plans. */
const TOP_OPTIONAL_KEYS = ['discoveries', 'featureAssignments'] as const;
const AFFORDANCE_REQUIRED = ['slug', 'heightMeters', 'kind', 'affordances'] as const;
const AFFORDANCE_OPTIONAL = ['clearanceMeters', 'elevationMeters', 'properName', 'instanceCount', 'instanceVariants', 'effects'] as const;
/** Base-form verb of 1-3 lowercase words, used in the comprehension-question template. */
const QUESTION_VERB = /^[a-z]+(?: [a-z]+){0,2}$/;
const SENTENCE_REQUIRED = ['sentenceId', 'visibleEntitySlugs', 'activities'] as const;
const SENTENCE_OPTIONAL = ['placementOverrides'] as const;
const ASSET_REQUIRED = ['entitySlug', 'assetId', 'source', 'heightMeters'] as const;
const SOUND_REQUIRED = ['soundId', 'entitySlug', 'prompt', 'durationSeconds'] as const;
const SOUND_OPTIONAL = ['word'] as const;

const ACTIVITY_FIELDS: Record<ActivityCategoryName, { required: readonly string[]; optional: readonly string[] }> = {
  'see-and-speak': {
    required: ['category', 'entitySlug', 'word', 'acceptedAnswers', 'nonverbalAlternative', 'grounding'],
    optional: ['hint', 'relatedWord'],
  },
  'spatial-placement': {
    required: ['category', 'subjectSlugs', 'relation', 'referenceSlug', 'grounding'],
    optional: ['relatedWord', 'questionActionId'],
  },
  'sound-association': {
    required: ['category', 'mode', 'entitySlug', 'soundId', 'grounding'],
    optional: ['relatedWord', 'distractorSlugs'],
  },
  'word-building': {
    required: ['category', 'word', 'entitySlug', 'grounding'],
    optional: ['relatedWord'],
  },
  'color-and-paint': {
    required: ['category', 'entitySlug', 'correctColor', 'distractorColors', 'grounding', 'questionTemplate'],
    optional: [],
  },
};

const COLOR_GROUNDINGS = ['story-text', 'illustration', 'appearance-recall'] as const;
const COLOR_QUESTION_TEMPLATES = ['what-color', 'recall-color'] as const;
/** How many words before the entity name the color word may appear ("little black bats"). */
const COLOR_WINDOW_WORDS = 3;

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

const show = (v: unknown): string => {
  const s = typeof v === 'string' ? v : (JSON.stringify(v) ?? String(v));
  return s.length > 40 ? `${s.slice(0, 40)}...` : s;
};

class Issues {
  readonly list: PlanValidationIssue[] = [];
  add(path: string, code: PlanValidationIssueCode, message: string): void {
    this.list.push({ path, code, message });
  }
}

function checkKeys(
  out: Issues,
  path: string,
  obj: Obj,
  required: readonly string[],
  optional: readonly string[] = [],
): void {
  for (const k of required) {
    if (!(k in obj)) out.add(`${path}.${k}`, 'MISSING_FIELD', `Missing required field "${k}".`);
  }
  for (const k of Object.keys(obj)) {
    if (!required.includes(k) && !optional.includes(k)) {
      out.add(`${path}.${show(k)}`, 'UNKNOWN_FIELD', `Unknown field "${show(k)}".`);
    }
  }
}

function expectArray(out: Issues, path: string, v: unknown): v is unknown[] {
  if (Array.isArray(v)) return true;
  out.add(path, 'INVALID_TYPE', 'Expected an array.');
  return false;
}

function expectString(out: Issues, path: string, v: unknown): v is string {
  if (typeof v === 'string') return true;
  out.add(path, 'INVALID_TYPE', 'Expected a string.');
  return false;
}

// ---------------------------------------------------------------------------
// Generation prompts
// ---------------------------------------------------------------------------

function checkGenerationPrompt(out: Issues, path: string, v: unknown, kind: GenerationPromptKind): void {
  const r = validateGenerationPrompt(v, kind);
  if (r.ok) return;
  const { min, max } = PROMPT_BOUNDS[kind];
  for (const reason of r.reasons) {
    switch (reason) {
      case 'type':
        out.add(path, 'INVALID_TYPE', 'Expected a string.');
        break;
      case 'length':
        out.add(path, 'LIMIT_EXCEEDED', `Generation prompt must be ${min}-${max} characters.`);
        break;
      case 'url':
        out.add(path, 'INVALID_ENUM', 'Generation prompt must not contain a URL.');
        break;
      case 'markup':
        out.add(path, 'INVALID_ENUM', 'Generation prompt must not contain angle brackets.');
        break;
      case 'control':
        out.add(path, 'INVALID_ENUM', 'Generation prompt must not contain control characters.');
        break;
      case 'instruction':
        out.add(path, 'INVALID_ENUM', 'Generation prompt must not contain instructions to the user or model.');
        break;
    }
  }
}

// ---------------------------------------------------------------------------
// Validator
// ---------------------------------------------------------------------------

interface AffordanceInfo {
  heightMeters: number;
  affordances: ReadonlySet<string>;
  clearanceMeters?: number;
  elevationMeters?: number;
  /** True only when `properName: true` was declared AND passed every proper-name check. */
  properName?: boolean;
  instanceCount?: number;
}

const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Case-sensitive whole-word occurrence (letters/digits/underscore are word characters). */
const occursAsWholeWord = (text: string, needle: string): boolean =>
  needle !== '' && new RegExp(`(?<![\\p{L}\\p{N}_])${escapeRegExp(needle)}(?![\\p{L}\\p{N}_])`, 'u').test(text);

const canon = (s: string): string => normalizeSpoken(s).join(' ');

/**
 * Validates an untrusted `ScenePlanIntent` against the source analysis and stage. Collects every
 * issue; never throws and never returns a partially accepted value.
 */
export function validateScenePlanIntent(
  raw: unknown,
  analysis: StorybookAnalysis,
  stage: StageConfig = DEFAULT_STAGE_CONFIG,
  options: PlanValidationOptions = {},
): PlanValidationResult {
  const out = new Issues();
  const L = SCENE_PLAN_LIMITS;

  if (!isObj(raw)) {
    out.add('$', 'INVALID_TYPE', 'Scene plan intent must be a JSON object.');
    return { ok: false, issues: out.list };
  }

  // ---- Analysis indexes ----
  const entityBySlug = new Map(analysis.entities.map((e) => [e.slug, e]));
  const sentenceById = new Map(analysis.sentences.map((s) => [s.id, s]));
  const storyText = analysis.sentences.map((s) => s.text).join(' ');
  const vocabByWord = new Map(analysis.vocabulary.map((v) => [v.word.toLowerCase(), v]));
  /**
   * A vocabulary entry for `word`, or for its regular plural when `word` is the singular
   * ("nest" for "nests", "berry" for "berries"), so activities can use the base form.
   */
  const vocabEntryFor = (word: string) =>
    vocabByWord.get(word) ??
    (word.length >= 2
      ? vocabByWord.get(`${word}s`) ?? vocabByWord.get(`${word}es`) ?? (word.endsWith('y') ? vocabByWord.get(`${word.slice(0, -1)}ies`) : undefined)
      : undefined);
  const wordsLinkedTo = (slug: string): Set<string> =>
    new Set(analysis.vocabulary.filter((v) => v.entitySlugs.includes(slug)).map((v) => v.word.toLowerCase()));

  checkKeys(out, '$', raw, TOP_KEYS, TOP_OPTIONAL_KEYS);
  if ('schemaVersion' in raw && raw.schemaVersion !== SCENE_PLAN_AGENT_OUTPUT_SCHEMA_VERSION) {
    out.add(
      'schemaVersion',
      'SCHEMA_VERSION_MISMATCH',
      `Expected schemaVersion "${SCENE_PLAN_AGENT_OUTPUT_SCHEMA_VERSION}", got ${show(raw.schemaVersion)}.`,
    );
  }

  /** Reports a malformed or unknown entity slug; returns true only for an existing analysis entity. */
  const checkEntityRef = (path: string, v: unknown): v is string => {
    if (!expectString(out, path, v)) return false;
    if (v.length > MAX_SLUG_CHARS || !SLUG_RE.test(v)) {
      out.add(path, 'INVALID_SLUG', `Invalid slug "${show(v)}".`);
      return false;
    }
    if (!entityBySlug.has(v)) {
      out.add(path, 'DANGLING_REFERENCE', `No entity with slug "${show(v)}".`);
      return false;
    }
    return true;
  };

  // ---- Sounds (declared before activities/hints reference them) ----
  const soundEntity = new Map<string, string>(); // soundId -> entitySlug
  if ('sounds' in raw && expectArray(out, 'sounds', raw.sounds)) {
    const seen = new Set<string>();
    raw.sounds.forEach((s, i) => {
      const p = `sounds[${i}]`;
      if (!isObj(s)) {
        out.add(p, 'INVALID_TYPE', 'Expected an object.');
        return;
      }
      checkKeys(out, p, s, SOUND_REQUIRED, SOUND_OPTIONAL);
      let entityOk = false;
      if ('entitySlug' in s) entityOk = checkEntityRef(`${p}.entitySlug`, s.entitySlug);
      if ('soundId' in s && expectString(out, `${p}.soundId`, s.soundId)) {
        if (s.soundId.length > MAX_SLUG_CHARS || !SLUG_RE.test(s.soundId)) {
          out.add(`${p}.soundId`, 'INVALID_SLUG', `Invalid sound id "${show(s.soundId)}".`);
        } else {
          if (seen.has(s.soundId)) {
            out.add(`${p}.soundId`, 'DUPLICATE_ENTITY_SLUG', `Duplicate sound id "${show(s.soundId)}".`);
          } else if (entityOk) {
            soundEntity.set(s.soundId, s.entitySlug as string);
          }
          seen.add(s.soundId);
        }
      }
      if ('word' in s && expectString(out, `${p}.word`, s.word)) {
        if (!vocabEntryFor(s.word.toLowerCase())) {
          out.add(`${p}.word`, 'DANGLING_REFERENCE', `No vocabulary word "${show(s.word)}".`);
        }
      }
      if ('prompt' in s) checkGenerationPrompt(out, `${p}.prompt`, s.prompt, 'sound');
      if ('durationSeconds' in s) {
        const d = s.durationSeconds;
        if (typeof d !== 'number' || !Number.isFinite(d)) {
          out.add(`${p}.durationSeconds`, 'INVALID_TYPE', 'Expected a finite number.');
        } else if (d < L.soundDurationSeconds.min || d > L.soundDurationSeconds.max) {
          out.add(
            `${p}.durationSeconds`,
            'LIMIT_EXCEEDED',
            `Duration must be within [${L.soundDurationSeconds.min}, ${L.soundDurationSeconds.max}] seconds.`,
          );
        }
      }
    });
  }

  // ---- Asset requests ----
  // One assetId may be requested by several entities (the Compiler dedupes it), but only with an
  // identical source and height; a conflicting redeclaration is rejected with ASSET_CONFLICT.
  const assetDeclarations = new Map<string, string>(); // assetId -> canonical source + height
  const assetPromptsBySlug = new Map<string, string[]>(); // entitySlug -> generate prompts (appearance-recall)
  if ('assets' in raw && expectArray(out, 'assets', raw.assets)) {
    raw.assets.forEach((a, i) => {
      const p = `assets[${i}]`;
      if (!isObj(a)) {
        out.add(p, 'INVALID_TYPE', 'Expected an object.');
        return;
      }
      checkKeys(out, p, a, ASSET_REQUIRED);
      if ('entitySlug' in a) checkEntityRef(`${p}.entitySlug`, a.entitySlug);
      if ('assetId' in a && expectString(out, `${p}.assetId`, a.assetId)) {
        if (a.assetId.length > MAX_SLUG_CHARS || !SLUG_RE.test(a.assetId)) {
          out.add(`${p}.assetId`, 'INVALID_SLUG', `Invalid asset id "${show(a.assetId)}".`);
        }
      }
      if ('heightMeters' in a) {
        if (typeof a.heightMeters !== 'number' || !Number.isFinite(a.heightMeters)) {
          out.add(`${p}.heightMeters`, 'INVALID_TYPE', 'Expected a finite number.');
        } else if (a.heightMeters <= 0) {
          out.add(`${p}.heightMeters`, 'LIMIT_EXCEEDED', 'heightMeters must be greater than 0.');
        }
      }
      if ('source' in a) {
        const sp = `${p}.source`;
        const src = a.source;
        if (!isObj(src)) {
          out.add(sp, 'INVALID_TYPE', 'Expected an object.');
        } else if (src.kind === 'generate') {
          checkKeys(out, sp, src, ['kind', 'prompt']);
          if (typeof a.entitySlug === 'string' && typeof src.prompt === 'string') {
            assetPromptsBySlug.set(a.entitySlug, [...(assetPromptsBySlug.get(a.entitySlug) ?? []), src.prompt]);
          }
          if ('prompt' in src) checkGenerationPrompt(out, `${sp}.prompt`, src.prompt, 'asset');
          // With an appearance the prompt may use words from the story text or that appearance only
          // (plus the fixed frame). Entities without an appearance keep the previous behavior.
          const appearance = typeof a.entitySlug === 'string' ? entityBySlug.get(a.entitySlug)?.appearance : undefined;
          if (appearance && typeof src.prompt === 'string') {
            const unknown = ungroundedPromptWords(src.prompt, storyText, appearance.text);
            if (unknown.length > 0) {
              out.add(
                `${sp}.prompt`,
                'INVALID_ENUM',
                `Generation prompt uses words that come from neither the story text nor the entity's appearance: ${unknown.slice(0, 5).map(show).join(', ')}.`,
              );
            }
          }
        } else if (src.kind === 'procedural') {
          checkKeys(out, sp, src, ['kind', 'shape', 'color']);
          for (const key of ['shape', 'color'] as const) {
            if (key in src && expectString(out, `${sp}.${key}`, src[key]) && !PROCEDURAL_TOKEN.test(src[key] as string)) {
              out.add(`${sp}.${key}`, 'INVALID_TYPE', `${key} must be 1-32 characters of letters, digits, spaces, "#" or "-".`);
            }
          }
        } else {
          out.add(`${sp}.kind`, 'INVALID_ENUM', `Invalid asset source kind ${show(src.kind)}.`);
        }
      }
      if (
        typeof a.assetId === 'string' &&
        isObj(a.source) &&
        typeof a.heightMeters === 'number' &&
        Number.isFinite(a.heightMeters) &&
        (a.source.kind === 'generate' || a.source.kind === 'procedural')
      ) {
        const src = a.source;
        const canonical = JSON.stringify(
          src.kind === 'generate'
            ? ['generate', src.prompt, a.heightMeters]
            : ['procedural', src.shape, src.color, a.heightMeters],
        );
        const previous = assetDeclarations.get(a.assetId);
        if (previous === undefined) {
          assetDeclarations.set(a.assetId, canonical);
        } else if (previous !== canonical) {
          out.add(
            `${p}.assetId`,
            'ASSET_CONFLICT',
            `Asset id "${show(a.assetId)}" is declared again with a different source or height.`,
          );
        }
      }
    });
  }

  // ---- Entity affordances ----
  const aff = new Map<string, AffordanceInfo>();
  if ('entityAffordances' in raw && expectArray(out, 'entityAffordances', raw.entityAffordances)) {
    const seen = new Set<string>();
    raw.entityAffordances.forEach((a, i) => {
      const p = `entityAffordances[${i}]`;
      if (!isObj(a)) {
        out.add(p, 'INVALID_TYPE', 'Expected an object.');
        return;
      }
      checkKeys(out, p, a, AFFORDANCE_REQUIRED, AFFORDANCE_OPTIONAL);
      let slug: string | undefined;
      if ('slug' in a && checkEntityRef(`${p}.slug`, a.slug)) {
        slug = a.slug;
        if (seen.has(slug)) out.add(`${p}.slug`, 'DUPLICATE_ENTITY_SLUG', `Duplicate affordance entry for "${show(slug)}".`);
        seen.add(slug);
      }
      let height: number | undefined;
      if ('heightMeters' in a) {
        if (typeof a.heightMeters !== 'number' || !Number.isFinite(a.heightMeters)) {
          out.add(`${p}.heightMeters`, 'INVALID_TYPE', 'Expected a finite number.');
        } else if (a.heightMeters <= 0) {
          out.add(`${p}.heightMeters`, 'LIMIT_EXCEEDED', 'heightMeters must be greater than 0.');
        } else {
          height = a.heightMeters;
        }
      }
      if ('kind' in a) {
        if (a.kind !== 'character' && a.kind !== 'object') {
          out.add(`${p}.kind`, 'INVALID_ENUM', `Invalid kind ${show(a.kind)}.`);
        } else if (slug !== undefined && entityBySlug.get(slug)!.kind !== a.kind) {
          out.add(`${p}.kind`, 'INVALID_ENUM', `Kind "${a.kind}" differs from the analysis kind of "${slug}".`);
        }
      }
      const affs = new Set<string>();
      if ('affordances' in a && expectArray(out, `${p}.affordances`, a.affordances)) {
        a.affordances.forEach((x, j) => {
          if (x !== 'container' && x !== 'surface') {
            out.add(`${p}.affordances[${j}]`, 'INVALID_ENUM', `Invalid affordance ${show(x)}.`);
          } else {
            affs.add(x);
          }
        });
      }
      const info: AffordanceInfo = { heightMeters: height ?? 0, affordances: affs };
      if ('properName' in a) {
        const pp = `${p}.properName`;
        if (typeof a.properName !== 'boolean') {
          out.add(pp, 'INVALID_TYPE', 'Expected a boolean.');
        } else if (a.properName && slug !== undefined) {
          const entity = entityBySlug.get(slug)!;
          const own = analysis.sentences.filter((s) => entity.sentenceIds.includes(s.id) || s.entitySlugs.includes(slug!));
          let ok = true;
          if (entity.kind !== 'character') {
            out.add(pp, 'INVALID_ENUM', `properName is only allowed for characters; "${slug}" is an ${entity.kind}.`);
            ok = false;
          }
          if (!/^\p{Lu}/u.test(entity.label)) {
            out.add(pp, 'INVALID_ENUM', `properName requires the label "${show(entity.label)}" to start with an uppercase letter.`);
            ok = false;
          }
          if (!own.some((s) => occursAsWholeWord(s.text, entity.label))) {
            out.add(pp, 'INVALID_ENUM', `properName requires the label "${show(entity.label)}" to occur verbatim in a sentence of "${slug}".`);
            ok = false;
          }
          if (ok) info.properName = true;
        }
      }
      if ('instanceCount' in a) {
        const v = a.instanceCount;
        const { min, max } = L.instanceCount;
        if (typeof v !== 'number' || !Number.isInteger(v)) {
          out.add(`${p}.instanceCount`, 'INVALID_TYPE', 'instanceCount must be an integer.');
        } else if (v < min || v > max) {
          out.add(`${p}.instanceCount`, 'LIMIT_EXCEEDED', `instanceCount must be ${min}-${max}.`);
        } else {
          info.instanceCount = v;
        }
      }
      if ('instanceVariants' in a && (!Array.isArray(a.instanceVariants) || a.instanceVariants.some((t) => typeof t !== 'string') || a.instanceVariants.length > (info.instanceCount ?? 1))) {
        out.add(`${p}.instanceVariants`, 'INVALID_TYPE', 'instanceVariants must be an array of strings, at most instanceCount long.');
      }
      if ('effects' in a && (!Array.isArray(a.effects) || a.effects.length > L.maxEffectsPerEntity || a.effects.some((x) => !(ENTITY_EFFECTS as readonly unknown[]).includes(x)))) {
        out.add(`${p}.effects`, 'INVALID_ENUM', `effects must list at most ${L.maxEffectsPerEntity} of: ${ENTITY_EFFECTS.join(', ')}.`);
      }
      for (const key of ['clearanceMeters', 'elevationMeters'] as const) {
        if (!(key in a)) continue;
        const v = a[key];
        if (typeof v !== 'number' || !Number.isFinite(v)) {
          out.add(`${p}.${key}`, 'INVALID_TYPE', 'Expected a finite number.');
        } else if (v < 0) {
          out.add(`${p}.${key}`, 'LIMIT_EXCEEDED', `${key} must not be negative.`);
        } else {
          info[key] = v;
        }
      }
      if (slug !== undefined && height !== undefined) {
        // An entity that can never fit in the reach box (even centred on the stage surface) is unplaceable.
        const fp = deriveFootprint(height, stage);
        const r = stage.reachBox;
        const centre = { x: (r.minX + r.maxX) / 2, y: stage.surfaceHeightMeters, z: (r.minZ + r.maxZ) / 2 };
        if (!withinReachBox(centre, fp, stage)) {
          out.add(`${p}.heightMeters`, 'PLACEMENT_UNRESOLVABLE', `Entity "${slug}" can never fit inside the reach box.`);
        }
        if (!aff.has(slug)) aff.set(slug, info);
      }
    });
  }

  // ---- Relation / affordance checks (Requirements 3.1-3.5) ----
  const checkRelation = (path: string, relation: SpatialRelation, subject: string, reference: string): void => {
    if (subject === reference) {
      out.add(path, 'PLACEMENT_UNRESOLVABLE', `Entity "${show(subject)}" cannot be placed relative to itself.`);
      return;
    }
    const ref = aff.get(reference);
    switch (relation) {
      case 'inside':
        if (!ref?.affordances.has('container')) {
          out.add(path, 'PLACEMENT_UNRESOLVABLE', `"inside" requires "${show(reference)}" to declare the container affordance.`);
        }
        break;
      case 'on':
        if (!ref?.affordances.has('surface')) {
          out.add(path, 'PLACEMENT_UNRESOLVABLE', `"on" requires "${show(reference)}" to declare the surface affordance.`);
        }
        break;
      case 'under': {
        if (!ref?.affordances.has('surface')) {
          out.add(path, 'PLACEMENT_UNRESOLVABLE', `"under" requires "${show(reference)}" to declare the surface affordance.`);
        }
        const subjectHeight = aff.get(subject)?.heightMeters;
        const clearance = ref?.clearanceMeters ?? ref?.elevationMeters ?? 0;
        if (subjectHeight === undefined) {
          out.add(path, 'PLACEMENT_UNRESOLVABLE', `"${show(subject)}" has no declared height.`);
        } else if (clearance < subjectHeight) {
          out.add(path, 'PLACEMENT_UNRESOLVABLE', `Clearance ${clearance} m is less than the subject height ${subjectHeight} m.`);
        }
        break;
      }
      case 'below': {
        const subjectHeight = aff.get(subject)?.heightMeters;
        const elevation = ref?.elevationMeters ?? 0;
        if (subjectHeight === undefined) {
          out.add(path, 'PLACEMENT_UNRESOLVABLE', `"${show(subject)}" has no declared height.`);
        } else if (elevation < subjectHeight) {
          out.add(path, 'PLACEMENT_UNRESOLVABLE', `Elevation ${elevation} m is less than the subject height ${subjectHeight} m.`);
        }
        break;
      }
      case 'give-to':
        if (entityBySlug.get(reference)?.kind !== 'character') {
          out.add(path, 'PLACEMENT_UNRESOLVABLE', `"give-to" requires "${show(reference)}" to be a character.`);
        }
        break;
      default:
        break; // near, beside, above, in-front-of, behind need no affordance
    }
  };

  // ---- Placements ----
  type ParsedPlacement = { kind: 'anchor' } | { kind: 'relative'; referenceSlug: string };
  /** Validates one Placement. `subject` is the entity being placed, when known. */
  const checkPlacement = (path: string, p: unknown, subject: string | undefined): ParsedPlacement | undefined => {
    if (!isObj(p)) {
      out.add(path, 'INVALID_TYPE', 'Expected an object.');
      return undefined;
    }
    if (p.kind === 'anchor') {
      checkKeys(out, path, p, ['kind', 'anchor']);
      if ('anchor' in p) {
        if (typeof p.anchor !== 'string' || !STAGE_ANCHOR_NAMES.includes(p.anchor as StageAnchorName) || !(p.anchor in stage.anchors)) {
          out.add(`${path}.anchor`, 'INVALID_ENUM', `Invalid anchor ${show(p.anchor)}.`);
          return undefined;
        }
      }
      return { kind: 'anchor' };
    }
    if (p.kind === 'relative') {
      checkKeys(out, path, p, ['kind', 'relation', 'referenceSlug']);
      let relation: SpatialRelation | undefined;
      if ('relation' in p) {
        if (typeof p.relation !== 'string' || !SPATIAL_RELATIONS.includes(p.relation as SpatialRelation)) {
          out.add(`${path}.relation`, 'INVALID_ENUM', `Unsupported relation ${show(p.relation)}.`);
        } else {
          relation = p.relation as SpatialRelation;
        }
      }
      let ref: string | undefined;
      if ('referenceSlug' in p && checkEntityRef(`${path}.referenceSlug`, p.referenceSlug)) ref = p.referenceSlug;
      if (relation && ref && subject !== undefined) checkRelation(path, relation, subject, ref);
      return ref ? { kind: 'relative', referenceSlug: ref } : undefined;
    }
    out.add(`${path}.kind`, 'INVALID_ENUM', `Invalid placement kind ${show(p.kind)}.`);
    return undefined;
  };

  const defaultPlacements = new Map<string, ParsedPlacement>();
  if ('defaultPlacements' in raw) {
    if (!isObj(raw.defaultPlacements)) {
      out.add('defaultPlacements', 'INVALID_TYPE', 'Expected an object.');
    } else {
      for (const key of Object.keys(raw.defaultPlacements)) {
        const p = `defaultPlacements.${show(key)}`;
        if (!checkEntityRef(`${p}`, key)) continue;
        const parsed = checkPlacement(p, raw.defaultPlacements[key], key);
        if (parsed) defaultPlacements.set(key, parsed);
      }
    }
  }

  // ---- Sentences ----
  let wordBuildingCount = 0;
  const coveredSentences = new Set<string>();
  if ('sentences' in raw && expectArray(out, 'sentences', raw.sentences)) {
    raw.sentences.forEach((s, i) => {
      const p = `sentences[${i}]`;
      if (!isObj(s)) {
        out.add(p, 'INVALID_TYPE', 'Expected an object.');
        return;
      }
      checkKeys(out, p, s, SENTENCE_REQUIRED, SENTENCE_OPTIONAL);

      let sentence = undefined as StorybookAnalysis['sentences'][number] | undefined;
      if ('sentenceId' in s && expectString(out, `${p}.sentenceId`, s.sentenceId)) {
        sentence = sentenceById.get(s.sentenceId);
        if (!sentence) {
          out.add(`${p}.sentenceId`, 'DANGLING_REFERENCE', `No sentence with id "${show(s.sentenceId)}".`);
        } else {
          if (coveredSentences.has(s.sentenceId)) {
            out.add(`${p}.sentenceId`, 'DUPLICATE_SENTENCE_ID', `Duplicate sentence id "${show(s.sentenceId)}".`);
          }
          coveredSentences.add(s.sentenceId);
        }
      }

      // Visible entities
      const visible = new Set<string>();
      if ('visibleEntitySlugs' in s && expectArray(out, `${p}.visibleEntitySlugs`, s.visibleEntitySlugs)) {
        s.visibleEntitySlugs.forEach((slug, j) => {
          const sp = `${p}.visibleEntitySlugs[${j}]`;
          if (!checkEntityRef(sp, slug)) return;
          if (visible.has(slug)) out.add(sp, 'DUPLICATE_ENTITY_SLUG', `Duplicate visible entity "${show(slug)}".`);
          visible.add(slug);
          if (!aff.has(slug)) {
            out.add(sp, 'MISSING_FIELD', `Visible entity "${show(slug)}" has no valid entityAffordances entry.`);
          }
        });
      }

      // Placement overrides
      const overrides = new Map<string, ParsedPlacement>();
      if ('placementOverrides' in s) {
        if (!isObj(s.placementOverrides)) {
          out.add(`${p}.placementOverrides`, 'INVALID_TYPE', 'Expected an object.');
        } else {
          for (const key of Object.keys(s.placementOverrides)) {
            const op = `${p}.placementOverrides.${show(key)}`;
            if (!checkEntityRef(op, key)) continue;
            if (!visible.has(key)) {
              out.add(op, 'PLACEMENT_UNRESOLVABLE', `Override targets "${show(key)}", which is not visible in this sentence.`);
            }
            const parsed = checkPlacement(op, s.placementOverrides[key], key);
            if (parsed) overrides.set(key, parsed);
          }
        }
      }

      // Effective placement of every visible entity: present, reference visible, no cycles.
      const effective = new Map<string, ParsedPlacement | undefined>();
      for (const slug of visible) {
        const e = overrides.get(slug) ?? defaultPlacements.get(slug);
        const declared =
          overrides.has(slug) ||
          defaultPlacements.has(slug) ||
          (isObj(s.placementOverrides) && slug in s.placementOverrides) ||
          (isObj(raw.defaultPlacements) && slug in raw.defaultPlacements);
        if (!declared) {
          out.add(`${p}.visibleEntitySlugs`, 'PLACEMENT_UNRESOLVABLE', `Visible entity "${slug}" has no default placement or override.`);
        }
        effective.set(slug, e);
      }
      for (const [slug, e] of effective) {
        if (e?.kind === 'relative' && !visible.has(e.referenceSlug)) {
          out.add(
            `${p}.visibleEntitySlugs`,
            'PLACEMENT_UNRESOLVABLE',
            `Entity "${slug}" is placed relative to "${e.referenceSlug}", which is not visible in this sentence.`,
          );
        }
      }
      for (const start of effective.keys()) {
        const trail = new Set<string>([start]);
        let cur = effective.get(start);
        while (cur?.kind === 'relative') {
          if (cur.referenceSlug === start) {
            out.add(`${p}.visibleEntitySlugs`, 'PLACEMENT_UNRESOLVABLE', `Placement of "${start}" is circular.`);
            break;
          }
          if (trail.has(cur.referenceSlug)) break; // cycle not through `start`; reported from its own start
          trail.add(cur.referenceSlug);
          cur = effective.get(cur.referenceSlug);
        }
      }

      // Activities
      if ('activities' in s && expectArray(out, `${p}.activities`, s.activities)) {
        if (s.activities.length > L.maxActivitiesPerSentence) {
          out.add(
            `${p}.activities`,
            'LIMIT_EXCEEDED',
            `${s.activities.length} activities; the limit is ${L.maxActivitiesPerSentence}.`,
          );
        }
        s.activities.forEach((a, j) => validateActivity(`${p}.activities[${j}]`, a, sentence, visible));
      }
    });
  }
  if (wordBuildingCount > COLOR_AND_PAINT_LIMITS.maxWordBuildingPerPage) {
    out.add(
      'sentences',
      'LIMIT_EXCEEDED',
      `${wordBuildingCount} word-building activities on the page; the limit is ${COLOR_AND_PAINT_LIMITS.maxWordBuildingPerPage}.`,
    );
  }
  for (const sentence of analysis.sentences) {
    if (!coveredSentences.has(sentence.id)) {
      out.add('sentences', 'SENTENCE_MISMATCH', `Sentence "${sentence.id}" is missing from the plan.`);
    }
  }

  // ---- Activities ----
  function validateActivity(
    path: string,
    a: unknown,
    sentence: StorybookAnalysis['sentences'][number] | undefined,
    visible: ReadonlySet<string>,
  ): void {
    if (!isObj(a)) {
      out.add(path, 'INVALID_TYPE', 'Expected an object.');
      return;
    }
    const category = a.category;
    if (!ACTIVITY_CATEGORIES.includes(category as ActivityCategoryName)) {
      out.add(`${path}.category`, 'INVALID_ENUM', `Invalid activity category ${show(category)}.`);
      return;
    }
    const cat = category as ActivityCategoryName;
    if (cat === 'see-and-speak' && options.legacySeeAndSpeak === 'reject') {
      out.add(
        `${path}.category`,
        'ACTIVITY_CATEGORY_RETIRED',
        '"see-and-speak" is retired for new plans; use another category such as "color-and-paint".',
      );
      return;
    }
    if (cat === 'word-building') wordBuildingCount++;
    const fields = ACTIVITY_FIELDS[cat];
    const allowed = new Set([...fields.required, ...fields.optional]);
    const foreign = new Set(
      ACTIVITY_CATEGORIES.filter((c) => c !== cat).flatMap((c) => [
        ...ACTIVITY_FIELDS[c].required,
        ...ACTIVITY_FIELDS[c].optional,
      ]),
    );
    let mismatch = false;
    for (const k of Object.keys(a)) {
      if (allowed.has(k)) continue;
      if (foreign.has(k)) {
        mismatch = true;
        out.add(`${path}.${show(k)}`, 'ACTIVITY_CATEGORY_MISMATCH', `Field "${show(k)}" does not belong to category "${cat}".`);
      } else {
        out.add(`${path}.${show(k)}`, 'UNKNOWN_FIELD', `Unknown field "${show(k)}".`);
      }
    }
    if (!mismatch) {
      // No foreign key, but the whole object may be a complete, valid field set of another
      // category that happens to be a subset of this one's (e.g. word-building fields declared
      // as see-and-speak). That is a category mismatch, not merely missing fields.
      const keys = Object.keys(a);
      const other = ACTIVITY_CATEGORIES.find(
        (c) =>
          c !== cat &&
          ACTIVITY_FIELDS[c].required.every((k) => k in a) &&
          keys.every((k) => ACTIVITY_FIELDS[c].required.includes(k) || ACTIVITY_FIELDS[c].optional.includes(k)),
      );
      if (other !== undefined && fields.required.some((k) => !(k in a))) {
        mismatch = true;
        out.add(`${path}.category`, 'ACTIVITY_CATEGORY_MISMATCH', `Fields match category "${other}", not "${cat}".`);
      }
    }
    if (!mismatch) {
      for (const k of fields.required) {
        if (!(k in a)) out.add(`${path}.${k}`, 'MISSING_FIELD', `Missing required field "${k}".`);
      }
    }

    // Entities and words this activity depends on (for grounding)
    const entities: Array<{ path: string; slug: string }> = [];
    const words: Array<{ path: string; word: string }> = [];

    const entityField = (key: string): string | undefined => {
      if (!(key in a)) return undefined;
      const ok = checkEntityRef(`${path}.${key}`, a[key]);
      if (!ok) return undefined;
      entities.push({ path: `${path}.${key}`, slug: a[key] as string });
      return a[key] as string;
    };

    /** The activity word must be a vocabulary word linked to the entity. */
    const wordField = (entity: string | undefined): string | undefined => {
      if (!('word' in a) || !expectString(out, `${path}.word`, a.word)) return undefined;
      if (a.word.length === 0 || a.word.length > MAX_WORD_CHARS) {
        out.add(`${path}.word`, 'LIMIT_EXCEEDED', `word must be 1-${MAX_WORD_CHARS} characters.`);
        return undefined;
      }
      const entry = vocabEntryFor(a.word.toLowerCase());
      if (!entry) {
        out.add(`${path}.word`, 'DANGLING_REFERENCE', `No vocabulary word "${show(a.word)}".`);
        return undefined;
      }
      if (entity !== undefined && !entry.entitySlugs.includes(entity)) {
        out.add(`${path}.word`, 'DANGLING_REFERENCE', `Vocabulary word "${show(a.word)}" is not linked to entity "${entity}".`);
        return undefined;
      }
      // Grounding uses the vocabulary form actually in the text ("nests" for "nest").
      words.push({ path: `${path}.word`, word: entry.word.toLowerCase() });
      return a.word;
    };

    const requireVisible = (slug: string | undefined, p: string): void => {
      if (slug !== undefined && !visible.has(slug)) {
        out.add(p, 'ACTIVITY_GROUNDING_INVALID', `Entity "${slug}" is not visible in this sentence.`);
      }
    };

    switch (cat) {
      case 'see-and-speak': {
        const entity = entityField('entitySlug');
        requireVisible(entity, `${path}.entitySlug`);
        const word = wordField(entity);
        validateSeeAndSpeak(path, a, entity, word);
        break;
      }
      case 'spatial-placement': {
        const subjects: string[] = [];
        if ('subjectSlugs' in a && expectArray(out, `${path}.subjectSlugs`, a.subjectSlugs)) {
          const list = a.subjectSlugs;
          if (list.length < 1 || list.length > L.maxSubjectsPerPlacement) {
            out.add(`${path}.subjectSlugs`, 'LIMIT_EXCEEDED', `Expected 1-${L.maxSubjectsPerPlacement} subjects, got ${list.length}.`);
          }
          const seen = new Set<string>();
          list.forEach((slug, k) => {
            const sp = `${path}.subjectSlugs[${k}]`;
            if (!checkEntityRef(sp, slug)) return;
            if (seen.has(slug)) out.add(sp, 'DUPLICATE_ENTITY_SLUG', `Duplicate subject "${show(slug)}".`);
            seen.add(slug);
            subjects.push(slug);
            entities.push({ path: sp, slug });
            requireVisible(slug, sp);
          });
        }
        const reference = entityField('referenceSlug');
        requireVisible(reference, `${path}.referenceSlug`);
        let relation: SpatialRelation | undefined;
        if ('relation' in a) {
          if (typeof a.relation !== 'string' || !SPATIAL_RELATIONS.includes(a.relation as SpatialRelation)) {
            out.add(`${path}.relation`, 'INVALID_ENUM', `Unsupported relation ${show(a.relation)}.`);
          } else {
            relation = a.relation as SpatialRelation;
          }
        }
        if (relation && reference) for (const subject of subjects) checkRelation(`${path}.relation`, relation, subject, reference);
        if ('questionActionId' in a && expectString(out, `${path}.questionActionId`, a.questionActionId)) {
          const qp = `${path}.questionActionId`;
          const action = analysis.sentences.flatMap((s) => s.actions).find((x) => x.id === a.questionActionId);
          const plural = subjects.length > 1 || subjects.some((s) => (aff.get(s)?.instanceCount ?? 1) > 1);
          if (!action) {
            out.add(qp, 'DANGLING_REFERENCE', `No analysis action "${show(a.questionActionId)}".`);
          } else if (action.actorSlug === null || !subjects.includes(action.actorSlug)) {
            out.add(qp, 'ACTIVITY_GROUNDING_INVALID', `Action "${action.id}" is not performed by a subject of this activity.`);
          } else if (!QUESTION_VERB.test(action.verb)) {
            out.add(qp, 'INVALID_TYPE', `Action verb ${show(action.verb)} cannot be used in a question.`);
          } else if (!plural) {
            out.add(qp, 'INVALID_ENUM', 'A comprehension question needs plural subjects (several subjects or instanceCount > 1).');
          }
        }
        break;
      }
      case 'sound-association': {
        const entity = entityField('entitySlug');
        requireVisible(entity, `${path}.entitySlug`);
        if ('mode' in a && a.mode !== 'touch-to-hear' && a.mode !== 'hear-and-find') {
          out.add(`${path}.mode`, 'INVALID_ENUM', `Invalid sound mode ${show(a.mode)}.`);
        }
        if ('soundId' in a && expectString(out, `${path}.soundId`, a.soundId)) {
          const owner = soundEntity.get(a.soundId);
          if (owner === undefined) {
            out.add(`${path}.soundId`, 'DANGLING_REFERENCE', `No declared sound "${show(a.soundId)}".`);
          } else if (entity !== undefined && owner !== entity) {
            out.add(`${path}.soundId`, 'INVALID_ENUM', `Sound "${show(a.soundId)}" belongs to a different entity.`);
          }
        }
        if ('distractorSlugs' in a) {
          const dp = `${path}.distractorSlugs`;
          if (a.mode !== 'hear-and-find') {
            out.add(dp, 'INVALID_ENUM', 'distractorSlugs is only allowed for hear-and-find.');
          } else if (expectArray(out, dp, a.distractorSlugs)) {
            const list = a.distractorSlugs;
            const { min, max } = L.soundDistractors;
            if (list.length < min || list.length > max) out.add(dp, 'LIMIT_EXCEEDED', `Expected ${min}-${max} distractors, got ${list.length}.`);
            const ownsSound = new Set(soundEntity.values());
            const seen = new Set<string>();
            list.forEach((slug, k) => {
              const sp = `${dp}[${k}]`;
              if (!checkEntityRef(sp, slug)) return;
              if (slug === entity) out.add(sp, 'INVALID_ENUM', 'A distractor cannot be the sound source.');
              else if (ownsSound.has(slug)) out.add(sp, 'INVALID_ENUM', `Distractor "${slug}" has its own declared sound, which would be ambiguous.`);
              if (seen.has(slug)) out.add(sp, 'DUPLICATE_ENTITY_SLUG', `Duplicate distractor "${slug}".`);
              seen.add(slug);
              requireVisible(slug, sp);
            });
          }
        }
        break;
      }
      case 'color-and-paint': {
        const entity = entityField('entitySlug');
        requireVisible(entity, `${path}.entitySlug`);
        validateColorAndPaint(path, a, entity, sentence);
        break;
      }
      case 'word-building': {
        const entity = entityField('entitySlug');
        requireVisible(entity, `${path}.entitySlug`);
        const word = wordField(entity);
        if (word !== undefined) {
          const normalized = normalizeWord(word);
          if (!normalized.ok && normalized.reason === 'char') {
            out.add(`${path}.word`, 'INVALID_TYPE', 'Word-building words may contain only the letters A-Z.');
          } else if (!normalized.ok) {
            out.add(
              `${path}.word`,
              'LIMIT_EXCEEDED',
              `Word-building words must have ${L.wordBuildingLetters.min}-${L.wordBuildingLetters.max} letters.`,
            );
          }
        }
        break;
      }
    }

    // ---- Grounding ----
    if ('grounding' in a && cat !== 'color-and-paint') {
      if (a.grounding !== 'sentence' && a.grounding !== 'related') {
        out.add(`${path}.grounding`, 'INVALID_ENUM', `Invalid grounding ${show(a.grounding)}.`);
      } else if (sentence) {
        const sentenceWords = new Set(
          analysis.vocabulary.filter((v) => v.sentenceIds.includes(sentence.id)).map((v) => v.word.toLowerCase()),
        );
        if (a.grounding === 'sentence') {
          for (const e of entities) {
            if (!sentence.entitySlugs.includes(e.slug)) {
              out.add(e.path, 'ACTIVITY_GROUNDING_INVALID', `Entity "${e.slug}" is not in sentence ${sentence.id}.`);
            }
          }
          for (const w of words) {
            if (!sentenceWords.has(w.word)) {
              out.add(w.path, 'ACTIVITY_GROUNDING_INVALID', `Word "${show(w.word)}" is not in the vocabulary of sentence ${sentence.id}.`);
            }
          }
          if ('relatedWord' in a) {
            out.add(`${path}.relatedWord`, 'ACTIVITY_GROUNDING_INVALID', 'relatedWord is only valid with "related" grounding.');
          }
        } else if (!('relatedWord' in a)) {
          out.add(`${path}.relatedWord`, 'ACTIVITY_GROUNDING_INVALID', '"related" grounding requires a relatedWord.');
        } else if (typeof a.relatedWord !== 'string') {
          out.add(`${path}.relatedWord`, 'INVALID_TYPE', 'Expected a string.');
        } else {
          const entry = vocabByWord.get(a.relatedWord.toLowerCase());
          if (!entry || !entry.sentenceIds.some((id) => id !== sentence.id)) {
            out.add(
              `${path}.relatedWord`,
              'ACTIVITY_GROUNDING_INVALID',
              `relatedWord "${show(a.relatedWord)}" is not a vocabulary word used elsewhere in the story.`,
            );
          }
        }
      }
    }
  }

  // ---- Color & Paint ----
  function validateColorAndPaint(
    path: string,
    a: Obj,
    entity: string | undefined,
    sentence: StorybookAnalysis['sentences'][number] | undefined,
  ): void {
    const isPalette = (v: unknown): v is PaletteColor => typeof v === 'string' && (PALETTE_COLORS as readonly string[]).includes(v);
    let correct: PaletteColor | undefined;
    if ('correctColor' in a) {
      if (isPalette(a.correctColor)) correct = a.correctColor;
      else out.add(`${path}.correctColor`, 'INVALID_ENUM', `Color ${show(a.correctColor)} is not in the palette (${PALETTE_COLORS.join(', ')}).`);
    }
    if ('distractorColors' in a && expectArray(out, `${path}.distractorColors`, a.distractorColors)) {
      const dp = `${path}.distractorColors`;
      const { min, max } = COLOR_AND_PAINT_LIMITS.distractors;
      if (a.distractorColors.length < min || a.distractorColors.length > max) {
        out.add(dp, 'LIMIT_EXCEEDED', `Expected ${min}-${max} distractor colors, got ${a.distractorColors.length}.`);
      }
      const seen = new Set<string>();
      a.distractorColors.forEach((c, k) => {
        const cp = `${dp}[${k}]`;
        if (!isPalette(c)) {
          out.add(cp, 'INVALID_ENUM', `Color ${show(c)} is not in the palette (${PALETTE_COLORS.join(', ')}).`);
          return;
        }
        if (c === correct) out.add(cp, 'INVALID_ENUM', `Distractor "${c}" repeats the correct color.`);
        else if (seen.has(c)) out.add(cp, 'DUPLICATE_VOCAB_WORD', `Duplicate distractor color "${c}".`);
        seen.add(c);
      });
    }
    let template: string | undefined;
    if ('questionTemplate' in a) {
      if ((COLOR_QUESTION_TEMPLATES as readonly unknown[]).includes(a.questionTemplate)) template = a.questionTemplate as string;
      else out.add(`${path}.questionTemplate`, 'INVALID_ENUM', `Invalid question template ${show(a.questionTemplate)}.`);
    }
    if (!('grounding' in a)) return;
    const gp = `${path}.grounding`;
    if (!(COLOR_GROUNDINGS as readonly unknown[]).includes(a.grounding)) {
      out.add(gp, 'INVALID_ENUM', `Invalid color grounding ${show(a.grounding)}.`);
      return;
    }
    if (correct === undefined || entity === undefined) return; // reported above
    if (a.grounding === 'story-text') {
      const forms = entityNameForms(
        entityBySlug.get(entity)!.label,
        entity,
        analysis.vocabulary.filter((v) => v.entitySlugs.includes(entity)).map((v) => v.word),
      );
      const words = (sentence?.text ?? '').toLowerCase().split(/[^\p{L}'-]+/u).filter(Boolean);
      const grounded = words.some(
        (w, i) => forms.has(w) && words.slice(Math.max(0, i - COLOR_WINDOW_WORDS), i).includes(correct),
      );
      if (!grounded) {
        out.add(
          gp,
          'ACTIVITY_GROUNDING_INVALID',
          `Color "${correct}" does not appear within ${COLOR_WINDOW_WORDS} words before "${entity}" in sentence ${sentence?.id ?? '?'}.`,
        );
      }
    } else if (a.grounding === 'illustration') {
      // Provable only from a parent-confirmed appearance whose text names the color.
      const verdict = illustrationColorGrounding(entityBySlug.get(entity)?.appearance, correct);
      if (verdict === 'no-appearance') {
        out.add(gp, 'ACTIVITY_GROUNDING_INVALID', 'Illustration grounding is not available: the entity has no appearance in the analysis.');
      } else if (verdict === 'unconfirmed') {
        out.add(gp, 'ACTIVITY_GROUNDING_INVALID', 'Illustration grounding needs a confirmed appearance: the parent has not confirmed this entity\'s appearance.');
      } else if (verdict === 'color-missing') {
        out.add(gp, 'ACTIVITY_GROUNDING_INVALID', `Color "${correct}" does not appear in the confirmed appearance of "${entity}".`);
      }
    } else {
      if (template !== 'recall-color') {
        out.add(`${path}.questionTemplate`, 'ACTIVITY_GROUNDING_INVALID', 'appearance-recall must use the "recall-color" question template.');
      }
      const inPrompt = (assetPromptsBySlug.get(entity) ?? []).some((p) => occursAsWholeWord(p.toLowerCase(), correct));
      if (!inPrompt) {
        out.add(gp, 'ACTIVITY_GROUNDING_INVALID', `Color "${correct}" does not appear in the asset prompt of "${entity}".`);
      }
    }
  }

  // ---- See & Speak ----
  function validateSeeAndSpeak(path: string, a: Obj, entity: string | undefined, word: string | undefined): void {
    const L2 = SCENE_PLAN_LIMITS.acceptedAnswers;
    const properName = entity !== undefined && aff.get(entity)?.properName === true;

    // Accepted answers
    let answers: string[] | undefined;
    if ('acceptedAnswers' in a && expectArray(out, `${path}.acceptedAnswers`, a.acceptedAnswers)) {
      const list = a.acceptedAnswers;
      const ap = `${path}.acceptedAnswers`;
      if (list.length < L2.minCount || list.length > L2.maxCount) {
        out.add(ap, 'LIMIT_EXCEEDED', `Expected ${L2.minCount}-${L2.maxCount} accepted answers, got ${list.length}.`);
      }
      const valid: string[] = [];
      const seen = new Set<string>();
      let allValid = true;
      list.forEach((x, k) => {
        const ep = `${ap}[${k}]`;
        if (!expectString(out, ep, x)) {
          allValid = false;
          return;
        }
        let ok = true;
        if (x.length > L2.maxChars) {
          out.add(ep, 'LIMIT_EXCEEDED', `Answer exceeds ${L2.maxChars} characters.`);
          ok = false;
        }
        if (!ANSWER_FORMAT.test(x) || x.split(' ').some((w) => !/\p{L}/u.test(w))) {
          out.add(ep, 'INVALID_TYPE', 'Answer must be words of letters, apostrophes and hyphens separated by single spaces.');
          ok = false;
        } else {
          if (x.split(' ').length > L2.maxWords) {
            out.add(ep, 'LIMIT_EXCEEDED', `Answer exceeds ${L2.maxWords} words.`);
            ok = false;
          }
          if (x !== x.toLowerCase()) {
            out.add(ep, 'INVALID_TYPE', 'Answer must be lowercase.');
            ok = false;
          }
        }
        if (seen.has(x)) {
          out.add(ep, 'DUPLICATE_VOCAB_WORD', `Duplicate answer "${show(x)}".`);
          ok = false;
        }
        seen.add(x);
        if (!ok) allValid = false;
        else valid.push(x);
      });
      if (word !== undefined && !list.includes(word.toLowerCase())) {
        out.add(ap, 'MISSING_FIELD', `Accepted answers must include the target word "${show(word)}".`);
      }
      // Entity collisions
      if (entity !== undefined) {
        const forbidden = new Map<string, string>();
        for (const e of analysis.entities) {
          if (e.slug === entity) continue;
          for (const form of [e.label, e.slug, e.slug.replace(/-/g, ' ')]) {
            const c = canon(form);
            if (c !== '') forbidden.set(c, e.slug);
          }
          for (const w of wordsLinkedTo(e.slug)) {
            const c = canon(w);
            if (c !== '') forbidden.set(c, e.slug);
          }
        }
        list.forEach((x, k) => {
          if (typeof x !== 'string') return;
          const owner = forbidden.get(canon(x));
          if (owner !== undefined) {
            out.add(`${ap}[${k}]`, 'INVALID_ENUM', `Answer "${show(x)}" names a different entity ("${owner}").`);
          }
        });
      }
      // Independent-recall leak check (Requirement 6.2)
      if (entity !== undefined) {
        const prompt = independentRecallPrompt(properName);
        const strings = list.filter((x): x is string => typeof x === 'string');
        if (matchesSpokenAnswer(prompt, strings)) {
          out.add(ap, 'INVALID_ENUM', 'An accepted answer occurs in the independent-recall prompt.');
        }
      }
      if (allValid) answers = valid;
    }

    // Hint
    if ('hint' in a) {
      const hp = `${path}.hint`;
      const h = a.hint;
      if (!isObj(h)) {
        out.add(hp, 'INVALID_TYPE', 'Expected an object.');
      } else if (h.type === 'phonetic') {
        checkKeys(out, hp, h, ['type']);
      } else if (h.type === 'semantic') {
        checkKeys(out, hp, h, ['type', 'category'], ['soundId']);
        if ('category' in h && !ENTITY_CATEGORIES.includes(h.category as EntityCategory)) {
          out.add(`${hp}.category`, 'INVALID_ENUM', `Invalid hint category ${show(h.category)}.`);
        }
        if ('soundId' in h && expectString(out, `${hp}.soundId`, h.soundId)) {
          const owner = soundEntity.get(h.soundId);
          if (owner === undefined) {
            out.add(`${hp}.soundId`, 'DANGLING_REFERENCE', `No declared sound "${show(h.soundId)}".`);
          } else if (entity !== undefined && owner !== entity) {
            out.add(`${hp}.soundId`, 'INVALID_ENUM', `Sound "${show(h.soundId)}" is not linked to the target entity.`);
          }
        }
      } else {
        out.add(`${hp}.type`, 'INVALID_ENUM', `Invalid hint type ${show(h.type)}.`);
      }
    }

    // Nonverbal alternative
    if ('nonverbalAlternative' in a) {
      const np = `${path}.nonverbalAlternative`;
      const n = a.nonverbalAlternative;
      if (!isObj(n)) {
        out.add(np, 'INVALID_TYPE', 'Expected an object.');
      } else {
        checkKeys(out, np, n, ['mode', 'distractorWords']);
        if ('mode' in n && n.mode !== 'word-cards') {
          out.add(`${np}.mode`, 'INVALID_ENUM', `Invalid nonverbal mode ${show(n.mode)}.`);
        }
        if ('distractorWords' in n && expectArray(out, `${np}.distractorWords`, n.distractorWords)) {
          const dw = n.distractorWords;
          const D = SCENE_PLAN_LIMITS.distractorWords;
          if (dw.length < D.min || dw.length > D.max) {
            out.add(`${np}.distractorWords`, 'LIMIT_EXCEEDED', `Expected ${D.min}-${D.max} distractor words, got ${dw.length}.`);
          }
          const rawAnswers = Array.isArray(a.acceptedAnswers)
            ? a.acceptedAnswers.filter((x): x is string => typeof x === 'string')
            : (answers ?? []);
          const blocked = new Set<string>(rawAnswers.map(canon));
          if (word !== undefined) blocked.add(canon(word));
          const seen = new Set<string>();
          dw.forEach((x, k) => {
            const dp = `${np}.distractorWords[${k}]`;
            if (!expectString(out, dp, x)) return;
            if (!vocabEntryFor(x.toLowerCase())) {
              out.add(dp, 'DANGLING_REFERENCE', `No vocabulary word "${show(x)}".`);
            }
            const c = canon(x);
            if (blocked.has(c)) out.add(dp, 'INVALID_ENUM', `Distractor "${show(x)}" equals the target word or an accepted answer.`);
            if (seen.has(c)) out.add(dp, 'DUPLICATE_VOCAB_WORD', `Duplicate distractor "${show(x)}".`);
            seen.add(c);
          });
        }
      }
    }
  }

  // ---- Discoveries (optional) ----
  if ('discoveries' in raw) {
    validateDiscoveryIntents(
      raw.discoveries,
      'discoveries',
      { analysis, storyAssets: storyAssetsFromIntentAssets(raw.assets) },
      out.list,
    );
  }

  if (out.list.length > 0) return { ok: false, issues: out.list };
  return { ok: true, intent: raw as unknown as ScenePlanIntent };
}
