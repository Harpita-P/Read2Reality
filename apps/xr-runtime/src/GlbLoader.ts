import {
  BufferGeometry,
  Material,
  Mesh,
  Object3D,
  Texture,
} from 'three';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';

export interface LoadResult {
  ok: true;
  instance: Object3D;
  /** Opaque handle used for disposal. */
  instanceId: symbol;
}

export interface LoadError {
  ok: false;
  url: string;
  reason: string;
}

export interface GlbLoaderStats {
  cacheSize: number;
  inflightCount: number;
  /** refCount per resolved URL for entries currently in the cache. */
  refCounts: Record<string, number>;
}

export interface GlbLoader {
  load(relativeUrl: string): Promise<LoadResult | LoadError>;
  dispose(instanceId: symbol): void;
  readonly loading: boolean;
  stats(): GlbLoaderStats;
}

export interface GlbLoaderOptions {
  /** Fetches and parses a GLB. Defaults to GLTFLoader.loadAsync. */
  fetchGltf?: (resolvedUrl: string) => Promise<GLTF>;
  /** Defaults to import.meta.env.VITE_ASSET_BASE_URL ?? ''. */
  baseUrl?: string;
}

interface CacheEntry {
  gltf: GLTF;
  refCount: number;
}

interface InflightEntry {
  promise: Promise<CacheEntry>;
  /** Callers waiting on this fetch; becomes the entry's initial refCount. */
  waiters: number;
}

interface InstanceRecord {
  resolvedUrl: string;
  object3D: Object3D;
  entry: CacheEntry;
}

const ABSOLUTE_URL = /^https?:\/\//i;

export function resolveUrl(baseUrl: string, relativeUrl: string): string {
  if (ABSOLUTE_URL.test(relativeUrl)) return relativeUrl;
  if (baseUrl === '') return relativeUrl;
  return `${baseUrl.replace(/\/+$/, '')}/${relativeUrl.replace(/^\/+/, '')}`;
}

function disposeMaterial(material: Material): void {
  for (const value of Object.values(material)) {
    if (value instanceof Texture) value.dispose();
  }
  material.dispose();
}

function disposeGltf(gltf: GLTF): void {
  gltf.scene.traverse((node) => {
    if (!(node instanceof Mesh)) return;
    (node.geometry as BufferGeometry).dispose();
    const material = node.material as Material | Material[];
    if (Array.isArray(material)) material.forEach(disposeMaterial);
    else disposeMaterial(material);
  });
}

export function createGlbLoader(options: GlbLoaderOptions = {}): GlbLoader {
  const baseUrl =
    options.baseUrl ??
    ((import.meta.env.VITE_ASSET_BASE_URL as string | undefined) || '');
  const fetchGltf =
    options.fetchGltf ??
    ((url: string): Promise<GLTF> => new GLTFLoader().loadAsync(url));

  const cache = new Map<string, CacheEntry>();
  const inflight = new Map<string, InflightEntry>();
  const instances = new Map<symbol, InstanceRecord>();
  let pending = 0;

  function makeInstance(resolvedUrl: string, entry: CacheEntry): LoadResult {
    const object3D = cloneSkinned(entry.gltf.scene);
    const instanceId = Symbol(resolvedUrl);
    instances.set(instanceId, { resolvedUrl, object3D, entry });
    return { ok: true, instance: object3D, instanceId };
  }

  function release(resolvedUrl: string, entry: CacheEntry): void {
    entry.refCount -= 1;
    if (entry.refCount > 0) return;
    disposeGltf(entry.gltf);
    // Only evict if the cache still points at this entry (a newer one may exist).
    if (cache.get(resolvedUrl) === entry) cache.delete(resolvedUrl);
  }

  async function acquire(resolvedUrl: string): Promise<LoadResult> {
    const cached = cache.get(resolvedUrl);
    if (cached) {
      cached.refCount += 1;
      try {
        return makeInstance(resolvedUrl, cached);
      } catch (err) {
        release(resolvedUrl, cached);
        throw err;
      }
    }

    let pendingFetch = inflight.get(resolvedUrl);
    if (!pendingFetch) {
      const record: InflightEntry = {
        waiters: 0,
        promise: Promise.resolve().then(() => fetchGltf(resolvedUrl)).then(
          (gltf) => {
            const entry: CacheEntry = { gltf, refCount: record.waiters };
            cache.set(resolvedUrl, entry);
            inflight.delete(resolvedUrl);
            return entry;
          },
          (err: unknown) => {
            inflight.delete(resolvedUrl);
            throw err;
          },
        ),
      };
      inflight.set(resolvedUrl, record);
      pendingFetch = record;
    }
    // Reserve a reference before awaiting so entry disposal cannot race waiters.
    pendingFetch.waiters += 1;
    const entry = await pendingFetch.promise;
    try {
      return makeInstance(resolvedUrl, entry);
    } catch (err) {
      release(resolvedUrl, entry);
      throw err;
    }
  }

  return {
    async load(relativeUrl) {
      const resolvedUrl = resolveUrl(baseUrl, relativeUrl);
      pending += 1;
      try {
        return await acquire(resolvedUrl);
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        return {
          ok: false,
          url: resolvedUrl,
          reason: reason.length > 0 ? reason : 'Unknown GLB load error',
        };
      } finally {
        pending -= 1;
      }
    },

    dispose(instanceId) {
      const record = instances.get(instanceId);
      if (!record) return;
      instances.delete(instanceId);
      record.object3D.removeFromParent();
      release(record.resolvedUrl, record.entry);
    },

    get loading() {
      return pending > 0;
    },

    stats() {
      const refCounts: Record<string, number> = {};
      for (const [url, entry] of cache) refCounts[url] = entry.refCount;
      return { cacheSize: cache.size, inflightCount: inflight.size, refCounts };
    },
  };
}

export const glbLoader: GlbLoader = createGlbLoader();
