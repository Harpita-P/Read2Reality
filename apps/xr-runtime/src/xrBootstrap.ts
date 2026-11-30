/**
 * Side-effect-free bootstrap helpers extracted from index.ts so they can be
 * unit tested (index.ts runs top-level await on import).
 */

export interface XrNavigatorLike {
  xr?: { isSessionSupported(mode: string): Promise<boolean> };
}

export interface ErrorDocumentLike {
  createElement(tag: string): { id: string; textContent: string | null };
  body: { appendChild(el: unknown): unknown };
}

export interface PassthroughWorldLike {
  renderer: { setClearColor(color: number, alpha: number): void };
  scene: { background: unknown };
}

/** True only when the browser reports support for `immersive-ar`. */
export async function checkImmersiveArSupport(nav: XrNavigatorLike): Promise<boolean> {
  const supported = await nav.xr?.isSessionSupported('immersive-ar').catch(() => false);
  return supported === true;
}

export function showError(message: string, doc: ErrorDocumentLike): void {
  const errorEl = doc.createElement('div');
  errorEl.id = 'xr-error';
  errorEl.textContent = message;
  doc.body.appendChild(errorEl);
}

/**
 * Requirement 2.3: transparent background. IWSDK already creates the renderer
 * with `alpha: true`; autoClear stays at three's default (true) so each frame
 * is cleared to alpha 0.
 */
export function applyPassthroughSettings(world: PassthroughWorldLike): void {
  world.renderer.setClearColor(0x000000, 0);
  world.scene.background = null;
}
