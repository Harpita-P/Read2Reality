import type { ExperiencePackage } from '@wonderpages/shared';
import type { TerrainOptions } from './Terrain';

/**
 * Terrain is on by default. Off when the package says `environment.terrain === false`, or for the dev
 * URL flag `?terrain=0` (which wins, for comparison). The package may give `{ color, seed }`.
 */
export function resolveTerrainOptions(
  environment: ExperiencePackage['environment'],
  search: string,
): Pick<TerrainOptions, 'color' | 'seed'> | undefined {
  const flag = new URLSearchParams(search).get('terrain');
  if (flag === '0' || flag === 'false') return undefined;
  const t = environment?.terrain;
  if (t === false) return undefined;
  if (t && typeof t === 'object') return { color: t.color, seed: t.seed };
  return {};
}
