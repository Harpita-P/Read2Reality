// Expressive movement for a character that is greeting or speaking: a gentle bob and rock.
//
// It is applied as a DELTA on the model's own transform (about 1 cm up and down, about 3 degrees of
// roll), never as an absolute pose, so nothing else's writes are overwritten. While the object is
// held (the grab handle owns its transform) or gliding home, no write happens and the applied offset
// is forgotten. When the motion ends, the pose recorded at its start is restored exactly. No
// allocations per frame. A reduced-motion session never moves.
import { Quaternion, Vector3, type Object3D } from 'three';

export const BOB_AMPLITUDE_M = 0.01;
export const ROCK_AMPLITUDE_RAD = (3 * Math.PI) / 180;
const BOB_HZ = 2.2;
const ROCK_HZ = 1.4;

export interface CharacterMotion {
  /**
   * @param active true while the character greets or speaks
   * @param blocked true while something else owns the transform (held, gliding, not yet entered)
   */
  update(deltaSeconds: number, active: boolean, blocked: boolean): void;
}

export function createCharacterMotion(root: Object3D, reducedMotion = false): CharacterMotion {
  const delta = new Quaternion();
  const axisZ = new Vector3(0, 0, 1);
  let t = 0;
  let appliedY = 0;
  let appliedRoll = 0;
  let applied = false;
  let startY = 0;
  const startQuat = new Quaternion();

  const forget = (): void => {
    applied = false;
    appliedY = 0;
    appliedRoll = 0;
  };

  return {
    update(dt, active, blocked) {
      if (reducedMotion) return;
      if (blocked) {
        forget(); // the other writer owns the pose; do not restore over it
        if (!active) t = 0;
        return;
      }
      if (!active) {
        if (applied) {
          root.position.y = startY;
          root.quaternion.copy(startQuat);
          forget();
        }
        t = 0;
        return;
      }
      if (!applied) {
        startY = root.position.y;
        startQuat.copy(root.quaternion);
        applied = true;
      }
      t += Math.max(0, dt);
      const y = BOB_AMPLITUDE_M * Math.sin(t * Math.PI * 2 * BOB_HZ);
      const roll = ROCK_AMPLITUDE_RAD * Math.sin(t * Math.PI * 2 * ROCK_HZ);
      root.position.y += y - appliedY;
      delta.setFromAxisAngle(axisZ, roll - appliedRoll);
      root.quaternion.premultiply(delta);
      appliedY = y;
      appliedRoll = roll;
    },
  };
}
