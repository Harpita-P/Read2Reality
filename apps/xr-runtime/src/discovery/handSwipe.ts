// HandSwipe: detects a lateral swipe of a tracked hand in front of the Discovery carousel.
//
// Positions come from IWSDK's index-fingertip spaces (`world.playerSpaceEntities.indexTipSpaces`, the
// same objects the paint brush follows), converted to stage-local metres. Samples only accumulate
// while the swipe is safe: the hand is the primary input (not a controller), is not pinching, is
// inside the swipe zone, is not near anything pokeable and nothing is held. Any violation clears that
// hand's samples, so a swipe can never start from, or include, a grab or a poke. The classification
// itself is the pure `classifySwipe`.
import { Vector3, type Object3D } from 'three';
import { classifySwipe, SWIPE_COOLDOWN_MS, SWIPE_THRESHOLDS, type SwipeSample, type SwipeThresholds } from './swipe';

type Side = 'left' | 'right';
const SIDES: readonly Side[] = ['left', 'right'];
/** A gap longer than this between samples (tracking loss) restarts the movement. */
const MAX_GAP_MS = 120;

export interface SwipeZone {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
}

export interface HandSwipeOptions {
  /** The IWSDK world (read structurally: only the fingertip spaces and the XR input state are used). */
  world: unknown;
  /** Stage root group: samples are converted to its local frame. */
  stageGroup: Pick<Object3D, 'worldToLocal'>;
  zone: SwipeZone;
  /** True while a swipe must not start (an object is held, the carousel is rotating). */
  isBlocked(): boolean;
  /** True when a stage-local point is within poke range of an object or button. */
  nearPokeable(point: Vector3): boolean;
  onSwipe(direction: 'left' | 'right'): void;
  thresholds?: SwipeThresholds;
  cooldownMs?: number;
}

export interface HandSwipe {
  update(deltaSeconds: number): void;
  dispose(): void;
}

interface Xr {
  getSelectState?(hand: Side): { active?: boolean } | undefined;
  isPrimary?(kind: 'hand' | 'controller', hand: Side): boolean;
}

export function createHandSwipe(options: HandSwipeOptions): HandSwipe {
  const thresholds = options.thresholds ?? SWIPE_THRESHOLDS;
  const cooldownMs = options.cooldownMs ?? SWIPE_COOLDOWN_MS;
  const buffers: Record<Side, SwipeSample[]> = { left: [], right: [] };
  const point = new Vector3();
  let clock = 0;
  let cooldown = 0;
  let disposed = false;

  const w = options.world as {
    playerSpaceEntities?: { indexTipSpaces?: Partial<Record<Side, { object3D?: Object3D }>> };
    input?: { xr?: Xr };
  };

  const clearAll = (): void => {
    buffers.left.length = 0;
    buffers.right.length = 0;
  };

  return {
    update(dt) {
      if (disposed) return;
      const step = Math.max(0, dt) * 1000;
      clock += step;
      if (cooldown > 0) {
        cooldown -= step;
        clearAll();
        return;
      }
      const xr = w.input?.xr;
      const blocked = options.isBlocked();
      for (const side of SIDES) {
        const buffer = buffers[side];
        const tip = w.playerSpaceEntities?.indexTipSpaces?.[side]?.object3D;
        const usable =
          !blocked &&
          tip !== undefined &&
          xr?.isPrimary?.('hand', side) === true &&
          xr.getSelectState?.(side)?.active !== true;
        if (!usable) {
          buffer.length = 0;
          continue;
        }
        tip.getWorldPosition(point);
        options.stageGroup.worldToLocal(point);
        const z = options.zone;
        const inZone =
          Number.isFinite(point.x + point.y + point.z) &&
          point.x >= z.minX && point.x <= z.maxX &&
          point.y >= z.minY && point.y <= z.maxY &&
          point.z >= z.minZ && point.z <= z.maxZ;
        if (!inZone || options.nearPokeable(point)) {
          buffer.length = 0;
          continue;
        }
        const prev = buffer[buffer.length - 1];
        if (prev && clock - prev.t > MAX_GAP_MS) buffer.length = 0;
        buffer.push({ t: clock, x: point.x, y: point.y, z: point.z });
        while (buffer.length > 0 && clock - buffer[0]!.t > thresholds.windowMs + 50) buffer.shift();
        const swipe = classifySwipe(buffer, thresholds);
        if (swipe) {
          cooldown = cooldownMs;
          clearAll();
          options.onSwipe(swipe);
          return;
        }
      }
    },
    dispose() {
      disposed = true;
      clearAll();
    },
  };
}
