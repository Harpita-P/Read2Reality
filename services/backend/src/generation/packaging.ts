// Experience package: plan, manifests, files and run report, ready for the XR runtime.
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { toSceneGraph } from '@wonderpages/generation-engine';
import {
  EXPERIENCE_PACKAGE_SCHEMA_VERSION,
  type ExperiencePackage,
  type GeneratedAssetManifest,
  type RequirementReport,
  type RunReport,
  type SoundManifest,
} from '@wonderpages/shared';
import type { Ledger } from './ledger';
import type { Paths } from './paths';
import { readPlan } from './page';
import { requirementsFromPlan } from './requirements';
import { cachedFileOk } from './steps';

export interface PackageResult {
  dir: string;
  complete: boolean;
  pkg: ExperiencePackage;
  sceneGraphWarnings: string[];
}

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
    requirements,
    warnings,
    ...(run.crew ? { crew: run.crew } : {}),
  };
  const pkg: ExperiencePackage = { schemaVersion: EXPERIENCE_PACKAGE_SCHEMA_VERSION, bookId: ledger.bookId, pageId, plan, assets, sounds, report };
  writeFileSync(join(dir, 'scene-plan.json'), JSON.stringify(plan, null, 2) + '\n');
  writeFileSync(join(dir, 'asset-manifest.json'), JSON.stringify(assets, null, 2) + '\n');
  writeFileSync(join(dir, 'sound-manifest.json'), JSON.stringify(sounds, null, 2) + '\n');
  writeFileSync(join(dir, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  writeFileSync(join(dir, 'experience.json'), JSON.stringify(pkg, null, 2) + '\n');
  const complete = warnings.filter((w) => w.includes('is missing')).length === 0 && sceneGraphWarnings.length === 0;
  return { dir, complete, pkg, sceneGraphWarnings };
}
