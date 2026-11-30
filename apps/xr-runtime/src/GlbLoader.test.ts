import { describe, it, expect, vi } from 'vitest';
import { Group, Mesh, Scene } from 'three';
import type { GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import {
  createGlbLoader,
  resolveUrl,
  type LoadError,
  type LoadResult,
} from './GlbLoader';
import { deferred, makeFakeGltf, type FakeGltf } from './testing/fakeGltf';

const BASE = 'https://cdn.test/assets/';
const URL1 = 'models/dragon.glb';
const RESOLVED1 = `${BASE}${URL1}`;

function setup(baseUrl = BASE) {
  const fakes: FakeGltf[] = [];
  const fetchGltf = vi.fn(async (_url: string): Promise<GLTF> => {
    const f = makeFakeGltf();
    fakes.push(f);
    return f.gltf;
  });
  const loader = createGlbLoader({ fetchGltf, baseUrl });
  return { fakes, fetchGltf, loader };
}

function spyDispose(f: FakeGltf) {
  return {
    geometry: vi.spyOn(f.geometry, 'dispose'),
    material: vi.spyOn(f.material, 'dispose'),
    texture: vi.spyOn(f.texture, 'dispose'),
  };
}

function ok(r: LoadResult | LoadError): LoadResult {
  if (!r.ok) throw new Error(`expected ok, got ${r.reason}`);
  return r;
}

function firstMesh(g: Group): Mesh {
  let found: Mesh | undefined;
  g.traverse((n) => {
    if (!found && n instanceof Mesh) found = n;
  });
  if (!found) throw new Error('no mesh');
  return found;
}

describe('GlbLoader loading flag', () => {
  it('is true in flight and false after completion', async () => {
    const d = deferred<GLTF>();
    const loader = createGlbLoader({ fetchGltf: () => d.promise, baseUrl: BASE });
    expect(loader.loading).toBe(false);
    const p = loader.load(URL1);
    expect(loader.loading).toBe(true);
    d.resolve(makeFakeGltf().gltf);
    ok(await p);
    expect(loader.loading).toBe(false);
  });

  it('is false after a failure', async () => {
    const loader = createGlbLoader({
      fetchGltf: () => Promise.reject(new Error('boom')),
      baseUrl: BASE,
    });
    const p = loader.load(URL1);
    expect(loader.loading).toBe(true);
    await p;
    expect(loader.loading).toBe(false);
  });

  it('stays true until both concurrent loads resolve', async () => {
    const d1 = deferred<GLTF>();
    const d2 = deferred<GLTF>();
    const fetchGltf = vi
      .fn<(u: string) => Promise<GLTF>>()
      .mockReturnValueOnce(d1.promise)
      .mockReturnValueOnce(d2.promise);
    const loader = createGlbLoader({ fetchGltf, baseUrl: BASE });
    const p1 = loader.load('a.glb');
    const p2 = loader.load('b.glb');
    d1.resolve(makeFakeGltf().gltf);
    await p1;
    expect(loader.loading).toBe(true);
    d2.resolve(makeFakeGltf().gltf);
    await p2;
    expect(loader.loading).toBe(false);
  });
});

describe('GlbLoader failures', () => {
  it('returns LoadError without throwing and leaves the scene untouched', async () => {
    const scene = new Scene();
    scene.add(new Group());
    const before = scene.children.length;
    const loader = createGlbLoader({
      fetchGltf: () => Promise.reject(new Error('network down')),
      baseUrl: BASE,
    });
    const result = await loader.load(URL1);
    expect(result).toEqual({ ok: false, url: RESOLVED1, reason: 'network down' });
    expect(scene.children.length).toBe(before);
  });

  it('handles non-Error rejections with a readable reason', async () => {
    const loader = createGlbLoader({
      fetchGltf: () => Promise.reject('bad glb header'),
      baseUrl: BASE,
    });
    const result = await loader.load(URL1);
    expect(result).toEqual({ ok: false, url: RESOLVED1, reason: 'bad glb header' });
  });

  it('handles a synchronous throw in fetchGltf', async () => {
    const loader = createGlbLoader({
      fetchGltf: () => {
        throw new Error('sync');
      },
      baseUrl: BASE,
    });
    const result = await loader.load(URL1);
    expect(result.ok).toBe(false);
  });
});

describe('GlbLoader URL resolution', () => {
  it('resolveUrl handles slashes, absolute URLs and empty base', () => {
    expect(resolveUrl('https://cdn.test/assets/', 'models/dragon.glb')).toBe(
      'https://cdn.test/assets/models/dragon.glb',
    );
    expect(resolveUrl('https://cdn.test/assets', '/models/dragon.glb')).toBe(
      'https://cdn.test/assets/models/dragon.glb',
    );
    expect(resolveUrl('https://cdn.test/assets//', '//x.glb')).toBe(
      'https://cdn.test/assets/x.glb',
    );
    expect(resolveUrl(BASE, 'https://other.test/a.glb')).toBe('https://other.test/a.glb');
    expect(resolveUrl(BASE, 'HTTP://other.test/a.glb')).toBe('HTTP://other.test/a.glb');
    expect(resolveUrl('', 'models/dragon.glb')).toBe('models/dragon.glb');
  });

  it('passes the resolved URL to fetchGltf', async () => {
    const a = setup('https://cdn.test/assets/');
    ok(await a.loader.load('models/dragon.glb'));
    expect(a.fetchGltf).toHaveBeenCalledWith('https://cdn.test/assets/models/dragon.glb');

    const b = setup('https://cdn.test/assets');
    ok(await b.loader.load('/models/dragon.glb'));
    expect(b.fetchGltf).toHaveBeenCalledWith('https://cdn.test/assets/models/dragon.glb');

    const c = setup();
    ok(await c.loader.load('https://other.test/x.glb'));
    expect(c.fetchGltf).toHaveBeenCalledWith('https://other.test/x.glb');

    const d = setup('');
    ok(await d.loader.load('models/dragon.glb'));
    expect(d.fetchGltf).toHaveBeenCalledWith('models/dragon.glb');
  });
});

describe('GlbLoader caching', () => {
  it('shares one fetch between concurrent loads of the same URL', async () => {
    const d = deferred<GLTF>();
    const fetchGltf = vi.fn(() => d.promise);
    const loader = createGlbLoader({ fetchGltf, baseUrl: BASE });
    const ps = [loader.load(URL1), loader.load(URL1), loader.load(URL1)];
    d.resolve(makeFakeGltf().gltf);
    const results = (await Promise.all(ps)).map(ok);
    expect(fetchGltf).toHaveBeenCalledTimes(1);
    expect(new Set(results.map((r) => r.instance)).size).toBe(3);
    expect(new Set(results.map((r) => r.instanceId)).size).toBe(3);
    expect(loader.stats().refCounts[RESOLVED1]).toBe(3);
    expect(loader.stats().inflightCount).toBe(0);
  });

  it('does not refetch on a sequential cache hit', async () => {
    const { loader, fetchGltf } = setup();
    ok(await loader.load(URL1));
    ok(await loader.load(URL1));
    expect(fetchGltf).toHaveBeenCalledTimes(1);
    expect(loader.stats().refCounts[RESOLVED1]).toBe(2);
  });
});

describe('GlbLoader instances', () => {
  it('produces independent transforms but shares geometry and material', async () => {
    const { loader } = setup();
    const a = ok(await loader.load(URL1));
    const b = ok(await loader.load(URL1));
    expect(a.instance).not.toBe(b.instance);

    a.instance.position.set(1, 2, 3);
    a.instance.scale.set(2, 2, 2);
    a.instance.rotation.set(0.5, 0.5, 0.5);
    expect(b.instance.position.toArray()).toEqual([0, 0, 0]);
    expect(b.instance.scale.toArray()).toEqual([1, 1, 1]);
    expect(b.instance.rotation.x).toBeCloseTo(0, 10);

    const ma = firstMesh(a.instance as Group);
    const mb = firstMesh(b.instance as Group);
    expect(ma).not.toBe(mb);
    expect(ma.geometry).toBe(mb.geometry);
    expect(ma.material).toBe(mb.material);
  });
});

describe('GlbLoader disposal', () => {
  it('disposes shared resources only when the last instance is disposed', async () => {
    const { loader, fakes } = setup();
    const rs = [ok(await loader.load(URL1)), ok(await loader.load(URL1)), ok(await loader.load(URL1))];
    const spies = spyDispose(fakes[0]);

    loader.dispose(rs[0].instanceId);
    loader.dispose(rs[1].instanceId);
    expect(spies.geometry).not.toHaveBeenCalled();
    expect(spies.material).not.toHaveBeenCalled();
    expect(spies.texture).not.toHaveBeenCalled();
    expect(loader.stats().cacheSize).toBe(1);

    loader.dispose(rs[2].instanceId);
    expect(spies.geometry).toHaveBeenCalledTimes(1);
    expect(spies.material).toHaveBeenCalledTimes(1);
    expect(spies.texture).toHaveBeenCalledTimes(1);
    expect(loader.stats().cacheSize).toBe(0);
  });

  it('is idempotent for repeated and unknown ids', async () => {
    const { loader, fakes } = setup();
    const a = ok(await loader.load(URL1));
    const b = ok(await loader.load(URL1));
    const spies = spyDispose(fakes[0]);

    loader.dispose(a.instanceId);
    expect(() => loader.dispose(a.instanceId)).not.toThrow();
    expect(() => loader.dispose(Symbol('unknown'))).not.toThrow();
    expect(loader.stats().refCounts[RESOLVED1]).toBe(1);
    expect(spies.geometry).not.toHaveBeenCalled();
    expect(spies.material).not.toHaveBeenCalled();

    loader.dispose(b.instanceId);
    loader.dispose(b.instanceId);
    expect(spies.geometry).toHaveBeenCalledTimes(1);
    expect(spies.material).toHaveBeenCalledTimes(1);
    expect(spies.texture).toHaveBeenCalledTimes(1);
  });

  it('removes the instance from its parent', async () => {
    const { loader } = setup();
    const scene = new Scene();
    const a = ok(await loader.load(URL1));
    scene.add(a.instance);
    expect(scene.children).toContain(a.instance);
    loader.dispose(a.instanceId);
    expect(scene.children).not.toContain(a.instance);
    expect(a.instance.parent).toBeNull();
  });

  it('refetches after eviction and ignores stale ids from the old generation', async () => {
    const { loader, fakes, fetchGltf } = setup();
    const old = ok(await loader.load(URL1));
    loader.dispose(old.instanceId);
    expect(loader.stats().cacheSize).toBe(0);

    const fresh = ok(await loader.load(URL1));
    expect(fetchGltf).toHaveBeenCalledTimes(2);
    expect(loader.stats().refCounts[RESOLVED1]).toBe(1);
    const spies = spyDispose(fakes[1]);

    loader.dispose(old.instanceId);
    expect(loader.stats().refCounts[RESOLVED1]).toBe(1);
    expect(spies.geometry).not.toHaveBeenCalled();

    loader.dispose(fresh.instanceId);
    expect(spies.geometry).toHaveBeenCalledTimes(1);
    expect(loader.stats().cacheSize).toBe(0);
  });

  it('gives a load started right after eviction a fresh, undisposed entry', async () => {
    const d = deferred<GLTF>();
    const first = makeFakeGltf();
    const second = makeFakeGltf();
    const fetchGltf = vi
      .fn<(u: string) => Promise<GLTF>>()
      .mockResolvedValueOnce(first.gltf)
      .mockReturnValueOnce(d.promise);
    const loader = createGlbLoader({ fetchGltf, baseUrl: BASE });
    const a = ok(await loader.load(URL1));
    const firstSpies = spyDispose(first);
    const secondSpies = spyDispose(second);

    const pending = loader.load(URL1); // cache still holds `a`, so this is a hit
    const hit = ok(await pending);
    loader.dispose(a.instanceId);
    expect(firstSpies.geometry).not.toHaveBeenCalled(); // `hit` still holds it
    loader.dispose(hit.instanceId);
    expect(firstSpies.geometry).toHaveBeenCalledTimes(1);

    const p = loader.load(URL1); // new in-flight fetch
    expect(loader.stats().inflightCount).toBe(1);
    loader.dispose(Symbol('stale')); // unrelated dispose while in flight
    d.resolve(second.gltf);
    const fresh = ok(await p);
    expect(secondSpies.geometry).not.toHaveBeenCalled();
    expect(secondSpies.material).not.toHaveBeenCalled();
    expect(secondSpies.texture).not.toHaveBeenCalled();
    expect(loader.stats().refCounts[RESOLVED1]).toBe(1);
    expect(firstMesh(fresh.instance as Group).geometry).toBe(second.geometry);
  });
});

describe('GlbLoader retry after failure', () => {
  it('clears inflight on failure and succeeds on retry', async () => {
    const good = makeFakeGltf();
    const fetchGltf = vi
      .fn<(u: string) => Promise<GLTF>>()
      .mockRejectedValueOnce(new Error('first fails'))
      .mockResolvedValueOnce(good.gltf);
    const loader = createGlbLoader({ fetchGltf, baseUrl: BASE });

    const r1 = await loader.load(URL1);
    expect(r1.ok).toBe(false);
    expect(loader.stats().inflightCount).toBe(0);
    expect(loader.stats().cacheSize).toBe(0);

    const r2 = ok(await loader.load(URL1));
    expect(fetchGltf).toHaveBeenCalledTimes(2);
    expect(loader.stats().refCounts[RESOLVED1]).toBe(1);
    expect(r2.instance).toBeDefined();
  });

  it('fails every concurrent waiter, then allows a later success', async () => {
    const d = deferred<GLTF>();
    const fetchGltf = vi
      .fn<(u: string) => Promise<GLTF>>()
      .mockReturnValueOnce(d.promise)
      .mockResolvedValueOnce(makeFakeGltf().gltf);
    const loader = createGlbLoader({ fetchGltf, baseUrl: BASE });

    const ps = [loader.load(URL1), loader.load(URL1), loader.load(URL1)];
    d.reject(new Error('shared failure'));
    const results = await Promise.all(ps);
    for (const r of results) {
      expect(r).toEqual({ ok: false, url: RESOLVED1, reason: 'shared failure' });
    }
    expect(fetchGltf).toHaveBeenCalledTimes(1);
    expect(loader.stats().inflightCount).toBe(0);
    expect(loader.loading).toBe(false);

    ok(await loader.load(URL1));
    expect(fetchGltf).toHaveBeenCalledTimes(2);
  });
});
