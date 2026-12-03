// Touch-to-hear trigger rules per entity: a trigger needs a touch-enter edge, the cooldown since the last
// trigger to be over, and the finger to have left the entity (re-arm) for a short hysteresis. Continuous
// contact, flicker at the edge of the bounds and held (grabbed) entities never trigger.
export const TOUCH_COOLDOWN_MS = 1200;
/** The finger must stay out this long before the entity re-arms (absorbs contact flicker at the edge). */
export const TOUCH_REARM_MS = 200;
export interface TouchGateOptions {
  cooldownMs?: number;
  rearmMs?: number;
}
export interface TouchGate {
  /**
   * A touch-enter edge. Returns true when the clip should play. `canPlay` is false while another voice is
   * active: nothing is consumed then, so the next intentional touch can still play.
   */
  touchStart(id: string, nowMs: number, canPlay?: boolean): boolean;
  touchEnd(id: string, nowMs: number): void;
  grabStart(id: string): void;
  grabEnd(id: string): void;
  reset(): void;
}
export function createTouchGate(options: TouchGateOptions = {}): TouchGate {
  const cooldown = options.cooldownMs ?? TOUCH_COOLDOWN_MS;
  const rearm = options.rearmMs ?? TOUCH_REARM_MS;
  const lastTrigger = new Map<string, number>();
  const inContact = new Set<string>();
  const leftAt = new Map<string, number>();
  const grabbed = new Set<string>();
  return {
    touchStart(id, now, canPlay = true) {
      const wasInContact = inContact.has(id);
      const left = leftAt.get(id);
      inContact.add(id);
      leftAt.delete(id);
      if (wasInContact) return false; // continuous contact: no new edge
      if (left !== undefined && now - left < rearm) return false; // contact flicker: the finger has not really left
      if (grabbed.has(id) || !canPlay) return false;
      const last = lastTrigger.get(id);
      if (last !== undefined && now - last < cooldown) return false;
      lastTrigger.set(id, now);
      return true;
    },
    touchEnd(id, now) {
      inContact.delete(id);
      leftAt.set(id, now);
    },
    grabStart(id) {
      grabbed.add(id);
    },
    grabEnd(id) {
      grabbed.delete(id);
    },
    reset() {
      lastTrigger.clear();
      inContact.clear();
      leftAt.clear();
      grabbed.clear();
    },
  };
}
