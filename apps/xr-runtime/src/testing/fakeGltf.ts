import {
  BoxGeometry,
  Group,
  Mesh,
  MeshStandardMaterial,
  Texture,
} from 'three';
import type { GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';

export interface FakeGltf {
  gltf: GLTF;
  geometry: BoxGeometry;
  material: MeshStandardMaterial;
  texture: Texture;
}

/** Builds a minimal GLTF from real three objects: one Mesh (Box + Standard material + map texture). */
export function makeFakeGltf(): FakeGltf {
  const geometry = new BoxGeometry(1, 1, 1);
  const texture = new Texture();
  const material = new MeshStandardMaterial({ map: texture });
  const scene = new Group();
  scene.add(new Mesh(geometry, material));
  return { gltf: { scene } as unknown as GLTF, geometry, material, texture };
}

export interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

export function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}
