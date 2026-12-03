// Experience package: plan, manifests, files and run report, ready for the XR runtime.
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { toSceneGraph } from '@wonderpages/generation-engine';
import {
  EXPERIENCE_PACKAGE_SCHEMA_VERSION,
  type CharacterAudio,
  type CharacterPackageEntry,
  type ExperiencePackage,
  type GeneratedAssetManifest,
  type GlbOptimization,
  type RequirementReport,
  type NarrationManifest,
  type RunReport,
  type SoundManifest,
} from '@wonderpages/shared';
import { readBookTitle } from './bookMeta';
import type { Ledger } from './ledger';
import type { Paths } from './paths';
import { readPlan } from './page';
import { pageNarration } from './narration';
import { collectPronunciations } from './pronunciation';
import { characterRequirements, readPersonas } from './conversationRequirements';
import { isConversationEnabled } from './runConfig';
import { requirementsFromPlan } from './requirements';
import { cachedFileOk } from './steps';

export interface PackageResult {
  dir: string;
  complete: boolean;
  pkg: ExperiencePackage;
  sceneGraphWarnings: string[];
}

const mb = (n: number) => `${Math.round(n / 1024 / 1024)} MB`;
const optimizedWarning = (id: string, o: GlbOptimization) => `Optimized ${id} from ${mb(o.originalBytes)} to ${mb(o.optimizedBytes)} (${o.steps.join('; ')}).`;

export function buildPackage(
  paths: Paths,
  pageId: string,
  ledger: Ledger,
  run: Pick<RunReport, 'mode' | 'startedAt' | 'kiroCredits' | 'crew'> & { warnings?: string[] },
): PackageResult {
  const plan = readPlan(paths, pageId);
  const reqs = requirementsFromPlan(ledger.bookId, plan);
  const l = ledger.read();
  const dir = paths.experience(pageId);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(join(dir, 'assets'), { recursive: true });
  mkdirSync(join(dir, 'sounds'), { recursive: true });
  const assets: GeneratedAssetManifest = {};
  const sounds: SoundManifest = {};
  const requirements: RequirementReport[] = [];
  const warnings = [...(run.warnings ?? [])];
  // Served from the cache = already succeeded before this run began (a file generated during the run
  // updates its entry after startedAt).
  const startedMs = Date.parse(run.startedAt);
  const reusedFromCache = (e: (typeof l.entries)[string] | undefined): boolean => e?.status === 'succeeded' && Date.parse(e.updatedAt) < startedMs;
  let meshyCredits = 0;
  let soundCount = 0;

  for (const a of plan.assetRequirements) {
    if (a.source.kind === 'procedural') {
      // Built by the runtime from the plan; the URL names the shape so toSceneGraph has an entry.
      assets[a.assetId] = { url: `procedural:${a.source.shape}?color=${encodeURIComponent(a.source.color)}`, sha256: '', bytes: 0, providerTaskIds: [] };
      requirements.push({ key: '', kind: 'asset', id: a.assetId, status: 'procedural', reused: false });
      continue;
    }
    const key = reqs.keyById[a.assetId]!;
    const e = l.entries[key];
    if (e?.status === 'succeeded' && cachedFileOk(e)) {
      const name = `${a.assetId}.glb`;
      copyFileSync(e.file!.path, join(dir, 'assets', name));
      assets[a.assetId] = { url: `assets/${name}`, sha256: e.file!.sha256, bytes: e.file!.bytes, providerTaskIds: Object.values(e.providerTaskIds).filter((x): x is string => !!x) };
      if (e.optimization) warnings.push(optimizedWarning(a.assetId, e.optimization));
    } else {
      warnings.push(`Asset ${a.assetId} is missing (${e?.status ?? 'unregistered'}${e?.lastError ? `: ${e.lastError.code}` : ''}).`);
    }
    requirements.push({ key, kind: 'asset', id: a.assetId, status: e?.status ?? 'pending', reused: reusedFromCache(e), ...(e?.lastError ? { error: e.lastError } : {}) });
  }
  for (const s of plan.soundRequirements) {
    const key = reqs.keyById[s.soundId]!;
    const e = l.entries[key];
    if (e?.status === 'succeeded' && cachedFileOk(e)) {
      const name = `${s.soundId}${extname(e.file!.path)}`;
      copyFileSync(e.file!.path, join(dir, 'sounds', name));
      sounds[s.soundId] = { url: `sounds/${name}`, durationSeconds: s.durationSeconds, sha256: e.file!.sha256, bytes: e.file!.bytes };
    } else {
      warnings.push(`Sound ${s.soundId} is missing (${e?.status ?? 'unregistered'}${e?.lastError ? `: ${e.lastError.code}` : ''}).`);
    }
    requirements.push({ key, kind: 'sound', id: s.soundId, status: e?.status ?? 'pending', reused: reusedFromCache(e), ...(e?.lastError ? { error: e.lastError } : {}) });
  }
  // Word Discovery visuals: kept in separate manifests. A missing or incomplete one is a warning that
  // does not contain "is missing", so it never makes the package incomplete (the runtime degrades).
  const discAssets: GeneratedAssetManifest = {};
  const discSounds: SoundManifest = {};
  for (const d of plan.discoveryEntities ?? []) {
    if (d.source.kind === 'procedural') {
      discAssets[d.assetId] = { url: `procedural:${d.source.shape}?color=${encodeURIComponent(d.source.color)}`, sha256: '', bytes: 0, providerTaskIds: [] };
      requirements.push({ key: '', kind: 'asset', id: d.assetId, status: 'procedural', reused: false, role: 'discovery' });
      continue;
    }
    const key = reqs.keyById[d.assetId]!;
    const e = l.entries[key];
    if (e?.status === 'succeeded' && cachedFileOk(e)) {
      const name = `${d.assetId}.glb`;
      copyFileSync(e.file!.path, join(dir, 'assets', name));
      discAssets[d.assetId] = { url: `assets/${name}`, sha256: e.file!.sha256, bytes: e.file!.bytes, providerTaskIds: Object.values(e.providerTaskIds).filter((x): x is string => !!x) };
      if (e.optimization) warnings.push(optimizedWarning(d.assetId, e.optimization));
    } else {
      warnings.push(`Discovery asset ${d.assetId} is unavailable (${e?.status ?? 'unregistered'}${e?.lastError ? `: ${e.lastError.code}` : ''}); its fact is shown without a model.`);
    }
    requirements.push({ key, kind: 'asset', id: d.assetId, status: e?.status ?? 'pending', reused: reusedFromCache(e), role: 'discovery', ...(e?.lastError ? { error: e.lastError } : {}) });
  }
  // Read Aloud narration (opt-in per page): one file and word timings per sentence. A missing one is a
  // warning that does not contain "is missing", so the package stays complete and the runtime hides the button.
  const narration: NarrationManifest = {};
  let narrationCharacters = 0;
  const narrationPlan = pageNarration(paths, ledger.bookId, pageId, plan);
  if (narrationPlan) {
    mkdirSync(join(dir, 'narration'), { recursive: true });
    for (const s of plan.sentences) {
      const key = narrationPlan.keyBySentence[s.sentenceId]!;
      const e = l.entries[key];
      if (e?.status === 'succeeded' && cachedFileOk(e) && e.narration) {
        const name = `${s.sentenceId}${extname(e.file!.path)}`;
        copyFileSync(e.file!.path, join(dir, 'narration', name));
        narration[s.sentenceId] = { url: `narration/${name}`, durationSeconds: e.narration.durationSeconds, words: e.narration.words };
      } else {
        warnings.push(`Narration for ${s.sentenceId} is unavailable (${e?.status ?? 'unregistered'}${e?.lastError ? `: ${e.lastError.code}` : ''}).`);
      }
      requirements.push({ key, kind: 'narration', id: s.sentenceId, status: e?.status ?? 'pending', reused: reusedFromCache(e), ...(e?.lastError ? { error: e.lastError } : {}) });
    }
    for (const r of narrationPlan.generated) narrationCharacters += l.entries[r.key]?.cost.narrationCharacters ?? 0;
  }
  // Talk to the Story (opt-in per page): persona plus greeting and fallback audio per character. A
  // character whose audio is not generated yet is left out with a warning that does not contain
  // "is missing", so the package stays complete and the runtime shows no Talk to Me for it.
  const characters: CharacterPackageEntry[] = [];
  let conversationCharacters = 0;
  const stored = readPersonas(paths, pageId);
  if (stored && stored.personas.length > 0) {
    const enabled = isConversationEnabled(paths, pageId, ledger.bookId);
    for (const c of characterRequirements(ledger.bookId, stored.personas)) {
      const persona = stored.personas.find((p) => p.entityRef === c.entityRef)!;
      const audio: Partial<Record<'greeting' | 'fallback', CharacterAudio>> = {};
      for (const role of ['greeting', 'fallback'] as const) {
        const r = c[role];
        const e = l.entries[r.key];
        conversationCharacters += e?.cost.narrationCharacters ?? 0;
        if (e?.status === 'succeeded' && cachedFileOk(e) && e.narration) {
          mkdirSync(join(dir, 'characters'), { recursive: true });
          const name = `${c.entityRef}-${role}${extname(e.file!.path)}`;
          copyFileSync(e.file!.path, join(dir, 'characters', name));
          audio[role] = { text: (r.inputs as { text: string }).text, audioPath: `characters/${name}`, words: e.narration.words, durationSeconds: e.narration.durationSeconds };
        } else {
          warnings.push(`Character ${c.entityRef} ${role} audio is unavailable (${e?.status ?? 'unregistered'}${e?.lastError ? `: ${e.lastError.code}` : ''}).`);
        }
        requirements.push({ key: r.key, kind: 'narration', id: `${role}-${c.entityRef}`, status: e?.status ?? 'pending', reused: reusedFromCache(e), role, ...(e?.lastError ? { error: e.lastError } : {}) });
      }
      if (audio.greeting && audio.fallback) characters.push({ persona, greeting: audio.greeting, fallback: audio.fallback, enabled });
    }
  }
  // Touch-to-hear (optional): the cached name clips of the page's entities. A missing clip is only a warning.
  const pronunciations = collectPronunciations(paths, pageId, ledger, dir, plan, warnings);
  const hasDiscoveries = (plan.discoveries?.length ?? 0) > 0;
  for (const r of reqs.generated) {
    const e = l.entries[r.key];
    meshyCredits += e?.cost.meshyCredits ?? 0;
    soundCount += e?.cost.sounds ?? 0;
  }
  if (plan.soundRequirements.length > 1) warnings.push(`The plan has ${plan.soundRequirements.length} sounds; the planning guideline is one per page.`);

  const sceneGraphWarnings = plan.sentences.flatMap((s) =>
    toSceneGraph(plan, s.sentenceId, assets).warnings.map((w) => `${s.sentenceId}: ${w.code}${'assetId' in w ? ` ${String((w as { assetId?: string }).assetId)}` : ''}`),
  );
  const finishedAt = new Date().toISOString();
  const report: RunReport = {
    mode: run.mode,
    startedAt: run.startedAt,
    finishedAt,
    durationMs: Date.parse(finishedAt) - Date.parse(run.startedAt),
    ...(run.kiroCredits !== undefined ? { kiroCredits: run.kiroCredits } : {}),
    meshyCredits,
    sounds: soundCount,
    ...(narrationPlan ? { narrationCharacters } : {}),
    ...(stored && stored.personas.length > 0 ? { conversationCharacters } : {}),
    requirements,
    warnings,
    ...(run.crew ? { crew: run.crew } : {}),
  };
  const pkg: ExperiencePackage = { schemaVersion: EXPERIENCE_PACKAGE_SCHEMA_VERSION, bookId: ledger.bookId, pageId, ...(readBookTitle(paths) ? { title: readBookTitle(paths)! } : {}), plan, assets, sounds, report, ...(hasDiscoveries ? { discoveries: { assets: discAssets, sounds: discSounds } } : {}), ...(Object.keys(narration).length > 0 ? { narration } : {}), ...(characters.length > 0 ? { characters } : {}), ...(Object.keys(pronunciations).length > 0 ? { pronunciations } : {}) };
  writeFileSync(join(dir, 'scene-plan.json'), JSON.stringify(plan, null, 2) + '\n');
  writeFileSync(join(dir, 'asset-manifest.json'), JSON.stringify(assets, null, 2) + '\n');
  writeFileSync(join(dir, 'sound-manifest.json'), JSON.stringify(sounds, null, 2) + '\n');
  writeFileSync(join(dir, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  writeFileSync(join(dir, 'experience.json'), JSON.stringify(pkg, null, 2) + '\n');
  const complete = warnings.filter((w) => w.includes('is missing')).length === 0 && sceneGraphWarnings.length === 0;
  return { dir, complete, pkg, sceneGraphWarnings };
}
