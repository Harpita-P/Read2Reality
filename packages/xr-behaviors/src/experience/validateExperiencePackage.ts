// Pure, environment-neutral validation of an ExperiencePackage (runs in Node and the browser).
// Types come from @wonderpages/shared; nothing is duplicated here.
import {
  DISCOVERY_ID_PREFIX,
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
export function isSafeFileRef(ref: unknown, dir: 'assets' | 'sounds' | 'narration' | 'characters' | 'pronunciations'): ref is string {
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
  | 'INVALID_DISCOVERY'
  | 'INVALID_NARRATION'
  | 'INVALID_CHARACTER'
  | 'INVALID_PRONUNCIATION'
  | 'INVALID_FIELD'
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

function checkUrl(out: Issues, path: string, url: unknown, dir: 'assets' | 'sounds' | 'narration' | 'characters' | 'pronunciations'): void {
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

const MAX_PRONUNCIATIONS = 64;
/** Optional touch-to-hear manifest: per entity slug a short clip with the spoken word. Absent in older packages. */
function checkPronunciations(out: Issues, input: Rec): void {
  if (input.pronunciations === undefined) return;
  const m = input.pronunciations;
  if (!isRec(m) || Object.keys(m).length > MAX_PRONUNCIATIONS) {
    return out.add('INVALID_PRONUNCIATION', 'pronunciations', `pronunciations must be an object of at most ${MAX_PRONUNCIATIONS} entries keyed by entity slug.`);
  }
  for (const [slug, entry] of Object.entries(m)) {
    const p = `pronunciations.${slug}`;
    checkId(out, p, slug);
    if (!isRec(entry)) {
      out.add('INVALID_PRONUNCIATION', p, 'Pronunciation entry must be an object.');
      continue;
    }
    checkUrl(out, `${p}.url`, entry.url, 'pronunciations');
    if (typeof entry.word !== 'string' || entry.word.trim() === '' || entry.word.length > 80) out.add('INVALID_PRONUNCIATION', `${p}.word`, 'word must be text of 1 to 80 characters.');
    if (!isFiniteNum(entry.durationSeconds) || entry.durationSeconds < 0) out.add('INVALID_PRONUNCIATION', `${p}.durationSeconds`, 'Must be a finite number of at least 0.');
  }
}
const MAX_NARRATION_WORDS = 400;
/** Optional Read Aloud manifest: per sentence a safe audio file and ordered word timings. */
function checkNarration(out: Issues, input: Rec, plan: Rec): void {
  if (input.narration === undefined) return;
  const n = input.narration;
  if (!isRec(n)) return out.add('INVALID_NARRATION', 'narration', 'narration must be an object keyed by sentence id.');
  const sentenceIds = new Set<string>(Array.isArray(plan.sentences) ? plan.sentences.map((s: unknown) => (isRec(s) && typeof s.sentenceId === 'string' ? s.sentenceId : '')) : []);
  const textOf = new Map<string, string>(Array.isArray(plan.sentences) ? plan.sentences.filter(isRec).map((s) => [String(s.sentenceId), typeof s.text === 'string' ? s.text : '']) : []);
  for (const [id, entry] of Object.entries(n)) {
    const p = `narration.${id}`;
    if (!sentenceIds.has(id)) out.add('INVALID_NARRATION', p, 'Narration has no matching sentence.');
    if (!isRec(entry)) {
      out.add('INVALID_NARRATION', p, 'Narration entry must be an object.');
      continue;
    }
    checkUrl(out, `${p}.url`, entry.url, 'narration');
    if (!isFiniteNum(entry.durationSeconds) || entry.durationSeconds < 0) out.add('INVALID_NARRATION', `${p}.durationSeconds`, 'Must be a finite number of at least 0.');
    if (!Array.isArray(entry.words) || entry.words.length > MAX_NARRATION_WORDS) {
      out.add('INVALID_NARRATION', `${p}.words`, `words must be an array of at most ${MAX_NARRATION_WORDS} entries.`);
      continue;
    }
    const length = (textOf.get(id) ?? '').length;
    let prevStart = 0;
    entry.words.forEach((w: unknown, i: number) => {
      const wp = `${p}.words[${i}]`;
      if (!isRec(w) || typeof w.text !== 'string' || !isFiniteNum(w.start) || !isFiniteNum(w.end) || !isFiniteNum(w.charStart) || !isFiniteNum(w.charEnd)) {
        return out.add('INVALID_NARRATION', wp, 'Word needs text, start, end, charStart and charEnd.');
      }
      if (w.start < prevStart || w.end < w.start) out.add('INVALID_NARRATION', wp, 'Word times must be ordered.');
      if (!Number.isInteger(w.charStart) || !Number.isInteger(w.charEnd) || w.charStart < 0 || w.charEnd <= w.charStart || w.charEnd > length) {
        out.add('INVALID_NARRATION', wp, 'Word character span must lie inside the sentence text.');
      }
      prevStart = w.start;
    });
  }
}
const MAX_CHARACTERS = 12;
const MAX_CHARACTER_TEXT = 300;
const isStr = (v: unknown, max = MAX_CHARACTER_TEXT): v is string => typeof v === 'string' && v.length > 0 && v.length <= max;
function checkCharacterAudio(out: Issues, p: string, a: unknown): void {
  if (!isRec(a)) return out.add('INVALID_CHARACTER', p, 'Must be an object.');
  if (!isStr(a.text)) out.add('INVALID_CHARACTER', `${p}.text`, `text must be a string of 1 to ${MAX_CHARACTER_TEXT} characters.`);
  if (typeof a.audioPath !== 'string' || !isSafeFileRef(a.audioPath, 'characters')) out.add('INVALID_FILE_REF', `${p}.audioPath`, 'Must be "characters/<name>".');
  if (!isFiniteNum(a.durationSeconds) || a.durationSeconds < 0) out.add('INVALID_CHARACTER', `${p}.durationSeconds`, 'Must be a finite number of at least 0.');
  if (!Array.isArray(a.words) || a.words.length > MAX_NARRATION_WORDS) return out.add('INVALID_CHARACTER', `${p}.words`, `words must be an array of at most ${MAX_NARRATION_WORDS} entries.`);
  const length = typeof a.text === 'string' ? a.text.length : 0;
  let prevStart = 0;
  a.words.forEach((w: unknown, i: number) => {
    const wp = `${p}.words[${i}]`;
    if (!isRec(w) || typeof w.text !== 'string' || !isFiniteNum(w.start) || !isFiniteNum(w.end) || !isFiniteNum(w.charStart) || !isFiniteNum(w.charEnd)) {
      return out.add('INVALID_CHARACTER', wp, 'Word needs text, start, end, charStart and charEnd.');
    }
    if (w.start < prevStart || w.end < w.start) out.add('INVALID_CHARACTER', wp, 'Word times must be ordered.');
    if (!Number.isInteger(w.charStart) || !Number.isInteger(w.charEnd) || w.charStart < 0 || w.charEnd <= w.charStart || w.charEnd > length) {
      out.add('INVALID_CHARACTER', wp, 'Word character span must lie inside the text.');
    }
    prevStart = w.start;
  });
}
/** Optional Talk to the Story entries: a safe persona record plus greeting and fallback audio. */
function checkCharacters(out: Issues, input: Rec): void {
  if (input.characters === undefined) return;
  const list = input.characters;
  if (!Array.isArray(list) || list.length > MAX_CHARACTERS) return out.add('INVALID_CHARACTER', 'characters', `characters must be an array of at most ${MAX_CHARACTERS} entries.`);
  const seen = new Set<string>();
  list.forEach((c: unknown, i: number) => {
    const p = `characters[${i}]`;
    if (!isRec(c)) return out.add('INVALID_CHARACTER', p, 'Entry must be an object.');
    if (typeof c.enabled !== 'boolean') out.add('INVALID_CHARACTER', `${p}.enabled`, 'enabled must be a boolean.');
    const persona = c.persona;
    if (!isRec(persona)) out.add('INVALID_CHARACTER', `${p}.persona`, 'persona must be an object.');
    else {
      if (checkId(out, `${p}.persona.entityRef`, persona.entityRef)) {
        if (seen.has(persona.entityRef as string)) out.add('INVALID_CHARACTER', `${p}.persona.entityRef`, 'Character ids must be unique.');
        seen.add(persona.entityRef as string);
      }
      if (persona.name !== undefined && !isStr(persona.name, 80)) out.add('INVALID_CHARACTER', `${p}.persona.name`, 'name must be a short string.');
      for (const k of ['storyContext', 'personality', 'style', 'greeting'] as const) {
        if (!isStr(persona[k], 600)) out.add('INVALID_CHARACTER', `${p}.persona.${k}`, 'Must be a non-empty string.');
      }
      const voice = persona.voice;
      if (!isRec(voice) || !isStr(voice.voiceId, 64) || !isStr(voice.modelId, 64) || !isRec(voice.settings)) {
        out.add('INVALID_CHARACTER', `${p}.persona.voice`, 'voice needs voiceId, modelId and settings.');
      }
    }
    checkCharacterAudio(out, `${p}.greeting`, c.greeting);
    checkCharacterAudio(out, `${p}.fallback`, c.fallback);
  });
}
const MAX_DISCOVERY_FACT_CHARS = 300;

/** Story asset ids a discovery visual may reuse, passed in so discovery data stays optional. */
function checkDiscoveries(out: Issues, input: Rec, plan: Rec, storyAssetIds: ReadonlySet<string>): void {
  const pkgDisc = input.discoveries;
  const manifests: { assets: Rec; sounds: Rec } = { assets: {}, sounds: {} };
  if (pkgDisc !== undefined) {
    if (!isRec(pkgDisc) || !isRec(pkgDisc.assets) || !isRec(pkgDisc.sounds)) {
      out.add('MISSING_FIELD', 'discoveries', 'discoveries must be an object with assets and sounds objects.');
    } else {
      manifests.assets = pkgDisc.assets;
      manifests.sounds = pkgDisc.sounds;
      checkFinite(out, 'discoveries', pkgDisc);
      for (const [key, dir] of [['assets', 'assets'], ['sounds', 'sounds']] as const) {
        for (const id of Object.keys(manifests[key])) {
          const p = `discoveries.${key}.${id}`;
          checkId(out, p, id);
          const entry = manifests[key][id];
          if (!isRec(entry)) out.add('MISSING_FIELD', p, 'Manifest entry must be an object.');
          else checkUrl(out, `${p}.url`, entry.url, dir);
        }
      }
    }
  }

  // Discovery entities: `d-` ids, positive heights, never a story asset id.
  const entityIds = new Set<string>();
  if (plan.discoveryEntities !== undefined) {
    if (!Array.isArray(plan.discoveryEntities)) {
      out.add('MISSING_FIELD', 'plan.discoveryEntities', 'discoveryEntities must be an array.');
    } else {
      plan.discoveryEntities.forEach((e: unknown, i: number) => {
        const p = `plan.discoveryEntities[${i}]`;
        if (!isRec(e)) return out.add('MISSING_FIELD', p, 'Discovery entity must be an object.');
        const idOk = checkId(out, `${p}.id`, e.id);
        const assetOk = checkId(out, `${p}.assetId`, e.assetId);
        if (idOk && !(e.id as string).startsWith(DISCOVERY_ID_PREFIX)) out.add('INVALID_DISCOVERY', `${p}.id`, `Discovery ids must start with "${DISCOVERY_ID_PREFIX}".`);
        if (idOk && assetOk && e.id !== e.assetId) out.add('INVALID_DISCOVERY', `${p}.assetId`, 'assetId must equal id.');
        if (assetOk && storyAssetIds.has(e.assetId as string)) out.add('INVALID_DISCOVERY', `${p}.assetId`, 'Must not reuse a story asset id.');
        if (!isFiniteNum(e.heightMeters) || e.heightMeters <= 0) out.add('INVALID_NUMBER', `${p}.heightMeters`, 'Must be a finite number greater than 0.');
        if (assetOk) entityIds.add(e.assetId as string);
      });
    }
  }
  for (const id of Object.keys(manifests.assets)) {
    if (!entityIds.has(id)) out.add('INVALID_DISCOVERY', `discoveries.assets.${id}`, 'Manifest entry has no discovery entity.');
  }

  if (plan.discoveries === undefined) return;
  if (!Array.isArray(plan.discoveries)) {
    out.add('MISSING_FIELD', 'plan.discoveries', 'discoveries must be an array.');
    return;
  }
  // A missing manifest entry is allowed (the runtime shows the fact without its model); an unknown id is not.
  const known = (id: string) => entityIds.has(id) || storyAssetIds.has(id);
  plan.discoveries.forEach((d: unknown, i: number) => {
    const p = `plan.discoveries[${i}]`;
    if (!isRec(d)) return out.add('MISSING_FIELD', p, 'Discovery must be an object.');
    checkId(out, `${p}.id`, d.id);
    checkId(out, `${p}.entityRef`, d.entityRef);
    if (typeof d.word !== 'string' || d.word.length === 0) out.add('MISSING_FIELD', `${p}.word`, 'word must be a non-empty string.');
    if (!Array.isArray(d.facts) || d.facts.length === 0) {
      out.add('MISSING_FIELD', `${p}.facts`, 'facts must be a non-empty array.');
      return;
    }
    d.facts.forEach((f: unknown, j: number) => {
      const fp = `${p}.facts[${j}]`;
      if (!isRec(f)) return out.add('MISSING_FIELD', fp, 'Fact must be an object.');
      if (typeof f.text !== 'string' || f.text.length === 0 || f.text.length > MAX_DISCOVERY_FACT_CHARS) {
        out.add('INVALID_DISCOVERY', `${fp}.text`, `text must be a string of 1 to ${MAX_DISCOVERY_FACT_CHARS} characters.`);
      }
      const v = f.visual;
      if (!isRec(v) || !checkId(out, `${fp}.visual.assetId`, v.assetId)) {
        if (!isRec(v)) out.add('MISSING_FIELD', `${fp}.visual`, 'visual must be an object.');
        return;
      }
      if (!known(v.assetId as string)) out.add('INVALID_DISCOVERY', `${fp}.visual.assetId`, 'Visual references no discovery entity or story asset.');
      if (!isFiniteNum(v.heightMeters) || v.heightMeters <= 0) out.add('INVALID_NUMBER', `${fp}.visual.heightMeters`, 'Must be a finite number greater than 0.');
    });
  });
}

function checkEnvironment(out: Issues, input: Rec): void {
  const env = input.environment;
  if (env === undefined) return;
  if (!isRec(env)) return out.add('INVALID_FIELD', 'environment', 'environment must be an object.');
  const t = env.terrain;
  if (t === undefined || typeof t === 'boolean') return;
  if (!isRec(t)) return out.add('INVALID_FIELD', 'environment.terrain', 'terrain must be a boolean or an object.');
  if (t.color !== undefined && (typeof t.color !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(t.color))) {
    out.add('INVALID_FIELD', 'environment.terrain.color', 'color must look like #9BD77A.');
  }
  if (t.seed !== undefined && !isFiniteNum(t.seed)) out.add('INVALID_NUMBER', 'environment.terrain.seed', 'seed must be a finite number.');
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
  // Optional parent-given title: absent in older packages.
  if (input.title !== undefined && (typeof input.title !== 'string' || [...input.title].length > 80)) {
    out.add('INVALID_FIELD', 'title', 'title must be text of at most 80 characters.');
  }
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
  const storyAssetIds = new Set<string>();
  if (Array.isArray(plan.assetRequirements)) {
    for (const r of plan.assetRequirements) if (isRec(r) && typeof r.assetId === 'string') storyAssetIds.add(r.assetId);
  }
  checkDiscoveries(out, input, plan, storyAssetIds);
  checkNarration(out, input, plan);
  checkCharacters(out, input);
  checkPronunciations(out, input);
  checkEnvironment(out, input);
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
