// Pure helpers that turn a compiled Discovery plus the package manifests into what the Discovery_View
// shows: the centre (story) entity and one visual per fact. No Three.js, no IWSDK, no book knowledge.
import { DISCOVERY_CONFIG } from '@wonderpages/generation-engine/browser';
import type { CompiledDiscovery, ExperiencePackage, SceneEntity } from '@wonderpages/shared';
import type { SceneGraphProjector } from '../director/SceneDirector';

/** Neutral stand-ins for a visual that is missing from the manifest or fails to load. */
export const PLACEHOLDER_URLS: readonly string[] = [
  'procedural:sphere?color=c9d3e6',
  'procedural:star?color=f2d27a',
  'procedural:egg?color=d6c9e6',
];

export interface FactVisualSpec {
  factIndex: number;
  text: string;
  /** Resolved same-origin or `procedural:` URL, or a placeholder when none was found. */
  assetUrl: string;
  /** True when `assetUrl` is a neutral stand-in. */
  placeholder: boolean;
  heightMeters: number;
  yawRadians: number;
}

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

/** The Discovery whose entity is `slug`, if the package has one. */
export function findDiscovery(pkg: ExperiencePackage | undefined, slug: string): CompiledDiscovery | undefined {
  return pkg?.plan.discoveries?.find((d) => d.entityRef === slug);
}

/** Manifest entry of a discovery asset, or of a reused story asset. */
function manifestEntry(pkg: ExperiencePackage, assetId: string): { url: string; forwardYawOffsetDegrees?: number } | undefined {
  return pkg.discoveries?.assets[assetId] ?? pkg.assets[assetId];
}

/** One visual per fact (at most three, in fact order). Never throws; a missing visual becomes a placeholder. */
export function resolveFactVisuals(pkg: ExperiencePackage, discovery: CompiledDiscovery): FactVisualSpec[] {
  const { min, max } = DISCOVERY_CONFIG.visualHeightMeters;
  return [...discovery.facts]
    .sort((a, b) => a.factIndex - b.factIndex)
    .slice(0, DISCOVERY_CONFIG.factsPerDiscovery)
    .map((fact, i) => {
      const entry = manifestEntry(pkg, fact.visual.assetId);
      const url = entry?.url;
      const height = Number.isFinite(fact.visual.heightMeters) ? fact.visual.heightMeters : 0.15;
      return {
        factIndex: fact.factIndex,
        text: fact.text,
        assetUrl: url ?? PLACEHOLDER_URLS[i % PLACEHOLDER_URLS.length]!,
        placeholder: url === undefined,
        heightMeters: clamp(height, min, max),
        yawRadians: (((url !== undefined ? entry?.forwardYawOffsetDegrees : 0) ?? 0) * Math.PI) / 180,
      };
    });
}

/**
 * The story entity shown in the centre: the planned scene entity for `discovery.entityRef` (looked up
 * in `sentenceId` first, then in any other sentence), with its height clamped to the centre limits.
 */
export function resolveCentre(
  pkg: ExperiencePackage,
  discovery: CompiledDiscovery,
  sentenceId: string,
  project: SceneGraphProjector,
): SceneEntity | undefined {
  const order = [sentenceId, ...pkg.plan.sentences.map((s) => s.sentenceId).filter((id) => id !== sentenceId)];
  for (const id of order) {
    let entity: SceneEntity | undefined;
    try {
      entity = project(pkg.plan, id, pkg.assets).graph.entities.find((e) => e.slug === discovery.entityRef);
    } catch {
      continue;
    }
    if (!entity) continue;
    const { min, max } = DISCOVERY_CONFIG.centerHeightMeters;
    const wanted = discovery.centerHeightMeters ?? entity.fitHeight ?? 0.2;
    return { ...entity, fitHeight: clamp(wanted, min, max), instanceCount: 1 };
  }
  return undefined;
}
