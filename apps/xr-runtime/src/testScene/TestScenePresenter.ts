// TEMPORARY MILESTONE FIXTURE (not book content): visual feedback for the test
// scene's challenge. Replace with the real presenter in task 16 follow-ups.
//
// Effects are driven by `update(delta)` (called from a world system). Materials
// are cloned per entity ONLY while an effect is active and swapped back (and the
// clones disposed) afterwards, so cached GlbLoader materials are never mutated.
// No red, no shaking, no sound; positive feedback only.
import {
  CanvasTexture,
  Color,
  Material,
  Mesh,
  MeshBasicMaterial,
  Object3D,
  PlaneGeometry,
  SRGBColorSpace,
  Vector3,
  type PerspectiveCamera,
  type Scene,
} from 'three';
import type { ChallengePresenter } from '../systems/ChallengeSystem';
import { PROMPT_POSITION } from './testScene';

const PULSE_SECONDS = 0.3;
const SUCCESS_SECONDS = 1.2;
const PANEL_W = 0.8;
const PANEL_H = 0.2;

type Emissive = { color: Color; intensity: number };

/** Prompt text for a challenge: the entity's custom prompt, or the default form. */
export function formatPrompt(label: string, custom?: string): string {
  return custom ?? `Can you find the ${label}?`;
}

interface Fx {
  object: Object3D;
  baseScale: Vector3;
  pulseT: number; // seconds elapsed, -1 when inactive
  successT: number;
  hint: boolean;
  originals: Map<Mesh, Material | Material[]> | null;
  clones: Material[];
}

const PULSE_COLOR = new Color(0xbfd8ff);
const HINT_COLOR = new Color(0xffe08a);
const SUCCESS_COLOR = new Color(0x7dffa8);

function hasEmissive(m: Material): m is Material & { emissive: Color; emissiveIntensity: number } {
  return 'emissive' in m && (m as { emissive: unknown }).emissive instanceof Color;
}

export class TestScenePresenter implements ChallengePresenter {
  private fx = new Map<string, Fx>();
  private prompts = new Map<string, string>();
  private panel: Mesh;
  private canvas: HTMLCanvasElement;
  private texture: CanvasTexture;
  private elapsed = 0;

  constructor(
    private scene: Scene,
    private camera: PerspectiveCamera,
  ) {
    this.canvas = document.createElement('canvas');
    this.canvas.width = 1024;
    this.canvas.height = 256;
    this.texture = new CanvasTexture(this.canvas);
    this.texture.colorSpace = SRGBColorSpace;
    const material = new MeshBasicMaterial({
      map: this.texture,
      transparent: true,
      depthWrite: false,
      toneMapped: false,
    });
    this.panel = new Mesh(new PlaneGeometry(PANEL_W, PANEL_H), material);
    this.panel.position.set(PROMPT_POSITION.x, PROMPT_POSITION.y, PROMPT_POSITION.z);
    this.panel.visible = false;
    this.panel.name = 'wonderpages-prompt';
    scene.add(this.panel);
  }

  // --- entity binding -----------------------------------------------------

  bindEntity(entityId: string, object: Object3D, prompt?: string): void {
    if (prompt !== undefined) this.prompts.set(entityId, prompt);
    this.fx.set(entityId, {
      object,
      baseScale: object.scale.clone(),
      pulseT: -1,
      successT: -1,
      hint: false,
      originals: null,
      clones: [],
    });
  }

  unbindEntity(entityId: string): void {
    const fx = this.fx.get(entityId);
    this.prompts.delete(entityId);
    if (!fx) return;
    this.restore(fx);
    this.fx.delete(entityId);
  }

  // --- ChallengePresenter -------------------------------------------------

  showPrompt(label: string, targetId: string): void {
    this.drawText(formatPrompt(label, this.prompts.get(targetId)));
  }

  clearPrompt(): void {
    this.panel.visible = false;
  }

  pulseEntity(entityId: string): void {
    const fx = this.fx.get(entityId);
    if (fx) fx.pulseT = 0;
  }

  showHint(targetId: string): void {
    const fx = this.fx.get(targetId);
    if (fx) fx.hint = true;
  }

  clearHint(targetId: string): void {
    const fx = this.fx.get(targetId);
    if (fx) fx.hint = false;
  }

  // --- scene-specific extras ----------------------------------------------

  /** Positive success feedback: warm green glow + small scale pop, then a short message. */
  celebrate(entityId: string, message = 'Great job!'): void {
    const fx = this.fx.get(entityId);
    if (fx) fx.successT = 0;
    this.drawText(message);
  }

  // --- per-frame update ---------------------------------------------------

  update(delta: number): void {
    this.elapsed += delta;
    if (this.panel.visible) {
      const cam = this.camera.getWorldPosition(new Vector3());
      this.panel.lookAt(cam.x, this.panel.position.y, cam.z); // yaw-only billboard
    }
    for (const fx of this.fx.values()) this.updateFx(fx, delta);
  }

  dispose(): void {
    for (const id of [...this.fx.keys()]) this.unbindEntity(id);
    this.panel.removeFromParent();
    this.panel.geometry.dispose();
    (this.panel.material as MeshBasicMaterial).dispose();
    this.texture.dispose();
  }

  // --- internals ----------------------------------------------------------

  private updateFx(fx: Fx, delta: number): void {
    if (fx.pulseT >= 0) {
      fx.pulseT += delta;
      if (fx.pulseT >= PULSE_SECONDS) fx.pulseT = -1;
    }
    if (fx.successT >= 0) {
      fx.successT += delta;
      if (fx.successT >= SUCCESS_SECONDS) fx.successT = -1;
    }
    if (fx.pulseT < 0 && fx.successT < 0 && !fx.hint) {
      this.restore(fx);
      return;
    }

    let scaleMul = 1;
    const candidates: Emissive[] = [];
    if (fx.pulseT >= 0) {
      const s = Math.sin(Math.PI * (fx.pulseT / PULSE_SECONDS));
      scaleMul += 0.08 * s;
      candidates.push({ color: PULSE_COLOR, intensity: 0.35 * s });
    }
    if (fx.hint) {
      const wave = 0.5 + 0.5 * Math.sin(this.elapsed * Math.PI * 3);
      candidates.push({ color: HINT_COLOR, intensity: 0.2 + 0.35 * wave });
    }
    if (fx.successT >= 0) {
      const p = fx.successT / SUCCESS_SECONDS;
      scaleMul += 0.2 * Math.sin(Math.PI * Math.min(p * 2, 1));
      candidates.push({ color: SUCCESS_COLOR, intensity: 0.9 * (1 - p) });
    }
    const best = candidates.reduce((a, b) => (b.intensity > a.intensity ? b : a));

    this.ensureClones(fx);
    for (const m of fx.clones) {
      if (hasEmissive(m)) {
        m.emissive.copy(best.color);
        m.emissiveIntensity = best.intensity;
      }
    }
    fx.object.scale.copy(fx.baseScale).multiplyScalar(scaleMul);
  }

  private ensureClones(fx: Fx): void {
    if (fx.originals) return;
    const originals = new Map<Mesh, Material | Material[]>();
    fx.object.traverse((node) => {
      const mesh = node as Mesh;
      if (!mesh.isMesh) return;
      originals.set(mesh, mesh.material);
      if (Array.isArray(mesh.material)) {
        const cloned = mesh.material.map((m) => m.clone());
        fx.clones.push(...cloned);
        mesh.material = cloned;
      } else {
        const cloned = mesh.material.clone();
        fx.clones.push(cloned);
        mesh.material = cloned;
      }
    });
    fx.originals = originals;
  }

  /** Swap original materials back, dispose clones, restore the exact base scale. */
  private restore(fx: Fx): void {
    if (fx.originals) {
      for (const [mesh, material] of fx.originals) mesh.material = material;
      for (const m of fx.clones) m.dispose();
      fx.originals = null;
      fx.clones = [];
    }
    fx.object.scale.copy(fx.baseScale);
  }

  private drawText(text: string): void {
    const ctx = this.canvas.getContext('2d');
    if (!ctx) return;
    const { width, height } = this.canvas;
    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = 'rgba(12, 18, 36, 0.82)';
    ctx.beginPath();
    ctx.roundRect(8, 8, width - 16, height - 16, 56);
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    let size = 96;
    do {
      ctx.font = `bold ${size}px system-ui, sans-serif`;
      size -= 4;
    } while (ctx.measureText(text).width > width - 100 && size > 32);
    ctx.fillText(text, width / 2, height / 2 + 4);
    this.texture.needsUpdate = true;
    this.panel.visible = true;
  }
}
