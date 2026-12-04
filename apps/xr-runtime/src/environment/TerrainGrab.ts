// Grab the terrain rim to move and turn the whole experience.
//
// The anchor is the stage root: every entity, panel, label, Discovery view, activity element and
// conversation UI is already a descendant of it (stage-local coordinates), so moving the root moves them all
// and objects that glide or snap "home" do so in stage-local space.
//
// How the grab works (IWSDK 1.1.0): an invisible ring of small box colliders along the terrain rim is a
// `TwoHandsGrabbable` entity (one hand or two; translate, rotate and scale are all off, so the SDK handle never
// moves it) that is a child of the stage root. The SDK still owns pointer capture and release; each frame we
// read the captured pointers from the handle and solve the anchor pose ourselves (anchorGrab.ts): free
// translation, yaw only, no scale, surface height clamped, kept away from the head. The ring covers only
// the rim, and grab pointers pick the nearest intersected object, so the objects in the middle win.
import {
  ComponentRegistry,
  createSystem,
  Grabbed,
  GrabSystem,
  OneHandGrabbable,
  TwoHandsGrabbable,
  type Entity,
  type World,
} from '@iwsdk/core';
import { BoxGeometry, Group, Mesh, MeshBasicMaterial, Vector3 } from 'three';
import type { StageRoot } from '../stage/StageRoot';
import {
  clampAnchorY,
  keepClearOfHead,
  snapshotBaseline,
  solveAnchor,
  terrainGrabAllowed,
  terrainMustRelease,
  type AnchorBaseline,
  type Hand,
  type PointerSample,
} from './anchorGrab';
import { outlineRadius } from './Terrain';

const RIM_SEGMENTS = 24;
const RIM_WIDTH = 0.09; // radial depth of the band
const RIM_HEIGHT = 0.1; // centred on the terrain top: 5 cm above and below
const RIM_INSET = 0.03; // the band sits mostly inside the rim, so the outer reach is about 1.5 cm

/** Invisible box colliders around the terrain rim, in the terrain's local frame (top face at y = 0). */
export function createRimCollider(seed: number, radiusX: number, radiusZ: number): Group {
  const group = new Group();
  group.name = 'terrain-grab-rim';
  const material = new MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false, colorWrite: false });
  const perimeter = 2 * Math.PI * Math.sqrt((radiusX * radiusX + radiusZ * radiusZ) / 2);
  const length = (perimeter / RIM_SEGMENTS) * 1.25; // overlap, no gaps
  const geometry = new BoxGeometry(length, RIM_HEIGHT, RIM_WIDTH);
  for (let i = 0; i < RIM_SEGMENTS; i++) {
    const t = (i / RIM_SEGMENTS) * Math.PI * 2;
    const r = outlineRadius(t, seed);
    // Same mapping as the terrain mesh: outline (x, y) becomes (x, -y) in the XZ plane.
    const x = Math.cos(t) * r * radiusX;
    const z = -Math.sin(t) * r * radiusZ;
    const len = Math.hypot(x, z) || 1;
    const rx = x / len;
    const rz = z / len;
    const mesh = new Mesh(geometry, material);
    mesh.position.set(x - rx * RIM_INSET, 0, z - rz * RIM_INSET);
    mesh.rotation.y = Math.atan2(-rx, -rz); // box X axis along the tangent (-rz, rx)
    mesh.userData.decorative = true;
    group.add(mesh);
  }
  return group;
}

interface PointerData {
  pointerWorldPoint: Vector3;
  pointerWorldQuaternion: PointerSample['quaternion'];
}
interface GrabHandle {
  inputState: Map<number, PointerData>;
  getOptions: () => Record<string, unknown>;
  cancel(): void;
}

export interface TerrainGrabOptions {
  world: World;
  stageRoot: Pick<StageRoot, 'group' | 'childOptions'>;
  seed: number;
  radiusX: number;
  radiusZ: number;
  /** Terrain centre and top height in stage-local metres. */
  centre: { x: number; z: number };
  surfaceLocalY: number;
}
export interface TerrainGrab {
  /** Called every frame with the hands that currently hold an object. */
  update(objectHands: ReadonlySet<Hand>): void;
  readonly held: boolean;
  dispose(): void;
}

export function createTerrainGrab(options: TerrainGrabOptions): TerrainGrab {
  const { world, stageRoot } = options;
  const anchor = stageRoot.group;
  const collider = createRimCollider(options.seed, options.radiusX, options.radiusZ);
  collider.position.set(options.centre.x, options.surfaceLocalY, options.centre.z);
  const entity: Entity = world.createTransformEntity(collider, stageRoot.childOptions());
  entity.addComponent(TwoHandsGrabbable, { translate: false, rotate: false, scale: false });

  const objectHandsNow = new Set<Hand>();
  const head = new Vector3();
  const xr = world.input.xr;
  const handOf = (pointerId: number): Hand | undefined =>
    pointerId === xr.multiPointers.left.getPointer('grab').id
      ? 'left'
      : pointerId === xr.multiPointers.right.getPointer('grab').id
        ? 'right'
        : undefined;

  let patched: GrabHandle | undefined;
  let baseline: AnchorBaseline | undefined;
  let baselineKey = '';
  let held = false;
  let disposed = false;

  const handle = (): GrabHandle | undefined => {
    const comp = ComponentRegistry.getById('Handle') as unknown as { data: { instance: GrabHandle[] } } | undefined;
    const h = comp?.data.instance[(entity as unknown as { index: number }).index];
    if (!h || typeof h.getOptions !== 'function') return undefined;
    if (patched !== h) {
      patched = h;
      const original = h.getOptions;
      // Only a pinch/grab pointer may take the terrain (never the touch pointer used for pokes), and only a
      // hand that holds no object.
      h.getOptions = () => {
        const o = original.call(h);
        o.filter = (e: { pointerType?: string; pointerId: number }) =>
          e.pointerType !== 'touch' && terrainGrabAllowed(handOf(e.pointerId), objectHandsNow);
        return o;
      };
    }
    return h;
  };

  const apply = (base: AnchorBaseline, samples: PointerSample[]): void => {
    const pose = solveAnchor(base, samples);
    pose.position.y = clampAnchorY(pose.position.y, options.surfaceLocalY);
    world.camera.getWorldPosition(head);
    if ([head.x, head.y, head.z].every(Number.isFinite)) {
      pose.position.copy(keepClearOfHead(pose.position, pose.yaw, options.centre, head));
    }
    anchor.position.copy(pose.position);
    anchor.rotation.set(0, pose.yaw, 0);
    anchor.updateMatrixWorld(true); // panels, labels and swipe maths read the new world matrix this frame
  };

  return {
    get held() {
      return held;
    },
    update(objectHands) {
      if (disposed) return;
      objectHandsNow.clear();
      for (const h of objectHands) objectHandsNow.add(h);
      const h = handle();
      if (!h || h.inputState.size === 0) {
        held = false;
        baseline = undefined;
        baselineKey = '';
        return;
      }
      const ids = [...h.inputState.keys()];
      const hands = new Set<Hand>();
      let unknown = false;
      for (const id of ids) {
        const hand = handOf(id);
        if (hand) hands.add(hand);
        else unknown = true; // gaze or ray capture: not a hand grab
      }
      if (unknown || terrainMustRelease(hands, objectHandsNow)) {
        h.cancel();
        held = false;
        baseline = undefined;
        baselineKey = '';
        return;
      }
      held = true;
      const samples: PointerSample[] = ids.map((id) => {
        const p = h.inputState.get(id)!;
        return { point: p.pointerWorldPoint, quaternion: p.pointerWorldQuaternion };
      });
      const key = ids.join(',');
      if (!baseline || key !== baselineKey) {
        // First frame, or a hand joined or left: re-base on the current anchor so nothing jumps.
        baseline = snapshotBaseline({ position: anchor.position, yaw: anchor.rotation.y }, samples);
        baselineKey = key;
        return;
      }
      apply(baseline, samples);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      try {
        entity.destroy(); // GrabSystem cancels any held pointer when the handle goes
      } catch {
        // already torn down with the stage root
      }
    },
  };
}
let active: TerrainGrab | undefined;
/** Sets (or clears) the terrain grab that TerrainGrabSystem updates every frame. */
export function setActiveTerrainGrab(grab: TerrainGrab | undefined): void {
  active = grab;
}
const objectHands = new Set<Hand>();
/** Register with `world.registerSystem(TerrainGrabSystem)`; it reports which hands hold an object. */
export class TerrainGrabSystem extends createSystem({ held: { required: [OneHandGrabbable, Grabbed] } }) {
  update(): void {
    if (!active) return;
    objectHands.clear();
    const grab = this.world.getSystem(GrabSystem);
    for (const e of this.queries.held.entities) {
      const hand = grab?.getHolderHand(e);
      if (hand) objectHands.add(hand);
    }
    active.update(objectHands);
  }
}
