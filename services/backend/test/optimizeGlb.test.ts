// Oversize GLB optimization and the free recovery of a rejected download. Synthesized fixtures only: no provider call.
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Document, NodeIO } from '@gltf-transform/core';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { GenerationRunConfig, LedgerEntry, RequirementInputs } from '@wonderpages/shared';
import { Ledger, registerRequirement, totals } from '../src/generation/ledger';
import { optimizeGlb } from '../src/generation/optimizeGlb';
import { bookPaths } from '../src/generation/paths';
import type { MeshyProvider } from '../src/generation/providers';
import { defaultRunConfig } from '../src/generation/runConfig';
import { cachedFileOk, runAssetStep, type StepContext } from '../src/generation/steps';
import { validateGlb } from '../src/generation/validateArtifact';

const KEY = `book-a:asset:${'b'.repeat(24)}`;
const inputs: RequirementInputs = { kind: 'asset', assetId: 'd-chick', prompt: 'a chick under a wing', heightMeters: 0.2 };
const SMALL_LIMIT = 1_500_000;
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'wp-optglb-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** A bumpy 60x60 grid (7k triangles) with an incompressible noise texture, so the file is big and shrinkable. */
async function bigGlb(opts: { texture?: number; extensionRequired?: boolean } = {}): Promise<Uint8Array> {
  const size = opts.texture ?? 1400;
  const png = await sharp(randomBytes(size * size * 3), { raw: { width: size, height: size, channels: 3 } }).png({ compressionLevel: 1 }).toBuffer();
  const doc = new Document();
  const buffer = doc.createBuffer();
  const n = 60;
  const pos = new Float32Array((n + 1) * (n + 1) * 3);
  const uv = new Float32Array((n + 1) * (n + 1) * 2);
  for (let y = 0; y <= n; y++)
    for (let x = 0; x <= n; x++) {
      const i = y * (n + 1) + x;
      pos.set([x / n, y / n, 0.1 * Math.sin(x * 0.4) * Math.cos(y * 0.4)], i * 3);
      uv.set([x / n, y / n], i * 2);
    }
  const idx: number[] = [];
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      const a = y * (n + 1) + x;
      idx.push(a, a + 1, a + n + 1, a + 1, a + n + 2, a + n + 1);
    }
  const prim = doc
    .createPrimitive()
    .setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(pos).setBuffer(buffer))
    .setAttribute('TEXCOORD_0', doc.createAccessor().setType('VEC2').setArray(uv).setBuffer(buffer))
    .setIndices(doc.createAccessor().setType('SCALAR').setArray(new Uint32Array(idx)).setBuffer(buffer))
    .setMaterial(doc.createMaterial().setBaseColorTexture(doc.createTexture().setImage(png).setMimeType('image/png')));
  const mesh = doc.createMesh().addPrimitive(prim);
  doc.createScene().addChild(doc.createNode().setMesh(mesh));
  const glb = await new NodeIO().writeBinary(doc);
  if (!opts.extensionRequired) return glb;
  // Inject a required extension into the JSON chunk (keeping 4-byte alignment) to prove it is rejected, not optimized.
  const dv = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
  const jsonLen = dv.getUint32(12, true);
  const json = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + jsonLen)));
  json.extensionsRequired = ['EXT_meshopt_compression'];
  let text = JSON.stringify(json);
  while (text.length % 4) text += ' ';
  const body = glb.subarray(20 + jsonLen);
  const out = new Uint8Array(20 + text.length + body.length);
  out.set(glb.subarray(0, 20));
  out.set(new TextEncoder().encode(text), 20);
  out.set(body, 20 + text.length);
  const o = new DataView(out.buffer);
  o.setUint32(8, out.length, true);
  o.setUint32(12, text.length, true);
  return out;
}

const json = (glb: Uint8Array) => JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + new DataView(glb.buffer, glb.byteOffset).getUint32(12, true))));

describe('optimizeGlb', () => {
  it('shrinks an oversize GLB under the limit with no required extensions, and the result parses back', async () => {
    const input = await bigGlb();
    expect(input.length).toBeGreaterThan(SMALL_LIMIT);
    expect(validateGlb(input, SMALL_LIMIT).ok).toBe(false);
    const r = await optimizeGlb(input, { maxBytes: SMALL_LIMIT, targetBytes: 1_000_000 });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.glb.length).toBeLessThan(input.length);
    expect(r.optimization).toMatchObject({ originalBytes: input.length, optimizedBytes: r.glb.length });
    expect(r.optimization.steps.some((s) => s.startsWith('textures'))).toBe(true);
    expect(validateGlb(r.glb, SMALL_LIMIT).ok).toBe(true);
    expect(json(r.glb).extensionsRequired ?? []).toEqual([]);
    const doc = await new NodeIO().readBinary(r.glb);
    const img = doc.getRoot().listTextures()[0]!.getImage()!;
    expect((await sharp(img).metadata()).width).toBeLessThanOrEqual(2048);
  });

  it('simplifies the geometry when textures alone are not enough', async () => {
    const input = await bigGlb({ texture: 64 });
    const r = await optimizeGlb(input, { maxBytes: input.length, targetBytes: 1, textureEdges: [], simplify: [{ ratio: 0.5, error: 0.05 }] });
    const tri = (g: Uint8Array) => new NodeIO().readBinary(g).then((d) => d.getRoot().listMeshes()[0]!.listPrimitives()[0]!.getIndices()!.getCount() / 3);
    expect(r.optimization?.steps.some((s) => s.startsWith('simplified'))).toBe(true);
    // targetBytes 1 is unreachable, so the best result is returned only when it fits maxBytes.
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(await tri(r.glb)).toBeLessThan(await tri(input));
    expect(json(r.glb).extensionsRequired ?? []).toEqual([]);
  });

  it('rejects with both sizes when the best result is still over the hard limit', async () => {
    const input = await bigGlb({ texture: 300 });
    const r = await optimizeGlb(input, { maxBytes: 2000, targetBytes: 1000 });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.reason).toMatch(/optimized from [\d.]+ MB to [\d.]+ MB but still too large/);
    expect(r.optimization!.originalBytes).toBe(input.length);
  });
});

describe('oversize download in runAssetStep', () => {
  function fakeMeshy(glb: () => Uint8Array | undefined) {
    const calls = { preview: 0, refine: 0, status: 0, download: [] as string[] };
    const provider: MeshyProvider = {
      async balance() {
        return 1000;
      },
      async createPreview() {
        calls.preview++;
        return 'p2';
      },
      async refine() {
        calls.refine++;
        return 'r2';
      },
      async status() {
        calls.status++;
        return { status: 'SUCCEEDED', consumedCredits: 10 };
      },
      async downloadGlb(id, path) {
        calls.download.push(id);
        const g = glb();
        if (g) writeFileSync(path, g);
      },
      async close() {},
    };
    return { provider, calls };
  }
  function setup(seed: Partial<LedgerEntry>, meshy: MeshyProvider, approved: boolean) {
    const paths = bookPaths(dir, 'book-a');
    const ledger = new Ledger(paths.ledger, paths.lock, 'book-a');
    ledger.update((l) => void Object.assign(registerRequirement(l, KEY, inputs, 'page-1'), seed));
    const base = defaultRunConfig('book-a');
    const config: GenerationRunConfig = { ...base, budget: { ...base.budget, maxMeshyCredits: 30 }, approvals: { meshy: approved, elevenlabs: false } };
    const ctx: StepContext = { paths, ledger, config, meshy: async () => meshy, glb: { maxBytes: SMALL_LIMIT, optimize: { targetBytes: 1_000_000 } } };
    return { ctx, paths, ledger };
  }
  const failedEntry: Partial<LedgerEntry> = {
    status: 'failed',
    attempts: 1,
    phase: 'refine',
    providerTaskIds: { preview: 'p1', refine: 'r1' },
    cost: { meshyCredits: 30, providerReported: { previewCredits: 20 } },
    lastError: { code: 'INVALID_GLB', message: 'file larger than 52428800 bytes' },
  };

  it('a normal download that is oversize is optimized, cached with the optimized hash, and recorded', async () => {
    const big = await bigGlb();
    const { provider, calls } = fakeMeshy(() => big);
    const { ctx, ledger, paths } = setup({ status: 'submitted', attempts: 1, phase: 'refine', providerTaskIds: { preview: 'p1', refine: 'r1' }, cost: { providerReported: { previewCredits: 20 } }, reservation: { meshyCredits: 30 } }, provider, true);
    const r = await runAssetStep(ctx, KEY);
    expect(r.status).toBe('succeeded');
    const e = ledger.read().entries[KEY]!;
    expect(e.optimization!.originalBytes).toBe(big.length);
    expect(e.optimization!.optimizedBytes).toBe(e.file!.bytes);
    expect(e.file!.bytes).toBeLessThan(big.length);
    expect(cachedFileOk(e)).toBe(true);
    expect(r.optimization).toEqual(e.optimization);
    expect(calls.preview + calls.refine).toBe(0);
    expect(readdirSync(paths.assetCache).filter((f) => f.includes('tmp') || f.includes('download'))).toEqual([]);
  });

  it('recovers a failed INVALID_GLB entry by downloading its refine task again: no submission, no approval, no cost change', async () => {
    const big = await bigGlb();
    const { provider, calls } = fakeMeshy(() => big);
    const { ctx, ledger } = setup(failedEntry, provider, false); // Meshy NOT approved
    const r = await runAssetStep(ctx, KEY);
    expect(r.status).toBe('succeeded');
    expect(calls).toMatchObject({ preview: 0, refine: 0, status: 0, download: ['r1'] });
    const e = ledger.read().entries[KEY]!;
    expect(e).toMatchObject({ status: 'succeeded', attempts: 1, phase: 'download', providerTaskIds: { preview: 'p1', refine: 'r1' }, cost: { meshyCredits: 30 } });
    expect(e.reservation).toBeUndefined();
    expect(e.lastError).toBeUndefined();
    expect(totals(ledger.read()).meshySpent).toBe(30);
    expect(cachedFileOk(e)).toBe(true);
    expect((await runAssetStep(ctx, KEY)).reused).toBe(true);
  });

  it('a failed recovery stays recoverable and never submits', async () => {
    const { provider, calls } = fakeMeshy(() => undefined); // download writes nothing
    const { ctx, ledger } = setup(failedEntry, provider, true);
    const r = await runAssetStep(ctx, KEY);
    expect(r.status).toBe('failed');
    expect(calls.preview + calls.refine).toBe(0);
    expect(ledger.read().entries[KEY]).toMatchObject({ status: 'failed', attempts: 1, cost: { meshyCredits: 30 }, lastError: { code: 'INVALID_GLB' } });
  });

  it('non-size failures are rejected immediately, without optimizing', async () => {
    const bad = await bigGlb({ extensionRequired: true });
    const { provider } = fakeMeshy(() => bad);
    const { ctx, ledger, paths } = setup({ status: 'submitted', attempts: 1, phase: 'refine', providerTaskIds: { preview: 'p1', refine: 'r1' }, cost: {}, reservation: { meshyCredits: 30 } }, provider, true);
    const r = await runAssetStep(ctx, KEY);
    expect(r).toMatchObject({ status: 'failed', code: 'INVALID_GLB' });
    expect(r.message).toMatch(/requires extensions/);
    expect(ledger.read().entries[KEY]!.optimization).toBeUndefined();
    expect(existsSync(join(paths.assetCache, `${'b'.repeat(24)}.glb`))).toBe(false);
  });
});
