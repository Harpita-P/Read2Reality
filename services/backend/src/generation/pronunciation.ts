// Touch-to-hear: one short pronunciation clip per unique entity name, spoken by the book's narrator.
// Each clip is a narration requirement (same ledger, cache, guarded step, budget and approval as Read Aloud)
// marked `pronunciation: true`, so it never changes story, discovery, sound, Read Aloud or conversation keys.
// The key is `<book>:narration:<hash of text + voice + model + format + voice settings (speed)>`: the same word
// with the same narrator and speed is generated once and reused across sentences, pages and sessions.
// Pronunciations are optional and non-fatal: a clip that is missing or fails only means no sound.
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { creditsPerCharacter, PRONUNCIATION_CONFIG, type ExperiencePackage, type NarrationConfig, type PronunciationManifest, type RequirementInputs, type ScenePlan } from '@wonderpages/shared';
import { pronunciationTargets } from '@wonderpages/xr-behaviors';
import { type Ledger, registerRequirement, totals } from './ledger';
import { readRecordedNarration, resolveNarrationConfig } from './narration';
import { readPlan } from './page';
import { GenerationError, type Paths } from './paths';
import { narrationHash, type PlannedRequirement } from './requirements';
import { runNarrationStep, cachedFileOk, type StepContext } from './steps';
type NarrationInputs = Extract<RequirementInputs, { kind: 'narration' }>;
/** The narrator of the page with the gentle pronunciation speed (ElevenLabs `voice_settings.speed`, 0.7 to 1.2). */
export function pronunciationConfig(narrator: NarrationConfig): NarrationConfig {
  return { ...narrator, settings: { ...narrator.settings, speed: PRONUNCIATION_CONFIG.speed } };
}
export interface PronunciationPlan {
  config: NarrationConfig;
  generated: PlannedRequirement[];
  keyBySlug: Record<string, string>;
  wordBySlug: Record<string, string>;
}
/** One requirement per distinct (word, voice, speed); entities that share a name share a clip. */
export function pronunciationRequirements(bookId: string, plan: ScenePlan, narrator: NarrationConfig): PronunciationPlan {
  const config = pronunciationConfig(narrator);
  const generated = new Map<string, PlannedRequirement>();
  const keyBySlug: Record<string, string> = {};
  const wordBySlug: Record<string, string> = {};
  for (const t of pronunciationTargets(plan)) {
    const inputs: NarrationInputs = { kind: 'narration', sentenceId: `pron-${t.slug}`.slice(0, 64), text: t.word, pronunciation: true, ...config };
    const hash = narrationHash(inputs);
    const key = `${bookId}:narration:${hash}`;
    keyBySlug[t.slug] = key;
    wordBySlug[t.slug] = t.word;
    if (!generated.has(key)) generated.set(key, { key, hash, inputs });
  }
  return { config, generated: [...generated.values()], keyBySlug, wordBySlug };
}
/** The page's pronunciation plan, or undefined when the page has no narrator (no narration.json). */
export function pagePronunciations(paths: Paths, bookId: string, pageId: string, plan: ScenePlan): PronunciationPlan | undefined {
  const raw = readRecordedNarration(paths, pageId);
  return raw ? pronunciationRequirements(bookId, plan, resolveNarrationConfig(raw)) : undefined;
}
// ------------------------------------------------------------------------------------------ estimate
export interface PronunciationReport {
  bookId: string;
  pageId: string;
  voiceId: string;
  modelId: string;
  speed: number;
  entities: { slug: string; word: string; characters: number; key: string; cached: boolean }[];
  /** Distinct clips (entities that share a name share one). */
  clips: number;
  clipsToGenerate: number;
  charactersToGenerate: number;
  creditsPerCharacter: number;
  estimatedCredits: number;
}
/** Free and offline: reads the plan and the ledger, registers and writes nothing. */
export function estimatePronunciations(paths: Paths, pageId: string, ledger: Ledger): PronunciationReport | undefined {
  const plan = readPlan(paths, pageId);
  const p = pagePronunciations(paths, ledger.bookId, pageId, plan);
  if (!p) return undefined;
  const l = ledger.read();
  const cached = (key: string): boolean => {
    const e = l.entries[key];
    return !!e && e.status === 'succeeded' && cachedFileOk(e);
  };
  const entities = Object.keys(p.keyBySlug).map((slug) => ({ slug, word: p.wordBySlug[slug]!, characters: p.wordBySlug[slug]!.length, key: p.keyBySlug[slug]!, cached: cached(p.keyBySlug[slug]!) }));
  const todo = p.generated.filter((r) => !cached(r.key));
  const chars = todo.reduce((n, r) => n + (r.inputs as NarrationInputs).text.length, 0);
  const rate = creditsPerCharacter(p.config.modelId);
  return {
    bookId: ledger.bookId,
    pageId,
    voiceId: p.config.voiceId,
    modelId: p.config.modelId,
    speed: PRONUNCIATION_CONFIG.speed,
    entities,
    clips: p.generated.length,
    clipsToGenerate: todo.length,
    charactersToGenerate: chars,
    creditsPerCharacter: rate,
    estimatedCredits: chars * rate,
  };
}
export function formatPronunciationReport(r: PronunciationReport): string {
  return [
    `Pronunciations for ${r.bookId}/${r.pageId}: narrator voice ${r.voiceId}, model ${r.modelId}, speed ${r.speed}`,
    ...r.entities.map((e) => `  ${e.slug}: "${e.word}" ${e.characters} chars${e.cached ? ' (cached)' : ''}`),
    `${r.entities.length} entities, ${r.clips} distinct clips, ${r.clipsToGenerate} to generate: ${r.charactersToGenerate} characters x ${r.creditsPerCharacter} credit/char = ~${r.estimatedCredits} ElevenLabs credits.`,
  ].join('\n');
}
// ------------------------------------------------------------------------------------------ step
export interface PronunciationOutcome {
  status: 'done' | 'skipped';
  reason?: string;
  clips: number;
  generated: number;
  reused: number;
  failed: { slug: string; code: string; message: string }[];
  charactersSpent: number;
}
export interface PronunciationStepOptions {
  /**
   * A person approved this exact spend (the standalone CLI): the narration approval and a budget of
   * spent + these clips apply for this run only, and nothing is written to run.json.
   */
  approved?: boolean;
}
/**
 * Generates the missing clips of the page. Guarded exactly like Read Aloud (approvals.narration and
 * maxNarrationCharacters in run.json) unless `approved`. Never throws; per-clip failures are returned.
 */
export async function runPronunciationStep(ctx: StepContext, pageId: string, o: PronunciationStepOptions = {}): Promise<PronunciationOutcome> {
  const empty: PronunciationOutcome = { status: 'skipped', clips: 0, generated: 0, reused: 0, failed: [], charactersSpent: 0 };
  try {
    if (!ctx.narration) return { ...empty, reason: 'No narration provider configured.' };
    const plan = readPlan(ctx.paths, pageId);
    const p = pagePronunciations(ctx.paths, ctx.ledger.bookId, pageId, plan);
    if (!p) return { ...empty, reason: 'The page has no narrator (plan-narration has not run).' };
    const entries = ctx.ledger.update((l) => p.generated.map((r) => ({ r, e: registerRequirement(l, r.key, r.inputs, pageId) })));
    const todo = entries.filter(({ e }) => !(e.status === 'succeeded' && cachedFileOk(e)));
    let stepCtx = ctx;
    if (o.approved) {
      const need = todo.reduce((n, { r }) => n + (r.inputs as NarrationInputs).text.length, 0);
      if (need > PRONUNCIATION_CONFIG.maxBackfillCharacters) throw new GenerationError('PRONUNCIATION_TOO_LARGE', `Needs ${need} characters; the limit of one run is ${PRONUNCIATION_CONFIG.maxBackfillCharacters}.`);
      const t = totals(ctx.ledger.read());
      stepCtx = { ...ctx, config: { ...ctx.config, approvals: { ...ctx.config.approvals, narration: true }, budget: { ...ctx.config.budget, maxNarrationCharacters: t.narrationSpent + t.narrationReserved + need } } };
    }
    const out: PronunciationOutcome = { status: 'done', clips: p.generated.length, generated: 0, reused: p.generated.length - todo.length, failed: [], charactersSpent: 0 };
    const slugsOf = (key: string): string[] => Object.keys(p.keyBySlug).filter((s) => p.keyBySlug[s] === key);
    for (const { r } of todo) {
      for (let calls = 0; calls < 6; calls++) {
        const res = await runNarrationStep(stepCtx, r.key);
        if (res.status === 'in_progress' || res.status === 'busy') {
          if (res.status === 'busy') await new Promise((ok) => setTimeout(ok, 1000));
          continue;
        }
        if (res.status === 'succeeded') {
          if (res.reused) out.reused++;
          else {
            out.generated++;
            out.charactersSpent += (r.inputs as NarrationInputs).text.length;
          }
        } else out.failed.push({ slug: slugsOf(r.key)[0] ?? r.key, code: res.code ?? res.status, message: res.message });
        break;
      }
    }
    return out;
  } catch (e) {
    const g = e instanceof GenerationError ? e : undefined;
    return { ...empty, reason: g ? `${g.code}: ${g.message}` : 'Pronunciations could not be generated.' };
  }
}
// ------------------------------------------------------------------------------------------ packaging
/** Copies the cached clips of the page into `<dir>/pronunciations` and returns the manifest (clips that are not cached are left out). */
export function collectPronunciations(paths: Paths, pageId: string, ledger: Ledger, dir: string, plan: ScenePlan, warnings?: string[]): PronunciationManifest {
  const manifest: PronunciationManifest = {};
  const p = pagePronunciations(paths, ledger.bookId, pageId, plan);
  if (!p) return manifest;
  const l = ledger.read();
  for (const [slug, key] of Object.entries(p.keyBySlug)) {
    const e = l.entries[key];
    if (!(e?.status === 'succeeded' && cachedFileOk(e) && e.narration && e.file)) {
      // Never generated (an older book) is not a warning; a registered clip that failed or is pending is.
      if (e) warnings?.push(`Pronunciation for ${slug} is unavailable (${e.status}${e.lastError ? `: ${e.lastError.code}` : ''}).`);
      continue;
    }
    mkdirSync(join(dir, 'pronunciations'), { recursive: true });
    const name = `${slug}${extname(e.file.path)}`;
    copyFileSync(e.file.path, join(dir, 'pronunciations', name));
    manifest[slug] = { word: p.wordBySlug[slug]!, url: `pronunciations/${name}`, durationSeconds: e.narration.durationSeconds, sha256: e.file.sha256, bytes: e.file.bytes };
  }
  return manifest;
}
/**
 * Adds ONLY the `pronunciations` field and the clip files to an existing package (atomic write of
 * experience.json); nothing else in the package or report changes. Returns the number of clips listed.
 */
export function addPronunciationsToPackage(paths: Paths, pageId: string, ledger: Ledger): number {
  const dir = paths.experience(pageId);
  const file = join(dir, 'experience.json');
  if (!existsSync(file)) throw new GenerationError('MISSING_PACKAGE', 'No experience package yet; run `package` first.');
  const pkg = JSON.parse(readFileSync(file, 'utf8')) as ExperiencePackage;
  const manifest = collectPronunciations(paths, pageId, ledger, dir, pkg.plan);
  if (Object.keys(manifest).length === 0) return 0;
  const next = { ...pkg, pronunciations: manifest };
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n');
  renameSync(tmp, file);
  return Object.keys(manifest).length;
}
/** The pipeline step: after narration, before packaging. Never throws and never blocks generation. */
export async function pronunciationsQuietly(ctx: StepContext, pageId: string): Promise<void> {
  try {
    const r = await runPronunciationStep(ctx, pageId);
    if (r.failed.length > 0) process.stderr.write(`pronunciations: ${r.failed.length} clip(s) not generated (${r.failed.map((f) => f.code).join(', ')}); the names stay silent.\n`);
  } catch {
    /* optional */
  }
}
