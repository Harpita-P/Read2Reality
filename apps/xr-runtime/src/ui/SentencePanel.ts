// SentencePanel: the current sentence in large text on a floating, rounded panel, with a progress
// indicator and word highlights.
//
// Three layers, back to front, all coplanar children of the plate:
//   1. the plate canvas (rounded plate, reading-aloud marks, progress dots, status line),
//   2. word highlights: small tinted quads whose opacity is the fade (no canvas work at all),
//   3. the text canvas (the sentence on a transparent background, so highlights sit UNDER the words).
// The two canvases (1792x544, ~4 MB each to upload) are redrawn only when the sentence, the reading
// marks or the status line change, at most 30 times a second. A grab or poke highlight used to redraw
// and re-upload the whole plate about twenty times per grab (fade in, fade out); now it costs a few
// opacity writes, so grabbing a model never hitches the render thread.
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
/** Plate centre above the group origin (the navigation row's centre). */
export const PLATE_CENTER_Y = NAV_BUTTON_HEIGHT / 2 + PLATE_GAP + PLATE_HEIGHT / 2;
const REDRAW_INTERVAL = 1 / 30;
const MAX_DOTS = 12;

const FONT_SIZES = [112, 100, 88, 76, 64];
const PAD_X = 100;
const PAD_TOP = 64;
const PROGRESS_BAND = 104;
const FONT_FAMILY = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
/** Metres per canvas pixel on the plate. */
const M_PER_PX = PLATE_WIDTH / CANVAS_W;
const HIGHLIGHT_TEX_W = 256;
const HIGHLIGHT_TEX_H = 64;
/** Quads sit a hair in front of the plate, text a hair in front of the quads. */
const HIGHLIGHT_Z = 0.0004;
const TEXT_Z = 0.0008;
/** Narration (Read Aloud) quads sit just under the yellow interaction quads. */
const NARRATION_Z = 0.0003;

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
  // Read Aloud word: a more saturated lavender than the reading violet, with an outline.
  narration: [208, 187, 246] as const, // #D0BBF6
  narrationOutline: 'rgba(138, 99, 214, 0.95)',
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
  /**
   * Read Aloud layer: lavender quad under the word being narrated (a span over the sentence text), or
   * none. Quads only: no canvas redraw, so it is safe to call whenever the spoken word changes.
   */
  setNarrationWord(span: TextSpan | undefined): void;
  /**
   * While true the reading-aloud marks (green/red/violet) are left off the plate so the narration
   * highlight reads cleanly; false restores them exactly. Redraws the plate once per change.
   */
  setNarrationActive(active: boolean): void;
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
  const makeCanvas = options.createCanvas ?? defaultCanvasFactory;
  const label = createCanvasLabel(CANVAS_W, CANVAS_H, makeCanvas);
  const textLabel = createCanvasLabel(CANVAS_W, CANVAS_H, makeCanvas);
  /** Measures substrings for the highlight quads; null without a DOM (tests). */
  const measureCtx = makeCanvas(1, 1)?.getContext('2d') ?? null;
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

  plate.renderOrder = 0;

  // Layer 3: the sentence text, transparent background.
  const textMaterial = new MeshBasicMaterial({
    transparent: true,
    depthWrite: false,
    toneMapped: false,
    map: textLabel.texture,
  });
  const textPlane = new Mesh(geometry, textMaterial);
  textPlane.name = 'wonderpages-sentence-text';
  textPlane.position.z = TEXT_Z;
  textPlane.renderOrder = 2;
  textPlane.raycast = () => {}; // decoration: the plate stays the only target
  plate.add(textPlane);
  textPlane.visible = textLabel.texture !== null;

  // Layer 2: highlight quads (pooled), tinted by a shared rounded-rectangle texture.
  const highlightLabel = createCanvasLabel(HIGHLIGHT_TEX_W, HIGHLIGHT_TEX_H, makeCanvas);
  highlightLabel.redraw((ctx, w, h) => {
    const [r, g, b] = COLORS.highlight;
    const inset = 3;
    ctx.beginPath();
    ctx.roundRect(inset, inset, w - 2 * inset, h - 2 * inset, h * 0.23);
    ctx.fillStyle = `rgba(${r}, ${g}, ${b}, 0.55)`;
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(236, 178, 40, 0.95)';
    ctx.stroke();
  });
  const narrationLabel = createCanvasLabel(HIGHLIGHT_TEX_W, HIGHLIGHT_TEX_H, makeCanvas);
  narrationLabel.redraw((ctx, w, h) => {
    const [r, g, b] = COLORS.narration;
    const inset = 3;
    ctx.beginPath();
    ctx.roundRect(inset, inset, w - 2 * inset, h - 2 * inset, h * 0.23);
    ctx.fillStyle = `rgba(${r}, ${g}, ${b}, 0.95)`;
    ctx.fill();
    ctx.lineWidth = 4;
    ctx.strokeStyle = COLORS.narrationOutline;
    ctx.stroke();
  });
  const narrationQuads: Array<{ mesh: Mesh; material: MeshBasicMaterial }> = [];
  const narrationQuad = (i: number): { mesh: Mesh; material: MeshBasicMaterial } => {
    let q = narrationQuads[i];
    if (!q) {
      const material = new MeshBasicMaterial({
        transparent: true,
        depthWrite: false,
        toneMapped: false,
        ...(narrationLabel.texture ? { map: narrationLabel.texture } : { color: 0xd0bbf6 }),
      });
      const mesh = new Mesh(quadGeometry, material);
      mesh.name = 'wonderpages-sentence-narration';
      mesh.position.z = NARRATION_Z;
      mesh.renderOrder = 1;
      mesh.raycast = () => {};
      mesh.visible = false;
      plate.add(mesh);
      q = { mesh, material };
      narrationQuads[i] = q;
    }
    return q;
  };
  const quadGeometry = new PlaneGeometry(1, 1);
  const quads: Array<{ mesh: Mesh; material: MeshBasicMaterial }> = [];
  const quad = (i: number): { mesh: Mesh; material: MeshBasicMaterial } => {
    let q = quads[i];
    if (!q) {
      const material = new MeshBasicMaterial({
        transparent: true,
        depthWrite: false,
        toneMapped: false,
        opacity: 0,
        ...(highlightLabel.texture ? { map: highlightLabel.texture } : { color: 0xffe070 }),
      });
      const mesh = new Mesh(quadGeometry, material);
      mesh.name = 'wonderpages-sentence-highlight';
      mesh.position.z = HIGHLIGHT_Z;
      mesh.renderOrder = 1;
      mesh.raycast = () => {};
      mesh.visible = false;
      plate.add(mesh);
      q = { mesh, material };
      quads[i] = q;
    }
    return q;
  };

  // Group origin = centre of the navigation row; the plate stacks above it.
  const plateY = PLATE_CENTER_Y;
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
  let narrationActive = false;
  let narrationSpan: TextSpan | undefined;
  let sinceDraw = REDRAW_INTERVAL;
  let disposed = false;
  /** Highlight rectangles (plate-local metres) per text span, valid for the current sentence. */
  const rectCache = new Map<string, Array<{ x: number; y: number; w: number; h: number }>>();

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

      // Reading-aloud marks (green/red/violet) under the text and under the highlight quads.
      for (const m of narrationActive ? [] : marks) {
        const [mr, mg, mb] =
          m.status === 'correct' ? COLORS.correct : m.status === 'current' ? COLORS.current : COLORS.incorrect;
        for (const line of lay.lines) {
          const a = Math.max(m.start, line.start);
          const e = Math.min(m.end, line.end);
          if (e <= a) continue;
          const xa = line.x + ctx.measureText(s.text.slice(line.start, a)).width;
          const xb = line.x + ctx.measureText(s.text.slice(line.start, e)).width;
          const padX = lay.fontPx * 0.12;
          const top = line.baseline - lay.lineHeight * 0.46;
          ctx.beginPath();
          ctx.roundRect(xa - padX, top, xb - xa + 2 * padX, lay.lineHeight * 0.92, lay.fontPx * 0.28);
          ctx.fillStyle = `rgba(${mr}, ${mg}, ${mb}, 0.85)`;
          ctx.fill();
        }
      }

      drawProgress(ctx, w, h, s);
      if (status) {
        ctx.font = `600 44px ${FONT_FAMILY}`;
        ctx.fillStyle = COLORS.status;
        ctx.textAlign = 'left';
        ctx.fillText(status, PAD_X, h - 56);
      }
    });
  }

  /** The sentence itself on the transparent text layer. Only when the sentence changes. */
  function drawText(): void {
    if (!sentence) return;
    const s = sentence;
    textLabel.redraw((ctx) => {
      layout ??= computeLayout(ctx, s.text);
      const lay = layout;
      ctx.font = lay.font;
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'left';
      ctx.fillStyle = COLORS.text;
      for (const line of lay.lines) ctx.fillText(s.text.slice(line.start, line.end), line.x, line.baseline + lay.fontPx * 0.04);
    });
  }

  /** Plate-local rectangles (one per text line the span touches) for a span. Cached per sentence. */
  function rectsFor(span: TextSpan): Array<{ x: number; y: number; w: number; h: number }> {
    const key = `${span.start}-${span.end}`;
    const cached = rectCache.get(key);
    if (cached) return cached;
    const rects: Array<{ x: number; y: number; w: number; h: number }> = [];
    if (sentence && layout && measureCtx) {
      const lay = layout;
      const text = sentence.text;
      measureCtx.font = lay.font;
      for (const line of lay.lines) {
        const a = Math.max(span.start, line.start);
        const e = Math.min(span.end, line.end);
        if (e <= a) continue;
        const xa = line.x + measureCtx.measureText(text.slice(line.start, a)).width;
        const xb = line.x + measureCtx.measureText(text.slice(line.start, e)).width;
        const padX = lay.fontPx * 0.12;
        const top = line.baseline - lay.lineHeight * 0.46;
        const wpx = xb - xa + 2 * padX;
        const hpx = lay.lineHeight * 0.92;
        rects.push({
          x: (xa - padX + wpx / 2 - CANVAS_W / 2) * M_PER_PX,
          y: (CANVAS_H / 2 - (top + hpx / 2)) * M_PER_PX,
          w: wpx * M_PER_PX,
          h: hpx * M_PER_PX,
        });
      }
    }
    rectCache.set(key, rects);
    return rects;
  }

  /** Places and fades the highlight quads from the model. No canvas, no texture upload. */
  function syncHighlights(): void {
    let used = 0;
    for (const hl of highlights.visible()) {
      for (const r of rectsFor(hl)) {
        const q = quad(used++);
        q.mesh.position.set(r.x, r.y, HIGHLIGHT_Z);
        q.mesh.scale.set(r.w, r.h, 1);
        q.material.opacity = hl.alpha;
        q.mesh.visible = true;
      }
    }
    for (let i = used; i < quads.length; i++) quads[i]!.mesh.visible = false;
  }

  function syncNarration(): void {
    let used = 0;
    if (narrationSpan && narrationActive) {
      for (const r of rectsFor(narrationSpan)) {
        const q = narrationQuad(used++);
        q.mesh.position.set(r.x, r.y, NARRATION_Z);
        q.mesh.scale.set(r.w, r.h, 1);
        q.mesh.visible = true;
      }
    }
    for (let i = used; i < narrationQuads.length; i++) narrationQuads[i]!.mesh.visible = false;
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
      narrationSpan = undefined;
      narrationActive = false;
      highlights.reset();
      rectCache.clear();
      plate.visible = next !== undefined;
      if (next) {
        drawText(); // computes the layout first
        draw();
      }
      syncHighlights();
      syncNarration();
    },
    highlight(span, source, key) {
      highlights.highlight(span, source, key);
      syncHighlights(); // reduced motion lights it at once; otherwise update() fades it in
    },
    clearHighlight(source, key) {
      highlights.clear(source, key);
      syncHighlights();
    },
    setReadingMarks(next) {
      const key = next.map((m) => `${m.start}-${m.end}-${m.status}`).join(',');
      if (key === marksKey) return;
      marksKey = key;
      marks = next.map((m) => ({ start: m.start, end: m.end, status: m.status }));
      dirty = true;
    },
    setNarrationWord(span) {
      if (span?.start === narrationSpan?.start && span?.end === narrationSpan?.end) return;
      narrationSpan = span ? { start: span.start, end: span.end } : undefined;
      syncNarration();
    },
    setNarrationActive(active) {
      if (active === narrationActive) return;
      narrationActive = active;
      if (!active) narrationSpan = undefined;
      dirty = true; // marks leave or return on the plate: one redraw
      syncNarration();
    },
    setStatus(text) {
      if (text === status) return;
      status = text;
      dirty = true;
    },
    update(dt) {
      if (disposed || !sentence) return;
      if (highlights.update(Math.max(0, dt))) syncHighlights(); // opacity only: never a redraw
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
      textMaterial.dispose();
      textLabel.dispose();
      for (const q of quads) q.material.dispose();
      for (const q of narrationQuads) q.material.dispose();
      narrationLabel.dispose();
      quadGeometry.dispose();
      highlightLabel.dispose();
    },
  };
}
