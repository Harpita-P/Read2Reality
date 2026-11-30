// TEMPORARY MILESTONE FIXTURE. This is NOT book content. It exists only to
// exercise the XR runtime (loader, registry, interaction, challenge) before the
// dynamic generation pipeline exists. It must be replaced by generation-engine
// output (a SceneGraph produced from a scanned page) and then deleted.
import type { SceneEntity } from '@wonderpages/shared';

/**
 * Base URL for the local test assets (served from apps/xr-runtime/public).
 * `VITE_ASSET_BASE_URL` wins when set; no .env file is required.
 */
export function testAssetBaseUrl(): string {
  const fromEnv = import.meta.env.VITE_ASSET_BASE_URL as string | undefined;
  return fromEnv || `${import.meta.env.BASE_URL}test-assets/`;
}

// Layout (local-floor space, user at origin facing -z): ~0.5 m ahead, ~1.1 m high,
// 0.16 m apart, ~0.15 m wide. "toy-block-a/b" share a label and an asset on purpose
// (matching is by entityId, labels are display only; the shared asset exercises
// GlbLoader cache reuse with independent instances).
const Y = 1.1;
const Z = -0.5;
const S = 0.15;
const none = { x: 0, y: 0, z: 0 };

export const TEST_SCENE_ENTITIES: readonly SceneEntity[] = [
  { slug: 'toy-ball', label: 'Ball', assetUrl: 'sphere.glb', interactionType: 'poke', position: { x: -0.24, y: Y, z: Z }, rotation: none, scale: S },
  { slug: 'toy-block-a', label: 'Block', assetUrl: 'cube.glb', interactionType: 'poke', position: { x: -0.08, y: Y, z: Z }, rotation: { x: 0, y: 0.5, z: 0 }, scale: S },
  { slug: 'toy-cone', label: 'Cone', assetUrl: 'cone.glb', interactionType: 'grab', position: { x: 0.08, y: Y, z: Z }, rotation: none, scale: S },
  { slug: 'toy-block-b', label: 'Block', assetUrl: 'cube.glb', interactionType: 'grab', position: { x: 0.24, y: Y, z: Z }, rotation: { x: 0, y: -0.5, z: 0 }, scale: S },
];

/** Spatial prompt panel placement (world space, local-floor). */
export const PROMPT_POSITION = { x: 0, y: 1.5, z: -0.9 } as const;
