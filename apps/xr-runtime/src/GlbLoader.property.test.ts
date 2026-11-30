import { afterAll, describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import { Object3D, Scene, Mesh, type BufferGeometry, type Material } from 'three';
import { createGlbLoader, type LoadResult } from './GlbLoader';
import { deferred, makeFakeGltf } from './testing/fakeGltf';

const NUM_RUNS = 100;

/** Actual predicate invocations per property, incremented inside each property body. */
const runCounts: Record<string, number> = {};
function counter(name: string): () => void {
  runCounts[name] = 0;
  return () => {
    runCounts[name]++;
  };
}

// ---------------------------------------------------------------------------
// Generators
// ---------------------------------------------------------------------------

const URL_CHARS = [...'abcXYZ019_-./ %?#&=~+:@é☃'];

/** Relative URLs with odd characters; never an absolute http(s) URL. */
const relativeUrl = fc
  .array(fc.constantFrom(...URL_CHARS), { minLength: 1, maxLength: 30 })
  .map((chars) => 'models/' + chars.join(''));

const vec = fc.double({ min: -1000, max: 1000, noNaN: true });
const scaleVal = fc.double({ min: 0.01, max: 100, noNaN: true });

const rejectionReason = fc.oneof(
  fc.string().map((m) => new Error(m)),
  fc.string(),
  fc.constantFrom(new Error(''), '', new TypeError('bad glb')),
);

function newLoader(fetchGltf: (url: string) => Promise<ReturnType<typeof makeFakeGltf>['gltf']>) {
  return createGlbLoader({ fetchGltf, baseUrl: '' });
}

function okResult(r: Awaited<ReturnType<ReturnType<typeof createGlbLoader>['load']>>): LoadResult {
  if (!r.ok) throw new Error(`load failed: ${r.reason}`);
  return r;
}

function firstMesh(o: Object3D): Mesh {
  let found: Mesh | undefined;
  o.traverse((n) => {
    if (!found && n instanceof Mesh) found = n;
  });
  if (!found) throw new Error('no mesh');
  return found;
}

describe('GlbLoader properties', () => {
  afterAll(() => {
    console.log(`[GlbLoader PBT runs] ${JSON.stringify(runCounts)}`);
  });

  it('P8: concurrent and later loads of one URL fetch exactly once', async () => {
    const tick = counter('P8');
    // Feature: xr-runtime-foundation, Property 8: GLB cache hit — no duplicate network requests
    await fc.assert(
      fc.asyncProperty(
        relativeUrl,
        fc.integer({ min: 2, max: 20 }),
        fc.integer({ min: 1, max: 10 }),
        async (url, n, m) => {
          tick();
          const gate = deferred<ReturnType<typeof makeFakeGltf>['gltf']>();
          const fetchGltf = vi.fn(() => gate.promise);
          const loader = newLoader(fetchGltf);

          const concurrent = Array.from({ length: n }, () => loader.load(url));
          // Let the loader start its fetch while all n callers are still waiting.
          for (let i = 0; i < 5; i++) await Promise.resolve();
          expect(loader.stats().inflightCount).toBe(1);
          gate.resolve(makeFakeGltf().gltf);
          const first = await Promise.all(concurrent);
          first.forEach((r) => expect(r.ok).toBe(true));
          expect(fetchGltf).toHaveBeenCalledTimes(1);

          for (let i = 0; i < m; i++) {
            expect((await loader.load(url)).ok).toBe(true);
          }
          expect(fetchGltf).toHaveBeenCalledTimes(1);
        },
      ),
      { numRuns: NUM_RUNS },
    );
    expect(runCounts.P8).toBeGreaterThanOrEqual(NUM_RUNS);
  });

  it('P9: instances are distinct, share geometry/material, and transform independently', async () => {
    const tick = counter('P9');
    // Feature: xr-runtime-foundation, Property 9: GLB instance independence
    await fc.assert(
      fc.asyncProperty(
        relativeUrl,
        fc.integer({ min: 2, max: 10 }),
        fc.nat(9),
        fc.tuple(vec, vec, vec),
        fc.tuple(scaleVal, scaleVal, scaleVal),
        async (url, n, pick, pos, scl) => {
          tick();
          const fake = makeFakeGltf();
          const loader = newLoader(async () => fake.gltf);
          const results = await Promise.all(Array.from({ length: n }, () => loader.load(url)));
          const instances = results.map((r) => okResult(r).instance);

          expect(new Set(instances).size).toBe(n);
          for (const inst of instances) {
            expect(inst).not.toBe(fake.gltf.scene);
            const mesh = firstMesh(inst);
            expect(mesh.geometry as BufferGeometry).toBe(fake.geometry);
            expect(mesh.material as Material).toBe(fake.material);
          }

          const before = instances.map((i) => ({
            p: i.position.toArray(),
            s: i.scale.toArray(),
            r: i.rotation.toArray(),
          }));
          const k = pick % n;
          instances[k].position.set(...pos);
          instances[k].scale.set(...scl);
          instances.forEach((inst, i) => {
            if (i === k) return;
            expect(inst.position.toArray()).toEqual(before[i].p);
            expect(inst.scale.toArray()).toEqual(before[i].s);
            expect(inst.rotation.toArray()).toEqual(before[i].r);
          });
          expect(fake.gltf.scene.position.toArray()).toEqual([0, 0, 0]);
          expect(fake.gltf.scene.scale.toArray()).toEqual([1, 1, 1]);
        },
      ),
      { numRuns: NUM_RUNS },
    );
    expect(runCounts.P9).toBeGreaterThanOrEqual(NUM_RUNS);
  });

  it('P10: failed load returns an error, leaves the scene unchanged, and can be retried', async () => {
    const tick = counter('P10');
    // Feature: xr-runtime-foundation, Property 10: GLB load error leaves scene unchanged
    await fc.assert(
      fc.asyncProperty(
        relativeUrl,
        rejectionReason,
        fc.integer({ min: 0, max: 5 }),
        async (url, reason, preexisting) => {
          tick();
          const fake = makeFakeGltf();
          let shouldFail = true;
          const fetchGltf = vi.fn(async () => {
            if (shouldFail) throw reason;
            return fake.gltf;
          });
          const loader = newLoader(fetchGltf);
          const scene = new Scene();
          for (let i = 0; i < preexisting; i++) scene.add(new Object3D());
          const before = scene.children.length;

          const result = await loader.load(url);
          expect(result.ok).toBe(false);
          if (result.ok) return;
          expect(result.url).toBe(url);
          expect(result.reason.length).toBeGreaterThan(0);
          expect(scene.children.length).toBe(before);
          expect(loader.stats().inflightCount).toBe(0);
          expect(loader.stats().cacheSize).toBe(0);
          expect(loader.loading).toBe(false);

          shouldFail = false;
          const retry = okResult(await loader.load(url));
          scene.add(retry.instance);
          expect(scene.children.length).toBe(before + 1);
          expect(fetchGltf).toHaveBeenCalledTimes(2);
        },
      ),
      { numRuns: NUM_RUNS },
    );
    expect(runCounts.P10).toBeGreaterThanOrEqual(NUM_RUNS);
  });

  it('P11: shared resources dispose only after the last distinct instance is disposed', async () => {
    const tick = counter('P11');
    // Feature: xr-runtime-foundation, Property 11: GLB reference-counted disposal
    await fc.assert(
      fc.asyncProperty(
        relativeUrl,
        fc
          .integer({ min: 1, max: 10 })
          .chain((n) =>
            fc.record({
              n: fc.constant(n),
              order: fc.shuffledSubarray(
                Array.from({ length: n }, (_, i) => i),
                { minLength: n, maxLength: n },
              ),
              // Per step: indices (mod disposed-so-far) to re-dispose as duplicates.
              dups: fc.array(fc.array(fc.nat(), { maxLength: 3 }), { minLength: n, maxLength: n }),
            }),
          ),
        async (url, { n, order, dups }) => {
          tick();
          const fake = makeFakeGltf();
          const fetchGltf = vi.fn(async () => fake.gltf);
          const loader = newLoader(fetchGltf);
          const geoSpy = vi.spyOn(fake.geometry, 'dispose');
          const matSpy = vi.spyOn(fake.material, 'dispose');
          const texSpy = vi.spyOn(fake.texture, 'dispose');

          const results = await Promise.all(Array.from({ length: n }, () => loader.load(url)));
          const loaded = results.map(okResult);
          const disposed: number[] = [];

          order.forEach((idx, step) => {
            loaded[idx].instance.parent; // instance remains a valid object until disposed
            loader.dispose(loaded[idx].instanceId);
            disposed.push(idx);
            for (const d of dups[step]) {
              loader.dispose(loaded[disposed[d % disposed.length]].instanceId);
            }
            const expected = step === n - 1 ? 1 : 0;
            expect(geoSpy).toHaveBeenCalledTimes(expected);
            expect(matSpy).toHaveBeenCalledTimes(expected);
            expect(texSpy).toHaveBeenCalledTimes(expected);
          });

          expect(loader.stats().cacheSize).toBe(0);
          expect(Object.keys(loader.stats().refCounts)).toHaveLength(0);

          expect(fetchGltf).toHaveBeenCalledTimes(1);
          const again = okResult(await loader.load(url));
          expect(fetchGltf).toHaveBeenCalledTimes(2);
          expect(again.instance).toBeInstanceOf(Object3D);
        },
      ),
      { numRuns: NUM_RUNS },
    );
    expect(runCounts.P11).toBeGreaterThanOrEqual(NUM_RUNS);
  });
});
