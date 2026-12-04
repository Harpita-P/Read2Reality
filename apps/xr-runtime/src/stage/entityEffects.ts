// Ambient procedural effects of a story entity (`SceneEntity.effects`). No assets, no cost.
// `sleeping-z`: three small "Z" sprites that float up and fade in a ~3 s loop above an instance. The effect is a
// child of the instance root (it follows grabs and the stage anchor) and is never raycast (pointers and grabs ignore it).
import { CanvasTexture, Group, Sprite, SpriteMaterial, type Object3D } from 'three';

const CYCLE_SECONDS = 3.2;
const Z_COUNT = 3;

let sharedTexture: CanvasTexture | undefined;
/** Soft lavender "Z" with a dark outline so it reads against a passthrough background. */
function zTexture(): CanvasTexture {
  if (sharedTexture) return sharedTexture;
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const g = canvas.getContext('2d');
  if (g) {
    g.font = 'bold 100px sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.lineJoin = 'round';
    g.lineWidth = 14;
    g.strokeStyle = '#2b2350';
    g.strokeText('Z', 64, 70);
    g.fillStyle = '#e4dcff';
    g.fillText('Z', 64, 70);
  }
  sharedTexture = new CanvasTexture(canvas);
  return sharedTexture;
}

/** Zs rising above the top of an instance of the given (already fitted) height in metres. */
export function createSleepingZ(heightMeters: number, reducedMotion = false): Object3D {
  const group = new Group();
  group.name = 'effect-sleeping-z';
  const size = Math.max(0.03, heightMeters * 0.35);
  const rise = Math.max(0.06, heightMeters * 0.6);
  for (let i = 0; i < Z_COUNT; i++) {
    const sprite = new Sprite(new SpriteMaterial({ map: zTexture(), transparent: true, depthWrite: false, opacity: reducedMotion ? 0.9 : 0 }));
    sprite.raycast = () => undefined; // never a pointer or grab target
    const phase = i / Z_COUNT;
    const place = (t: number): void => {
      const k = (t / CYCLE_SECONDS + phase) % 1; // 0 to 1 along the loop
      sprite.position.set(0.25 * size * Math.sin(k * Math.PI * 2), heightMeters + k * rise, 0);
      sprite.scale.setScalar(size * (0.55 + 0.6 * k));
      sprite.material.opacity = Math.min(1, k * 6) * (1 - k) * 1.15;
    };
    if (reducedMotion) {
      place(((i + 0.5) / Z_COUNT) * CYCLE_SECONDS - phase * CYCLE_SECONDS); // fixed, evenly spaced, no motion
      sprite.material.opacity = 0.9;
    } else {
      sprite.onBeforeRender = () => place(performance.now() / 1000);
    }
    group.add(sprite);
  }
  return group;
}

/** Disposes the per-instance materials of an effect group (the shared texture stays cached). */
export function disposeEffects(root: Object3D): void {
  root.traverse((o) => {
    if (o instanceof Sprite) o.material.dispose();
  });
}

/** Adds the known effects to an instance root; unknown names are ignored (forward compatible). */
export function addEntityEffects(root: Object3D, effects: readonly string[] | undefined, heightMeters: number, reducedMotion = false): void {
  if (effects?.includes('sleeping-z')) root.add(createSleepingZ(heightMeters, reducedMotion));
}
