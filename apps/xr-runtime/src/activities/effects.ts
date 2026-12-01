// Small visual effects shared by the activity controllers: position and wobble tweens (run by
// StageMotion.play) and a green glow. The glow never mutates shared GLB materials: it swaps the
// materials of one instance's meshes for clones, and puts the originals back when it ends.
import { Color, Mesh, Quaternion, type Material, type Object3D, type Vector3Like } from 'three';
import { easeOutCubic, type MotionTween } from '../stage/StageMotion';

/** Moves `object.position` (stage-local) to `to` after an optional delay. */
export function positionTween(
  object: Object3D,
  to: Vector3Like,
  durationMs: number,
  delayMs = 0,
  ease: (t: number) => number = easeOutCubic,
): MotionTween {
  const from = object.position.clone();
  let elapsed = 0;
  const set = (t: number): void => {
    object.position.set(
      from.x + (to.x - from.x) * t,
      from.y + (to.y - from.y) * t,
      from.z + (to.z - from.z) * t,
    );
  };
  return {
    step(deltaMs) {
      elapsed += deltaMs;
      if (elapsed < delayMs) return false;
      const t = durationMs <= 0 ? 1 : Math.min(1, (elapsed - delayMs) / durationMs);
      set(ease(t));
      return t >= 1;
    },
    finish() {
      set(1);
    },
  };
}

/** Moves to `to` and eases the rotation back to upright (identity), e.g. a block snapping home. */
export function uprightPositionTween(
  object: Object3D,
  to: Vector3Like,
  durationMs: number,
  delayMs = 0,
): MotionTween {
  const from = object.position.clone();
  const fromQ = object.quaternion.clone();
  const toQ = new Quaternion();
  let elapsed = 0;
  const set = (t: number): void => {
    object.position.set(
      from.x + (to.x - from.x) * t,
      from.y + (to.y - from.y) * t,
      from.z + (to.z - from.z) * t,
    );
    object.quaternion.slerpQuaternions(fromQ, toQ, t);
  };
  return {
    step(deltaMs) {
      elapsed += deltaMs;
      if (elapsed < delayMs) return false;
      const t = durationMs <= 0 ? 1 : Math.min(1, (elapsed - delayMs) / durationMs);
      set(easeOutCubic(t));
      return t >= 1;
    },
    finish() {
      set(1);
    },
  };
}

/** A short left-right shake about z that ends where it began. */
export function wobbleTween(object: Object3D, amplitudeRadians = 0.14, durationMs = 450): MotionTween {
  const base = object.rotation.z;
  let elapsed = 0;
  return {
    step(deltaMs) {
      elapsed += deltaMs;
      const t = Math.min(1, elapsed / durationMs);
      object.rotation.z = base + amplitudeRadians * Math.sin(t * Math.PI * 4) * (1 - t);
      return t >= 1;
    },
    finish() {
      object.rotation.z = base;
    },
  };
}

/** A gentle scale pop (about the object's own scale) that returns to 1. */
export function popTween(object: Object3D, amount = 0.06, durationMs = 600): MotionTween {
  const base = object.scale.clone();
  let elapsed = 0;
  const apply = (f: number): void => {
    object.scale.set(base.x * f, base.y * f, base.z * f);
  };
  return {
    step(deltaMs) {
      elapsed += deltaMs;
      const t = Math.min(1, elapsed / durationMs);
      apply(1 + amount * Math.sin(t * Math.PI));
      return t >= 1;
    },
    finish() {
      apply(1);
    },
  };
}

export const GLOW_GREEN = 0x3ddc84;
const MAX_EMISSIVE = 0.85;
const RISE_SECONDS = 0.25;
const PULSE_SECONDS = 1.1;

export interface GlowOptions {
  /** Stay lit after the pulse (a correct answer in Listen & Identify). Default false: fade back. */
  hold?: boolean;
  color?: number;
}

export interface GlowEffects {
  /** Pulses the object green. Calling it again on a lit object restarts the pulse. */
  flash(object: Object3D, options?: GlowOptions): void;
  /** Removes the glow immediately and restores the original materials. */
  clear(object: Object3D): void;
  update(deltaSeconds: number): void;
  /** Restores every lit object. Call before the instances are disposed. */
  dispose(): void;
}

interface Swap {
  mesh: Mesh;
  original: Material | Material[];
  clones: Material[];
}

interface Lit {
  object: Object3D;
  swaps: Swap[];
  hold: boolean;
  age: number;
  color: Color;
}

type Tintable = Material & { emissive?: Color; emissiveIntensity?: number; color?: Color };

export function createGlowEffects(options: { reducedMotion?: boolean } = {}): GlowEffects {
  const lit = new Map<Object3D, Lit>();

  function swapMaterials(object: Object3D): Swap[] {
    const swaps: Swap[] = [];
    object.traverse((node) => {
      const mesh = node as Mesh;
      if (!mesh.isMesh) return;
      const original = mesh.material;
      const clones = (Array.isArray(original) ? original : [original]).map((m) => m.clone());
      mesh.material = Array.isArray(original) ? clones : clones[0]!;
      swaps.push({ mesh, original, clones });
    });
    return swaps;
  }

  function restore(entry: Lit): void {
    for (const s of entry.swaps) {
      s.mesh.material = s.original;
      for (const c of s.clones) c.dispose();
    }
    entry.swaps = [];
  }

  /** `level` 0..1. Emissive materials glow; materials without emissive get a colour blend. */
  function apply(entry: Lit, level: number): void {
    for (const s of entry.swaps) {
      for (const m of s.clones as Tintable[]) {
        if (m.emissive) {
          m.emissive.copy(entry.color);
          m.emissiveIntensity = MAX_EMISSIVE * level;
        } else if (m.color) {
          const base = ((m.userData as { wpBase?: Color }).wpBase ??= m.color.clone());
          m.color.copy(base).lerp(entry.color, 0.55 * level);
        }
      }
    }
  }

  function clear(object: Object3D): void {
    const entry = lit.get(object);
    if (!entry) return;
    lit.delete(object);
    restore(entry);
  }

  return {
    clear,
    flash(object, opts = {}) {
      clear(object);
      const entry: Lit = {
        object,
        swaps: swapMaterials(object),
        hold: opts.hold ?? false,
        age: 0,
        color: new Color(opts.color ?? GLOW_GREEN),
      };
      lit.set(object, entry);
      apply(entry, options.reducedMotion ? 0.7 : 0);
    },
    update(delta) {
      if (lit.size === 0) return;
      for (const entry of [...lit.values()]) {
        entry.age += Math.max(0, delta);
        if (options.reducedMotion) {
          // Steady, no pulsing; a non-held glow ends after the same time.
          if (!entry.hold && entry.age > PULSE_SECONDS) {
            lit.delete(entry.object);
            restore(entry);
          }
          continue;
        }
        if (entry.hold) {
          apply(entry, Math.min(1, entry.age / RISE_SECONDS) * (0.8 + 0.2 * Math.sin(entry.age * 3)));
          continue;
        }
        const t = entry.age / PULSE_SECONDS;
        if (t >= 1) {
          lit.delete(entry.object);
          restore(entry);
          continue;
        }
        apply(entry, Math.sin(t * Math.PI));
      }
    },
    dispose() {
      for (const entry of [...lit.values()]) restore(entry);
      lit.clear();
    },
  };
}
