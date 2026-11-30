// @vitest-environment node
// No jsdom/happy-dom is installed, so a tiny fake `document` is used.
import { describe, expect, it } from 'vitest';
import { Scene } from 'three';
import {
  applyPassthroughSettings,
  checkImmersiveArSupport,
  showError,
  type ErrorDocumentLike,
} from './xrBootstrap';
import { addTestSceneLighting } from './testScene/startTestScene';

function fakeDocument() {
  const appended: Array<{ id: string; textContent: string | null }> = [];
  const doc: ErrorDocumentLike = {
    createElement: () => ({ id: '', textContent: null }),
    body: { appendChild: (el) => appended.push(el as never) },
  };
  return { doc, appended };
}

describe('passthrough rendering (Req 2.3)', () => {
  function fakeWorld() {
    const clearCalls: Array<[number, number]> = [];
    const renderer = {
      autoClear: true,
      setClearColor: (c: number, a: number) => void clearCalls.push([c, a]),
    };
    const scene = new Scene();
    return { world: { renderer, scene }, clearCalls, renderer, scene };
  }

  it('sets a transparent clear colour and null scene background', () => {
    const { world, clearCalls, renderer, scene } = fakeWorld();
    applyPassthroughSettings(world);
    expect(clearCalls).toEqual([[0x000000, 0]]);
    expect(scene.background).toBeNull();
    expect(renderer.autoClear).toBe(true);
  });

  it('clears a pre-existing opaque background', () => {
    const { world, scene } = fakeWorld();
    scene.background = {} as never;
    applyPassthroughSettings(world);
    expect(scene.background).toBeNull();
  });

  it('test scene lighting adds no background', () => {
    const { scene } = fakeWorld();
    const remove = addTestSceneLighting(scene);
    expect(scene.background).toBeNull();
    expect(scene.children.length).toBe(2);
    remove();
    expect(scene.children.length).toBe(0);
  });
});

describe('capability check and error element (Req 2.4)', () => {
  it('is unsupported and renders #xr-error when isSessionSupported is false', async () => {
    const nav = { xr: { isSessionSupported: async () => false } };
    expect(await checkImmersiveArSupport(nav)).toBe(false);
    const { doc, appended } = fakeDocument();
    showError('needs Quest', doc);
    expect(appended).toHaveLength(1);
    expect(appended[0]).toEqual({ id: 'xr-error', textContent: 'needs Quest' });
  });

  it('is unsupported when navigator.xr is absent', async () => {
    expect(await checkImmersiveArSupport({})).toBe(false);
  });

  it('is unsupported when isSessionSupported rejects', async () => {
    const nav = { xr: { isSessionSupported: () => Promise.reject(new Error('x')) } };
    expect(await checkImmersiveArSupport(nav)).toBe(false);
  });

  it('is supported when isSessionSupported resolves true', async () => {
    const nav = { xr: { isSessionSupported: async () => true } };
    expect(await checkImmersiveArSupport(nav)).toBe(true);
  });
});
