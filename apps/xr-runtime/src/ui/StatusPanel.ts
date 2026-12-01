// StatusPanel: the only status text a child can see in the headset.
//
// Two states, both gentle: soft pulsing dots while a sentence loads, and a short neutral message
// (never an error code, never technical wording). Technical details go to the console and the DOM
// error element outside the headset. The panel sits in stage-local space facing +z, i.e. toward
// the child, above the content, so it needs no billboarding.
import { Mesh, MeshBasicMaterial, PlaneGeometry } from 'three';
import type { LoadingIndicator } from '../director/SceneDirector';
import type { StageRoot } from '../stage/StageRoot';
import { createCanvasLabel, defaultCanvasFactory, type CanvasFactory } from './canvasLabel';

/** Shown when a page is not available. */
export const NEUTRAL_READY_MESSAGE = "Let's get ready!";
/** Shown when part of a sentence could not be shown. */
export const NEUTRAL_CONTINUE_MESSAGE = "Let's keep going!";

const PANEL_WIDTH = 0.4;
const PANEL_HEIGHT = 0.1;
const DOT_COUNT = 3;
/** Dots are redrawn at about this rate while loading; enough for a soft pulse, cheap for the GPU. */
const DOT_REDRAW_SECONDS = 1 / 10;
const DOT_CYCLE_SECONDS = 1.2;

export type StatusView = 'hidden' | 'loading' | 'message';

export interface StatusPanel extends LoadingIndicator {
  readonly mesh: Mesh;
  /** What is currently shown: a message wins over loading dots. */
  readonly view: StatusView;
  readonly message: string | undefined;
  showMessage(text: string): void;
  clearMessage(): void;
  /** Advances the dot animation. `deltaSeconds` is the frame delta. */
  update(deltaSeconds: number): void;
  dispose(): void;
}

export interface StatusPanelOptions {
  stageRoot: Pick<StageRoot, 'attachChild'>;
  /** Stage-local centre of the panel. */
  position: { x: number; y: number; z: number };
  /** Static dots instead of a pulse. */
  reducedMotion?: boolean;
  createCanvas?: CanvasFactory;
}

export function createStatusPanel(options: StatusPanelOptions): StatusPanel {
  const label = createCanvasLabel(512, 128, options.createCanvas ?? defaultCanvasFactory);
  const material = new MeshBasicMaterial({
    map: label.texture ?? null,
    transparent: true,
    depthWrite: false,
    toneMapped: false,
    // Without a canvas (tests) the panel is a plain translucent plate.
    ...(label.texture ? {} : { color: 0x20304c, opacity: 0.8 }),
  });
  const mesh = new Mesh(new PlaneGeometry(PANEL_WIDTH, PANEL_HEIGHT), material);
  mesh.name = 'wonderpages-status-panel';
  mesh.position.set(options.position.x, options.position.y, options.position.z);
  mesh.visible = false;
  options.stageRoot.attachChild(mesh);

  const reducedMotion = options.reducedMotion ?? false;
  let loading = false;
  let message: string | undefined;
  let elapsed = 0;
  let sinceRedraw = DOT_REDRAW_SECONDS;
  let disposed = false;

  const currentView = (): StatusView => (message !== undefined ? 'message' : loading ? 'loading' : 'hidden');

  function plate(ctx: CanvasRenderingContext2D, w: number, h: number): void {
    ctx.fillStyle = 'rgba(12, 18, 36, 0.78)';
    ctx.beginPath();
    ctx.roundRect(4, 4, w - 8, h - 8, 48);
    ctx.fill();
  }

  function drawMessage(text: string): void {
    label.redraw((ctx, w, h) => {
      plate(ctx, w, h);
      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      let size = 56;
      do {
        ctx.font = `bold ${size}px system-ui, sans-serif`;
        size -= 4;
      } while (ctx.measureText(text).width > w - 60 && size > 24);
      ctx.fillText(text, w / 2, h / 2 + 3);
    });
  }

  function drawDots(): void {
    label.redraw((ctx, w, h) => {
      plate(ctx, w, h);
      for (let i = 0; i < DOT_COUNT; i++) {
        // Each dot swells in turn; reduced motion keeps all dots at one steady size.
        const phase = reducedMotion ? 0.5 : 0.5 + 0.5 * Math.sin((elapsed / DOT_CYCLE_SECONDS) * Math.PI * 2 - i * 1.1);
        ctx.globalAlpha = 0.45 + 0.55 * phase;
        ctx.fillStyle = '#ffe9a8';
        ctx.beginPath();
        ctx.arc(w / 2 + (i - 1) * 84, h / 2, 14 + 8 * phase, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
    });
  }

  function refresh(): void {
    if (disposed) return;
    const view = currentView();
    mesh.visible = view !== 'hidden';
    if (view === 'message' && message !== undefined) drawMessage(message);
    else if (view === 'loading') {
      sinceRedraw = 0;
      drawDots();
    }
  }

  return {
    mesh,
    get view() {
      return currentView();
    },
    get message() {
      return message;
    },
    show() {
      loading = true;
      refresh();
    },
    hide() {
      loading = false;
      refresh();
    },
    showMessage(text) {
      message = text;
      refresh();
    },
    clearMessage() {
      message = undefined;
      refresh();
    },
    update(deltaSeconds) {
      if (disposed || currentView() !== 'loading' || reducedMotion) return;
      elapsed += Math.max(0, deltaSeconds);
      sinceRedraw += Math.max(0, deltaSeconds);
      if (sinceRedraw >= DOT_REDRAW_SECONDS) {
        sinceRedraw = 0;
        drawDots();
      }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      mesh.removeFromParent();
      mesh.geometry.dispose();
      material.dispose();
      label.dispose();
    },
  };
}
