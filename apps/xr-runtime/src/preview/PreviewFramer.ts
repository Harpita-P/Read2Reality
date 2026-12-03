// The non-immersive preview (what the page shows before the child taps Enter VR): a warm neutral background,
// soft light, and a camera framed on the visible experience. It is applied ONLY while no XR session is
// presenting. When an immersive-ar session starts everything here is undone (camera pose, transparent
// passthrough clear, opaque background, preview light), so the headset-controlled camera, passthrough, world
// placement, hand tracking and interaction are exactly what they were without this module.
import type { World } from '@iwsdk/core';
import { AmbientLight, Box3, Color, type Mesh, type Object3D, Quaternion, Vector3 } from 'three';
import { computeFraming, type Bounds } from './framing';
export const PREVIEW_BACKGROUND = 0xfcf7f4;
const REFRAME_SECONDS = 0.4;
export interface PreviewFramer {
  /** Per-frame hook; cheap (re-measures a few times per second, and on resize). */
  update(deltaSeconds: number): void;
  dispose(): void;
}
type FramerWorld = Pick<World, 'camera' | 'renderer' | 'scene'>;
/** Hit-test proxies and fully faded meshes must not widen the framing. */
function invisibleMaterial(m: Mesh): boolean {
  const mats = Array.isArray(m.material) ? m.material : [m.material];
  return mats.every((x) => x.visible === false || (x.transparent && x.opacity === 0));
}
/** Bounds of the visible meshes under `root`, or undefined when nothing visible has size. */
export function visibleBounds(root: Object3D): Bounds | undefined {
  const total = new Box3();
  const one = new Box3();
  root.updateWorldMatrix(true, true);
  root.traverseVisible((o) => {
    const m = o as Mesh;
    if (!m.isMesh || !m.geometry || invisibleMaterial(m)) return;
    one.makeEmpty().expandByObject(m, false);
    if (!one.isEmpty()) total.union(one);
  });
  if (total.isEmpty()) return undefined;
  return { min: [total.min.x, total.min.y, total.min.z], max: [total.max.x, total.max.y, total.max.z] };
}
export function createPreviewFramer(world: FramerWorld, root: Object3D): PreviewFramer {
  const { camera, renderer, scene } = world;
  const xr = renderer.xr;
  const saved = { position: new Vector3(), quaternion: new Quaternion(), background: scene.background, bodyBackground: document.body.style.background, clearColor: new Color(), clearAlpha: 1 };
  const light = new AmbientLight(0xffffff, 0.7);
  light.name = 'wonderpages-preview-fill';
  let previewing = false;
  let sinceMeasure = REFRAME_SECONDS;
  let lastAspect = 0;
  const startPreview = (): void => {
    if (previewing) return;
    previewing = true;
    saved.position.copy(camera.position);
    saved.quaternion.copy(camera.quaternion);
    saved.background = scene.background;
    saved.bodyBackground = document.body.style.background;
    renderer.getClearColor(saved.clearColor);
    saved.clearAlpha = renderer.getClearAlpha();
    scene.background = new Color(PREVIEW_BACKGROUND);
    renderer.setClearColor(PREVIEW_BACKGROUND, 1);
    document.body.style.background = '#fcf7f4';
    scene.add(light);
    sinceMeasure = REFRAME_SECONDS;
  };
  const endPreview = (): void => {
    if (!previewing) return;
    previewing = false;
    scene.remove(light);
    // Back to the immersive-ar defaults (see applyPassthroughSettings): transparent clear, no scene background.
    scene.background = saved.background === null || saved.background instanceof Color ? null : saved.background;
    renderer.setClearColor(0x000000, 0);
    document.body.style.background = saved.bodyBackground;
    camera.position.copy(saved.position);
    camera.quaternion.copy(saved.quaternion);
    camera.updateMatrixWorld(true);
  };
  const frame = (): void => {
    const bounds = visibleBounds(root);
    if (!bounds) return;
    const aspect = window.innerWidth / Math.max(1, window.innerHeight);
    const f = computeFraming(bounds, camera.fov, aspect);
    camera.position.set(...f.position);
    camera.lookAt(f.target[0], f.target[1], f.target[2]);
    camera.updateMatrixWorld(true);
    lastAspect = aspect;
  };
  // A session starting must never see preview state: undo before the first XR frame, redo when it ends.
  const onStart = (): void => endPreview();
  const onEnd = (): void => startPreview();
  xr.addEventListener('sessionstart', onStart);
  xr.addEventListener('sessionend', onEnd);
  if (!xr.isPresenting) startPreview();
  return {
    update(delta) {
      if (xr.isPresenting) {
        endPreview(); // belt and braces if the session started before the listener ran
        return;
      }
      if (!previewing) startPreview();
      sinceMeasure += delta;
      const aspect = window.innerWidth / Math.max(1, window.innerHeight);
      if (sinceMeasure >= REFRAME_SECONDS || aspect !== lastAspect) {
        sinceMeasure = 0;
        frame();
      }
    },
    dispose() {
      xr.removeEventListener('sessionstart', onStart);
      xr.removeEventListener('sessionend', onEnd);
      endPreview();
    },
  };
}
