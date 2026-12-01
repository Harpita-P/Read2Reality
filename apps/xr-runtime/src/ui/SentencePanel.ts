// SentencePanel: the current sentence in large text on a floating, rounded panel, with a progress
// indicator and word highlights. Rendered into one CanvasTexture (the same technology as the status
// panel and the kitten challenge label); the canvas is redrawn only when the sentence changes or a
// highlight is fading, at most 30 times a second.
//
// Placement is derived from the comfort zone and stage pose, not from any page: the panel sits on
// the far edge of the zone (`zone.minZ`), its navigation row just below the zone's ceiling and the
// text plate above that, so it stays behind and above the models and clear of the book on the
// table. The whole group is tilted about the x axis so its face points at the child's eyes.
// It is a child of the stage root, so a recenter moves it with the stage.
import {
  createHighlightModel,
  wrapText,
  type ComfortZone,
  type HighlightModel,
  type HighlightSource,
  type TextSpan,
} from '@wonderpages/xr-behaviors';
import { Group, Mesh, MeshBasicMaterial, PlaneGeometry, type Object3D } from 'three';
import type { Entity } from '@iwsdk/core';
import type { StageRoot, StageWorld } from '../stage/StageRoot';
import { createCanvasLabel, defaultCanvasFactory, type CanvasFactory } from './canvasLabel';
import { NAV_BUTTON_HEIGHT } from './NavControls';

export const PLATE_WIDTH = 0.9;
const CANVAS_W = 1792;
const CANVAS_H = 544;
export const PLATE_HEIGHT = (PLATE_WIDTH * CANVAS_H) / CANVAS_W;
/** Space between the navigation row and the plate. */
const PLATE_GAP = 0.03;
const REDRAW_INTERVAL = 1 / 30;
const MAX_DOTS = 12;

const FONT_SIZES = [112, 100, 88, 76, 64];
const PAD_X = 100;
const PAD_TOP = 64;
const PROGRESS_BAND = 104;
const FONT_FAMILY = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';

const COLORS = {
  plate: 'rgba(255, 251, 243, 0.97)',
  border: 'rgba(222, 208, 182, 0.9)',
  text: '#2f3a56',
  highlight: [255, 224, 112] as const,
  dotCurrent: '#f2a04e',
  dotPast: '#9db8e8',
  dotFuture: '#d8dfec',
  correct: [150, 214, 160] as const,
  incorrect: [244, 160, 160] as const,
  current: [228, 217, 250] as const, // #E4D9FA
  status: '#5d6a88',
};

export interface PanelSentence {
  text: string;
  /** Zero-based index of the sentence. */
  index: number;
  count: number;
}

/** One word of the reading-aloud layer; ranges are over the sentence text. */
export interface ReadingMark extends TextSpan {
  /** 'current' is the word the child should read next (soft violet). */
  status: 'correct' | 'incorrect' | 'current';
}

export interface SentencePanelOptions {
  world: StageWorld;
  stageRoot: Pick<StageRoot, 'childOptions' | 'attachChild'>;
  zone: ComfortZone;
  /** Stage-local height of the child's eyes (surface height plus head-to-surface distance). */
  eyeHeight: number;
  /** Height of the navigation row's centre inside the panel group; the group origin is that centre. */
  navRowHeight: number;
  reducedMotion?: boolean;
  createCanvas?: CanvasFactory;
}

export interface SentencePanel {
  /** Holds the plate and, as children, the navigation buttons. Child of the stage root. */
  readonly group: Group;
  readonly entity: Entity;
  /** Mount for children that should tilt with the panel (they become ECS children of it). */
  readonly mount: Pick<StageRoot, 'childOptions' | 'attachChild'>;
  readonly plate: Mesh;
  readonly highlights: HighlightModel;
  /** Shows a sentence (or hides the plate with undefined) and clears highlights. */
  setSentence(sentence: PanelSentence | undefined): void;
  /** Reusable by reading aloud (Spec 6): `source: 'speech'`. Ranges are over the sentence text. */
  highlight(span: TextSpan, source: HighlightSource, key?: string): void;
  clearHighlight(source: HighlightSource, key?: string): void;
  /**
   * Reading-aloud layer (Spec 6): soft violet (current), green and red word backgrounds under the text. Independent of
   * the yellow interaction highlights, which draw on top, translucent with an outline.
   */
  setReadingMarks(marks: readonly ReadingMark[]): void;
  /** A small neutral status line at the bottom-left of the plate; undefined clears it. */
  setStatus(text?: string): void;
  update(deltaSeconds: number): void;
  dispose(): void;
}

interface Line extends TextSpan {
  x: number;
  baseline: number;
}

interface Layout {
  font: string;
  fontPx: number;
  lineHeight: number;
  lines: Line[];
}

export function createSentencePanel(options: SentencePanelOptions): SentencePanel {
  const { zone } = options;
  const label = createCanvasLabel(CANVAS_W, CANVAS_H, options.createCanvas ?? defaultCanvasFactory);
  const highlights = createHighlightModel({
    reducedMotion: options.reducedMotion,
    releaseDelaySeconds: { interaction: 0.6, speech: 0 },
  });

  const geometry = new PlaneGeometry(PLATE_WIDTH, PLATE_HEIGHT);
  const material = new MeshBasicMaterial({
    transparent: true,
    depthWrite: false,
    toneMapped: false,
    ...(label.texture ? { map: label.texture } : { color: 0xfffbf3, opacity: 0.95 }),
  });
  const plate = new Mesh(geometry, material);
  plate.name = 'wonderpages-sentence-plate';
  plate.visible = false;

  // Group origin = centre of the navigation row; the plate stacks above it.
  const plateY = NAV_BUTTON_HEIGHT / 2 + PLATE_GAP + PLATE_HEIGHT / 2;
  plate.position.set(0, plateY, 0);
  const group = new Group();
  group.name = 'wonderpages-sentence-panel';
  group.add(plate);
  const originY = options.navRowHeight;
  const originZ = zone.minZ;
  group.position.set((zone.minX + zone.maxX) / 2, originY, originZ);
  // Tilt so the plate's normal points at the eyes: positive angle leans the top back (faces down).
  group.rotation.x = Math.atan2(originY + plateY - options.eyeHeight, -originZ);
  // The group is an ECS entity so child entities (the nav buttons) can be parented to it.
  const entity = options.world.createTransformEntity(group, options.stageRoot.childOptions());
  if (!group.parent) options.stageRoot.attachChild(group);
  const mount = { childOptions: () => ({ parent: entity }), attachChild: (o: Object3D) => void group.add(o) };

  let sentence: PanelSentence | undefined;
  let layout: Layout | undefined;
  let dirty = false;
  let marks: readonly ReadingMark[] = [];
  let marksKey = '';
  let status: string | undefined;
  let sinceDraw = REDRAW_INTERVAL;
  let disposed = false;

  function computeLayout(ctx: CanvasRenderingContext2D, text: string): Layout {
    const maxWidth = CANVAS_W - 2 * PAD_X;
    const areaHeight = CANVAS_H - PAD_TOP - PROGRESS_BAND;
    let chosen: Layout | undefined;
    for (const fontPx of FONT_SIZES) {
      const font = `700 ${fontPx}px ${FONT_FAMILY}`;
      ctx.font = font;
      const spans = wrapText(text, maxWidth, (s) => ctx.measureText(s).width);
      const lineHeight = Math.round(fontPx * 1.3);
      const fits = spans.length * lineHeight <= areaHeight;
      const top = PAD_TOP + (areaHeight - spans.length * lineHeight) / 2;
      chosen = {
        font,
        fontPx,
        lineHeight,
        lines: spans.map((s, i) => ({
          ...s,
          x: (CANVAS_W - ctx.measureText(text.slice(s.start, s.end)).width) / 2,
          baseline: top + i * lineHeight + lineHeight / 2,
        })),
      };
      if (fits) break;
    }
    return chosen ?? { font: `700 64px ${FONT_FAMILY}`, fontPx: 64, lineHeight: 83, lines: [] };
  }

  function draw(): void {
    dirty = false;
    sinceDraw = 0;
    if (!sentence) return;
    const s = sentence;
    label.redraw((ctx, w, h) => {
      // Plate.
      ctx.fillStyle = COLORS.plate;
      ctx.strokeStyle = COLORS.border;
      ctx.lineWidth = 6;
      ctx.beginPath();
      ctx.roundRect(8, 8, w - 16, h - 16, 72);
      ctx.fill();
      ctx.stroke();

      layout ??= computeLayout(ctx, s.text);
      const lay = layout;
      ctx.font = lay.font;
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'left';

      // Layers under the text: reading marks (green/red), then interaction highlights (yellow,
      // translucent with an outline so the reading colour stays visible beneath).
      const band = (start: number, end: number, fill: string, stroke?: string): void => {
        for (const line of lay.lines) {
          const a = Math.max(start, line.start);
          const e = Math.min(end, line.end);
          if (e <= a) continue;
          const xa = line.x + ctx.measureText(s.text.slice(line.start, a)).width;
          const xb = line.x + ctx.measureText(s.text.slice(line.start, e)).width;
          const padX = lay.fontPx * 0.12;
          const top = line.baseline - lay.lineHeight * 0.46;
          ctx.beginPath();
          ctx.roundRect(xa - padX, top, xb - xa + 2 * padX, lay.lineHeight * 0.92, lay.fontPx * 0.28);
          ctx.fillStyle = fill;
          ctx.fill();
          if (stroke) {
            ctx.strokeStyle = stroke;
            ctx.lineWidth = 6;
            ctx.stroke();
          }
        }
      };
      for (const m of marks) {
        const [mr, mg, mb] =
          m.status === 'correct' ? COLORS.correct : m.status === 'current' ? COLORS.current : COLORS.incorrect;
        band(m.start, m.end, `rgba(${mr}, ${mg}, ${mb}, 0.85)`);
      }
      const [r, g, b] = COLORS.highlight;
      for (const hl of highlights.visible()) {
        band(
          hl.start,
          hl.end,
          `rgba(${r}, ${g}, ${b}, ${(0.55 * hl.alpha).toFixed(3)})`,
          `rgba(236, 178, 40, ${(0.95 * hl.alpha).toFixed(3)})`,
        );
      }

      ctx.fillStyle = COLORS.text;
      for (const line of lay.lines) ctx.fillText(s.text.slice(line.start, line.end), line.x, line.baseline + lay.fontPx * 0.04);

      drawProgress(ctx, w, h, s);
      if (status) {
        ctx.font = `600 44px ${FONT_FAMILY}`;
        ctx.fillStyle = COLORS.status;
        ctx.textAlign = 'left';
        ctx.fillText(status, PAD_X, h - 56);
      }
    });
  }

  function drawProgress(ctx: CanvasRenderingContext2D, w: number, h: number, s: PanelSentence): void {
    const y = h - 56;
    if (s.count <= MAX_DOTS) {
      const pitch = 44;
      const x0 = w / 2 - ((s.count - 1) * pitch) / 2;
      for (let i = 0; i < s.count; i++) {
        ctx.fillStyle = i === s.index ? COLORS.dotCurrent : i < s.index ? COLORS.dotPast : COLORS.dotFuture;
        ctx.beginPath();
        ctx.arc(x0 + i * pitch, y, i === s.index ? 15 : 11, 0, Math.PI * 2);
        ctx.fill();
      }
    } else {
      ctx.font = `600 44px ${FONT_FAMILY}`;
      ctx.fillStyle = '#7a86a3';
      ctx.textAlign = 'center';
      ctx.fillText(`${s.index + 1} / ${s.count}`, w / 2, y);
      ctx.textAlign = 'left';
    }
  }

  return {
    group,
    entity,
    mount,
    plate,
    highlights,
    setSentence(next) {
      sentence = next;
      layout = undefined;
      marks = [];
      marksKey = '';
      status = undefined;
      highlights.reset();
      plate.visible = next !== undefined;
      if (next) draw();
    },
    highlight(span, source, key) {
      highlights.highlight(span, source, key);
      dirty = true;
    },
    clearHighlight(source, key) {
      highlights.clear(source, key);
    },
    setReadingMarks(next) {
      const key = next.map((m) => `${m.start}-${m.end}-${m.status}`).join(',');
      if (key === marksKey) return;
      marksKey = key;
      marks = next.map((m) => ({ start: m.start, end: m.end, status: m.status }));
      dirty = true;
    },
    setStatus(text) {
      if (text === status) return;
      status = text;
      dirty = true;
    },
    update(dt) {
      if (disposed || !sentence) return;
      if (highlights.update(Math.max(0, dt))) dirty = true;
      sinceDraw += Math.max(0, dt);
      if (dirty && sinceDraw >= REDRAW_INTERVAL) draw();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      try {
        entity.destroy();
      } catch (err) {
        console.warn('[WonderPages] panel destroy failed:', err instanceof Error ? err.message : String(err));
      }
      group.removeFromParent();
      geometry.dispose();
      material.dispose();
      label.dispose();
    },
  };
}
