// Pure, environment-neutral validation of an ExperiencePackage (runs in Node and the browser).
// Types come from @wonderpages/shared; nothing is duplicated here.
import {
  EXPERIENCE_PACKAGE_SCHEMA_VERSION,
  SCENE_PLAN_SCHEMA_VERSION,
  type ExperiencePackage,
} from '@wonderpages/shared';

const SAFE_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const SAFE_FILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/;

export const MAX_PACKAGE_ISSUES = 50;
export const MIN_INSTANCE_COUNT = 1;
export const MAX_INSTANCE_COUNT = 6;
const MAX_WALK_DEPTH = 32;

/** Lowercase kebab-case identifier of 1 to 64 characters. */
export function isSafeId(s: unknown): s is string {
  return typeof s === 'string' && SAFE_ID.test(s);
}

/** `<dir>/<name>` with a plain file name: no separators, no `..`, no NUL, no absolute or drive paths. */
export function isSafeFileRef(ref: unknown, dir: 'assets' | 'sounds'): ref is string {
  if (typeof ref !== 'string') return false;
  const prefix = `${dir}/`;
  if (!ref.startsWith(prefix)) return false;
  const name = ref.slice(prefix.length);
  return SAFE_FILE_NAME.test(name) && !name.includes('..');
}

export type PackageIssueCode =
  | 'NOT_AN_OBJECT'
  | 'UNSUPPORTED_SCHEMA'
  | 'INVALID_ID'
  | 'INVALID_FILE_REF'
  | 'INVALID_NUMBER'
  | 'INVALID_INSTANCE_COUNT'
  | 'DUPLICATE_SENTENCE_ID'
  | 'MISSING_FIELD'
  | 'MISSING_ASSET_REQUIREMENT'
  | 'MISSING_MANIFEST_ENTRY'
  | 'TOO_MANY_ISSUES';

export interface PackageIssue {
  code: PackageIssueCode;
  path: string;
  message: string;
}

export type PackageValidationResult =
  | { ok: true; pkg: ExperiencePackage }
  | { ok: false; issues: PackageIssue[] };

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v);
const isFiniteNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

class Issues {
  readonly list: PackageIssue[] = [];
  full = false;
  add(code: PackageIssueCode, path: string, message: string): void {
    if (this.full) return;
    if (this.list.length >= MAX_PACKAGE_ISSUES - 1) {
      this.list.push({ code: 'TOO_MANY_ISSUES', path: '', message: 'Further issues omitted.' });
      this.full = true;
      return;
    }
    this.list.push({ code, path, message });
  }
}

/** Reports every non-finite number reachable from `value` (bounded depth). */
function checkFinite(out: Issues, path: string, value: unknown, depth = 0): void {
  if (out.full || depth > MAX_WALK_DEPTH) return;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) out.add('INVALID_NUMBER', path, 'Number must be finite.');
  } else if (Array.isArray(value)) {
    value.forEach((v, i) => checkFinite(out, `${path}[${i}]`, v, depth + 1));
  } else if (isRec(value)) {
    for (const k of Object.keys(value)) checkFinite(out, `${path}.${k}`, value[k], depth + 1);
  }
}

function checkId(out: Issues, path: string, v: unknown): boolean {
  if (isSafeId(v)) return true;
  out.add('INVALID_ID', path, 'Must be lowercase kebab-case, 1 to 64 characters.');
  return false;
}

function checkUrl(out: Issues, path: string, url: unknown, dir: 'assets' | 'sounds'): void {
  if (typeof url !== 'string') {
    out.add('MISSING_FIELD', path, 'url must be a string.');
  } else {
    const safe = isSafeFileRef(url, dir);
    const procedural =
      dir === 'assets' && url.startsWith('procedural:') && !/[\u0000-\u001f\\]/.test(url) && url.length <= 200;
    if (safe || procedural) return;
    out.add('INVALID_FILE_REF', path, `Must be "${dir}/<name>"${dir === 'assets' ? ' or "procedural:..."' : ''}.`);
  }
}

export function validateExperiencePackage(input: unknown): PackageValidationResult {
  const out = new Issues();
  if (!isRec(input)) {
    return { ok: false, issues: [{ code: 'NOT_AN_OBJECT', path: '', message: 'Package must be an object.' }] };
  }

  if (input.schemaVersion !== EXPERIENCE_PACKAGE_SCHEMA_VERSION) {
    out.add('UNSUPPORTED_SCHEMA', 'schemaVersion', `Expected "${EXPERIENCE_PACKAGE_SCHEMA_VERSION}".`);
  }
  checkId(out, 'bookId', input.bookId);
  checkId(out, 'pageId', input.pageId);

  const { plan, assets, sounds } = input;
  if (!isRec(assets)) out.add('MISSING_FIELD', 'assets', 'assets must be an object.');
  if (!isRec(sounds)) out.add('MISSING_FIELD', 'sounds', 'sounds must be an object.');
  if (!isRec(input.report)) out.add('MISSING_FIELD', 'report', 'report must be an object.');
  if (!isRec(plan)) {
    out.add('MISSING_FIELD', 'plan', 'plan must be an object.');
    return { ok: false, issues: out.list };
  }
  if (plan.schemaVersion !== SCENE_PLAN_SCHEMA_VERSION) {
    out.add('UNSUPPORTED_SCHEMA', 'plan.schemaVersion', `Expected "${SCENE_PLAN_SCHEMA_VERSION}".`);
  }
  if (!Array.isArray(plan.sentences)) out.add('MISSING_FIELD', 'plan.sentences', 'sentences must be an array.');
  if (!Array.isArray(plan.assetRequirements)) {
    out.add('MISSING_FIELD', 'plan.assetRequirements', 'assetRequirements must be an array.');
  }
  if (!Array.isArray(plan.soundRequirements)) {
    out.add('MISSING_FIELD', 'plan.soundRequirements', 'soundRequirements must be an array.');
  }

  checkFinite(out, 'plan', plan);
  checkFinite(out, 'assets', assets);
  checkFinite(out, 'sounds', sounds);

  const assetManifest: Rec = isRec(assets) ? assets : {};
  const soundManifest: Rec = isRec(sounds) ? sounds : {};

  for (const id of Object.keys(assetManifest)) {
    const p = `assets.${id}`;
    checkId(out, p, id);
    const entry = assetManifest[id];
    if (!isRec(entry)) {
      out.add('MISSING_FIELD', p, 'Manifest entry must be an object.');
      continue;
    }
    checkUrl(out, `${p}.url`, entry.url, 'assets');
    if (entry.forwardYawOffsetDegrees !== undefined && !isFiniteNum(entry.forwardYawOffsetDegrees)) {
      out.add('INVALID_NUMBER', `${p}.forwardYawOffsetDegrees`, 'Number must be finite.');
    }
  }
  for (const id of Object.keys(soundManifest)) {
    const p = `sounds.${id}`;
    checkId(out, p, id);
    const entry = soundManifest[id];
    if (!isRec(entry)) {
      out.add('MISSING_FIELD', p, 'Manifest entry must be an object.');
      continue;
    }
    checkUrl(out, `${p}.url`, entry.url, 'sounds');
    if (!isFiniteNum(entry.durationSeconds) || entry.durationSeconds <= 0) {
      out.add('INVALID_NUMBER', `${p}.durationSeconds`, 'Must be a finite number greater than 0.');
    }
  }

  // slug -> asset requirements that declare it
  const requirementsBySlug = new Map<string, { assetId: string; procedural: boolean }[]>();
  if (Array.isArray(plan.assetRequirements)) {
    plan.assetRequirements.forEach((req: unknown, i: number) => {
      const p = `plan.assetRequirements[${i}]`;
      if (!isRec(req)) {
        out.add('MISSING_FIELD', p, 'Requirement must be an object.');
        return;
      }
      if (!checkId(out, `${p}.assetId`, req.assetId)) return;
      if (!isFiniteNum(req.heightMeters) || req.heightMeters <= 0) {
        out.add('INVALID_NUMBER', `${p}.heightMeters`, 'Must be a finite number greater than 0.');
      }
      const procedural = isRec(req.source) && req.source.kind === 'procedural';
      const slugs = Array.isArray(req.entitySlugs) ? req.entitySlugs : [];
      for (const slug of slugs) {
        if (typeof slug !== 'string') continue;
        const list = requirementsBySlug.get(slug) ?? [];
        list.push({ assetId: req.assetId as string, procedural });
        requirementsBySlug.set(slug, list);
      }
    });
  }
  if (Array.isArray(plan.soundRequirements)) {
    plan.soundRequirements.forEach((req: unknown, i: number) => {
      if (isRec(req)) checkId(out, `plan.soundRequirements[${i}].soundId`, req.soundId);
      else out.add('MISSING_FIELD', `plan.soundRequirements[${i}]`, 'Requirement must be an object.');
    });
  }

  if (Array.isArray(plan.sentences)) {
    const seen = new Set<string>();
    plan.sentences.forEach((s: unknown, i: number) => {
      const p = `plan.sentences[${i}]`;
      if (!isRec(s)) {
        out.add('MISSING_FIELD', p, 'Sentence must be an object.');
        return;
      }
      if (checkId(out, `${p}.sentenceId`, s.sentenceId)) {
        if (seen.has(s.sentenceId as string)) {
          out.add('DUPLICATE_SENTENCE_ID', `${p}.sentenceId`, 'Sentence ids must be unique.');
        }
        seen.add(s.sentenceId as string);
      }
      if (typeof s.text !== 'string') out.add('MISSING_FIELD', `${p}.text`, 'text must be a string.');
      if (!Array.isArray(s.entities)) {
        out.add('MISSING_FIELD', `${p}.entities`, 'entities must be an array.');
        return;
      }
      s.entities.forEach((e: unknown, j: number) => {
        const ep = `${p}.entities[${j}]`;
        if (!isRec(e)) {
          out.add('MISSING_FIELD', ep, 'Entity must be an object.');
          return;
        }
        const slugOk = checkId(out, `${ep}.slug`, e.slug);
        if (!isFiniteNum(e.heightMeters) || e.heightMeters <= 0) {
          out.add('INVALID_NUMBER', `${ep}.heightMeters`, 'Must be a finite number greater than 0.');
        }
        const pos = e.position;
        if (!isRec(pos) || !isFiniteNum(pos.x) || !isFiniteNum(pos.y) || !isFiniteNum(pos.z)) {
          out.add('INVALID_NUMBER', `${ep}.position`, 'x, y and z must be finite numbers.');
        }
        const fp = e.footprint;
        if (!isRec(fp) || !isFiniteNum(fp.widthMeters) || !isFiniteNum(fp.depthMeters)) {
          out.add('INVALID_NUMBER', `${ep}.footprint`, 'widthMeters and depthMeters must be finite numbers.');
        }
        const n = e.instanceCount;
        if (!Number.isInteger(n) || (n as number) < MIN_INSTANCE_COUNT || (n as number) > MAX_INSTANCE_COUNT) {
          out.add(
            'INVALID_INSTANCE_COUNT',
            `${ep}.instanceCount`,
            `Must be an integer from ${MIN_INSTANCE_COUNT} to ${MAX_INSTANCE_COUNT}.`,
          );
        }
        if (slugOk) {
          const reqs = requirementsBySlug.get(e.slug as string);
          if (!reqs || reqs.length === 0) {
            out.add('MISSING_ASSET_REQUIREMENT', `${ep}.slug`, 'Entity has no asset requirement.');
          } else if (!reqs.some((r) => r.procedural || isRec(assetManifest[r.assetId]))) {
            out.add('MISSING_MANIFEST_ENTRY', `${ep}.slug`, 'Entity has no asset manifest entry.');
          }
        }
      });
    });
  }

  if (out.list.length > 0) return { ok: false, issues: out.list };
  return { ok: true, pkg: input as unknown as ExperiencePackage };
}
