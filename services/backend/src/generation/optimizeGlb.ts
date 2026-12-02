// Local, free reduction of an oversize GLB so a paid Meshy result is not thrown away. The xr-runtime GlbLoader has
// no Draco, meshopt or KTX2 decoders, so only decoder-free steps are used: dedup/prune, texture downscaling with
// JPEG/PNG re-encoding (sharp, one texture at a time) and triangle simplification (meshoptimizer's simplifier through
// glTF-Transform; it only removes triangles). Stages run in order and stop at the first that meets the target.
import { NodeIO, type Document } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { dedup, listTextureSlots, prune, simplify, weld } from '@gltf-transform/functions';
import type { GlbOptimization } from '@wonderpages/shared';
import { MeshoptSimplifier } from 'meshoptimizer';
import sharp from 'sharp';
import { MAX_GLB_BYTES, validateGlb } from './validateArtifact';

/** Stop optimizing once the file is at most this big (comfortably below MAX_GLB_BYTES). */
export const OPTIMIZE_TARGET_BYTES = 30 * 1024 * 1024;
const MB = (n: number) => `${(n / 1024 / 1024).toFixed(1)} MB`;

export interface OptimizeOptions {
  /** Hard limit; the result must pass validateGlb with it. Default MAX_GLB_BYTES. */
  maxBytes?: number;
  /** Stop at the first stage at or below this size. Default OPTIMIZE_TARGET_BYTES. */
  targetBytes?: number;
  /** Long-edge limits tried in order. Default [2048, 1024]. */
  textureEdges?: number[];
  /** Simplification stages tried in order after the textures. Default 0.5 then 0.25. */
  simplify?: Array<{ ratio: number; error: number }>;
}

export type OptimizeResult = { ok: true; glb: Uint8Array; optimization: GlbOptimization } | { ok: false; reason: string; optimization?: GlbOptimization };

const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);

function triangles(doc: Document): number {
  let n = 0;
  for (const mesh of doc.getRoot().listMeshes()) {
    for (const prim of mesh.listPrimitives()) {
      if (prim.getMode() !== 4) continue;
      n += (prim.getIndices()?.getCount() ?? prim.getAttribute('POSITION')?.getCount() ?? 0) / 3;
    }
  }
  return Math.round(n);
}

const textureBytes = (doc: Document) => doc.getRoot().listTextures().reduce((n, t) => n + (t.getImage()?.byteLength ?? 0), 0);

/** Downscales (long edge) and re-encodes every texture, one at a time, without alpha loss. */
async function shrinkTextures(doc: Document, maxEdge: number): Promise<number> {
  let changed = 0;
  for (const texture of doc.getRoot().listTextures()) {
    const img = texture.getImage();
    if (!img) continue;
    const color = listTextureSlots(texture).some((s) => /basecolor|emissive/i.test(s));
    const src = Buffer.from(img.buffer, img.byteOffset, img.byteLength);
    const meta = await sharp(src).metadata();
    const resize = Math.max(meta.width ?? 0, meta.height ?? 0) > maxEdge;
    const opaque = !meta.hasAlpha || (await sharp(src).stats()).isOpaque;
    let p = sharp(src);
    if (resize) p = p.resize({ width: maxEdge, height: maxEdge, fit: 'inside', withoutEnlargement: true });
    // Packed data maps (normal, metallic-roughness) keep full chroma resolution: channels are not colors.
    p = opaque ? p.removeAlpha().jpeg({ quality: color ? 85 : 90, chromaSubsampling: color ? '4:2:0' : '4:4:4' }) : p.png({ compressionLevel: 9, adaptiveFiltering: true });
    const out = await p.toBuffer();
    const mime = opaque ? 'image/jpeg' : 'image/png';
    if (!resize && out.length >= img.length) continue; // nothing gained
    texture.setImage(new Uint8Array(out.buffer, out.byteOffset, out.byteLength));
    texture.setMimeType(mime);
    changed++;
  }
  return changed;
}

/** Reduces a GLB until it is at most `targetBytes`; rejects when even the best result exceeds `maxBytes`. */
export async function optimizeGlb(input: Uint8Array, opts: OptimizeOptions = {}): Promise<OptimizeResult> {
  const maxBytes = opts.maxBytes ?? MAX_GLB_BYTES;
  const target = opts.targetBytes ?? OPTIMIZE_TARGET_BYTES;
  const edges = opts.textureEdges ?? [2048, 1024];
  const simp = opts.simplify ?? [
    { ratio: 0.5, error: 0.005 },
    { ratio: 0.25, error: 0.01 },
  ];
  const originalBytes = input.byteLength;
  const steps: string[] = [];
  sharp.cache(false);
  sharp.concurrency(1);

  let doc: Document;
  try {
    doc = await io.readBinary(input);
  } catch (e) {
    return { ok: false, reason: `GLB could not be parsed for optimization: ${(e as Error).message}`.slice(0, 300) };
  }
  let bytes = originalBytes;
  let best: Uint8Array | undefined;
  const record = (label: string, out: Uint8Array) => {
    steps.push(`${label}: ${MB(bytes)} to ${MB(out.byteLength)}`);
    bytes = out.byteLength;
    best = out;
  };
  const finish = (): OptimizeResult => {
    const optimization: GlbOptimization = { originalBytes, optimizedBytes: bytes, steps };
    const check = validateGlb(best!, maxBytes);
    if (!check.ok) {
      return { ok: false, optimization, reason: bytes > maxBytes ? `optimized from ${MB(originalBytes)} to ${MB(bytes)} but still too large (limit ${MB(maxBytes)})` : `optimized GLB failed validation: ${check.reason}` };
    }
    return { ok: true, glb: best!, optimization };
  };

  await doc.transform(dedup(), prune());
  record('dedup and prune', await io.writeBinary(doc));
  if (bytes <= target) return finish();

  for (const [i, edge] of edges.entries()) {
    // After the first stage, smaller textures only pay off while they are a real share of the file; otherwise the
    // geometry is the problem and sharper textures are kept.
    if (i > 0 && textureBytes(doc) < bytes * 0.25) continue;
    const n = await shrinkTextures(doc, edge);
    if (n === 0) continue;
    record(`textures to at most ${edge} px (${n} re-encoded)`, await io.writeBinary(doc));
    if (bytes <= target) return finish();
  }

  await MeshoptSimplifier.ready;
  let welded = false;
  for (const s of simp) {
    const before = triangles(doc);
    if (!welded) {
      await doc.transform(weld()); // merges bitwise-identical vertices so the simplifier sees connected triangles
      welded = true;
    }
    await doc.transform(simplify({ simplifier: MeshoptSimplifier, ratio: s.ratio, error: s.error }), prune());
    record(`simplified to ratio ${s.ratio} (${before} to ${triangles(doc)} triangles)`, await io.writeBinary(doc));
    if (bytes <= target) return finish();
  }
  return finish();
}
