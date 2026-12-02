// A small pooled sparkle burst: one Points object, 64 particles, additive gold. Particles fade by
// darkening their vertex colour (additive blending makes black invisible), so no per-particle alpha is
// needed. `burst()` reuses the ring buffer; `update()` allocates nothing and does nothing when idle.
import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  Color,
  Points,
  PointsMaterial,
  SRGBColorSpace,
  type Object3D,
} from 'three';

const POOL = 64;
const GRAVITY = 0.06;

export interface Sparkles {
  readonly object: Object3D;
  /** Throws `count` sparkles outward from a stage-local point. */
  burst(x: number, y: number, z: number, count?: number): void;
  update(deltaSeconds: number): void;
  dispose(): void;
}

function spriteTexture(): CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.35, 'rgba(255,255,255,0.7)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  return texture;
}

export function createSparkles(options: { reducedMotion?: boolean } = {}): Sparkles {
  const positions = new Float32Array(POOL * 3);
  const colors = new Float32Array(POOL * 3);
  const velocity = new Float32Array(POOL * 3);
  const age = new Float32Array(POOL).fill(Infinity);
  const life = new Float32Array(POOL).fill(1);
  const tint = new Color();
  let cursor = 0;
  let alive = 0;

  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(positions, 3));
  geometry.setAttribute('color', new BufferAttribute(colors, 3));
  const map = spriteTexture();
  const material = new PointsMaterial({
    size: 0.022,
    sizeAttenuation: true,
    vertexColors: true,
    transparent: true,
    depthWrite: false,
    blending: AdditiveBlending,
    ...(map ? { map } : {}),
  });
  const points = new Points(geometry, material);
  points.name = 'wonderpages-discovery-sparkles';
  points.frustumCulled = false;
  points.renderOrder = 3;
  // Hidden until the first burst: an unused pool is all black, but there is no reason to draw it.
  points.visible = false;

  return {
    object: points,
    burst(x, y, z, count = 14) {
      if (options.reducedMotion) return;
      points.visible = true;
      for (let n = 0; n < count; n++) {
        const i = cursor;
        cursor = (cursor + 1) % POOL;
        if (age[i] === Infinity) alive++;
        const theta = Math.random() * Math.PI * 2;
        const lift = Math.random() * 0.8 + 0.2;
        const speed = 0.05 + Math.random() * 0.07;
        positions[i * 3] = x + (Math.random() - 0.5) * 0.04;
        positions[i * 3 + 1] = y + (Math.random() - 0.5) * 0.04;
        positions[i * 3 + 2] = z + (Math.random() - 0.5) * 0.04;
        velocity[i * 3] = Math.cos(theta) * speed;
        velocity[i * 3 + 1] = lift * speed * 1.4;
        velocity[i * 3 + 2] = Math.sin(theta) * speed;
        age[i] = 0;
        life[i] = 0.7 + Math.random() * 0.45;
      }
    },
    update(dt) {
      if (alive === 0) return;
      const step = Math.max(0, dt);
      for (let i = 0; i < POOL; i++) {
        if (age[i] === Infinity) continue;
        age[i] += step;
        const t = age[i]! / life[i]!;
        if (t >= 1) {
          age[i] = Infinity;
          alive--;
          colors[i * 3] = colors[i * 3 + 1] = colors[i * 3 + 2] = 0;
          continue;
        }
        velocity[i * 3 + 1] -= GRAVITY * step;
        positions[i * 3] += velocity[i * 3]! * step;
        positions[i * 3 + 1] += velocity[i * 3 + 1]! * step;
        positions[i * 3 + 2] += velocity[i * 3 + 2]! * step;
        const f = (1 - t) * (1 - t);
        tint.setRGB(1, 0.82 + 0.1 * (1 - t), 0.4 + 0.3 * t);
        colors[i * 3] = tint.r * f;
        colors[i * 3 + 1] = tint.g * f;
        colors[i * 3 + 2] = tint.b * f;
      }
      geometry.attributes.position!.needsUpdate = true;
      geometry.attributes.color!.needsUpdate = true;
      if (alive === 0) points.visible = false;
    },
    dispose() {
      points.removeFromParent();
      geometry.dispose();
      material.dispose();
      map?.dispose();
    },
  };
}
