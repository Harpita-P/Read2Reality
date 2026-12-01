import { DirectionalLight, HemisphereLight, type Scene } from 'three';

/**
 * MeshStandardMaterial renders black without any light, and the AR scene has no
 * environment map. Minimal fill + key light. It sets no background, so
 * passthrough stays transparent. Returns a remover.
 */
export function addStageLighting(scene: Scene): () => void {
  const fill = new HemisphereLight(0xffffff, 0x8899aa, 1.6);
  fill.name = 'wonderpages-stage-fill';
  const key = new DirectionalLight(0xffffff, 1.8);
  key.name = 'wonderpages-stage-key';
  key.position.set(0.5, 2, 1); // from above, slightly right and toward the user
  scene.add(fill, key);
  return () => {
    scene.remove(fill, key);
    fill.dispose();
    key.dispose();
  };
}
