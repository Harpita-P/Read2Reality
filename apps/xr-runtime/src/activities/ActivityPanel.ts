// ActivityPanel: the question plate and the button row of the vocabulary activities.
//
// It reuses the SentencePanel's group, so it sits at the same place, tilts toward the child's eyes
// and moves with the stage. The plate has the same look as the sentence plate: a header line
// ("Activity N of M"), the question, an optional second line, and one feedback line. The row sits
// where the Read & Explore navigation row is (the runner hides that row while this one is shown).
// The reading-complete and page-complete screens are the same plate with different content and
// buttons.
import { wrapText } from '@wonderpages/xr-behaviors';
import { Mesh, MeshBasicMaterial, PlaneGeometry } from 'three';
import type { StageMotion } from '../stage/StageMotion';
import type { StageRoot, StageWorld } from '../stage/StageRoot';
import { onInteraction } from '../systems/InteractionSystem';
import { createCanvasLabel, defaultCanvasFactory, type CanvasFactory } from '../ui/canvasLabel';
import type { PillOptions } from '../ui/glyphs';
import { NAV_BUTTON_HEIGHT, NAV_GAP } from '../ui/NavControls';
import { createPillButton, type PillButton } from '../ui/PillButton';
import { PLATE_HEIGHT, PLATE_WIDTH, type SentencePanel } from '../ui/SentencePanel';
import { popTween } from './effects';
import type { FeedbackTone } from './types';

export const ACTIVITY_BUTTON_PREFIX = 'wp-act:';
/** Local y of the second row, for controller accessories such as the Listen button. */
export const ACCESSORY_ROW_Y = -(NAV_BUTTON_HEIGHT + 0.03);

const CANVAS_W = 1792;
const CANVAS_H = 544;
const PAD_X = 110;
const FONT_FAMILY = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
const TITLE_SIZES = [104, 92, 80, 68, 58];
const REDRAW_INTERVAL = 1 / 30;

const COLORS = {
  plate: 'rgba(255, 251, 243, 0.97)',
  border: 'rgba(222, 208, 182, 0.9)',
  title: '#2f3a56',
  subtitle: '#5d6a88',
  header: '#7a86a3',
  positive: '#2f8f5b',
  gentle: '#b8741a',
  neutral: '#5d6a88',
};

export interface PanelContent {
  /** Small line at the top, e.g. "Activity 2 of 4". */
  header?: string;
  title: string;
  subtitle?: string;
}

export interface RowButtonSpec {
  /** Short id; the pressed button is reported to `onAction` as this id. */
  id: string;
  face: PillOptions;
  width: number;
}

export interface ActivityPanelOptions {
  world: StageWorld;
  panel: Pick<SentencePanel, 'group' | 'mount'>;
  motion?: Pick<StageMotion, 'play'>;
  onAction(id: string): void;
  createCanvas?: CanvasFactory;
}

export interface ActivityPanel {
  readonly mount: Pick<StageRoot, 'childOptions' | 'attachChild'>;
  readonly visible: boolean;
  setContent(content: PanelContent): void;
  setFeedback(text: string | undefined, tone?: FeedbackTone): void;
  /** Shows exactly these buttons, centred, and hides every other row button. */
  setRow(specs: readonly RowButtonSpec[]): void;
  /** A soft scale pop of the plate. */
  celebrate(): void;
  /** Hides the plate and the row (the buttons also stop being touchable). */
  hide(): void;
  update(deltaSeconds: number): void;
  dispose(): void;
}

const faceKey = (f: PillOptions): string => `${f.text}|${f.glyph}|${f.glyphSide}|${f.fill}|${f.alpha ?? 1}`;

export function createActivityPanel(options: ActivityPanelOptions): ActivityPanel {
  const label = createCanvasLabel(CANVAS_W, CANVAS_H, options.createCanvas ?? defaultCanvasFactory);
  const geometry = new PlaneGeometry(PLATE_WIDTH, PLATE_HEIGHT);
  const material = new MeshBasicMaterial({
    transparent: true,
    depthWrite: false,
    toneMapped: false,
    ...(label.texture ? { map: label.texture } : { color: 0xfffbf3, opacity: 0.95 }),
  });
  const plate = new Mesh(geometry, material);
  plate.name = 'wonderpages-activity-plate';
  plate.visible = false;
  // Same spot as the sentence plate (above the navigation row), a hair in front of it.
  plate.position.set(0, NAV_BUTTON_HEIGHT / 2 + 0.03 + PLATE_HEIGHT / 2, 0.002);
  options.panel.group.add(plate);

  let content: PanelContent | undefined;
  let feedback: { text: string; tone: FeedbackTone } | undefined;
  let dirty = false;
  let sinceDraw = REDRAW_INTERVAL;
  let disposed = false;

  function draw(): void {
    dirty = false;
    sinceDraw = 0;
    const c = content;
    if (!c) return;
    label.redraw((ctx, w, h) => {
      ctx.fillStyle = COLORS.plate;
      ctx.strokeStyle = COLORS.border;
      ctx.lineWidth = 6;
      ctx.beginPath();
      ctx.roundRect(8, 8, w - 16, h - 16, 72);
      ctx.fill();
      ctx.stroke();
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'center';

      if (c.header) {
        ctx.font = `700 46px ${FONT_FAMILY}`;
        ctx.fillStyle = COLORS.header;
        ctx.fillText(c.header, w / 2, 70);
      }
      const top = c.header ? 112 : 56;
      const bottom = feedback ? h - 120 : h - 60;
      const maxWidth = w - 2 * PAD_X;

      // Optional second line, smaller; it takes the space it needs from the title area.
      let subLines: string[] = [];
      const subSize = 54;
      if (c.subtitle) {
        ctx.font = `600 ${subSize}px ${FONT_FAMILY}`;
        subLines = wrapText(c.subtitle, maxWidth, (s) => ctx.measureText(s).width)
          .slice(0, 2)
          .map((sp) => c.subtitle!.slice(sp.start, sp.end));
      }
      const subHeight = subLines.length * Math.round(subSize * 1.25);
      const areaHeight = Math.max(80, bottom - top - subHeight - (subLines.length ? 14 : 0));

      let lines: string[] = [];
      let fontPx = TITLE_SIZES[TITLE_SIZES.length - 1]!;
      for (const size of TITLE_SIZES) {
        ctx.font = `700 ${size}px ${FONT_FAMILY}`;
        const spans = wrapText(c.title, maxWidth, (s) => ctx.measureText(s).width);
        lines = spans.map((sp) => c.title.slice(sp.start, sp.end));
        fontPx = size;
        if (lines.length * Math.round(size * 1.25) <= areaHeight) break;
      }
      const lineHeight = Math.round(fontPx * 1.25);
      const blockHeight = lines.length * lineHeight + (subLines.length ? 14 + subHeight : 0);
      let y = top + (bottom - top - blockHeight) / 2 + lineHeight / 2;
      ctx.font = `700 ${fontPx}px ${FONT_FAMILY}`;
      ctx.fillStyle = COLORS.title;
      for (const line of lines) {
        ctx.fillText(line, w / 2, y);
        y += lineHeight;
      }
      if (subLines.length) {
        y += 14 - lineHeight / 2 + Math.round(subSize * 1.25) / 2;
        ctx.font = `600 ${subSize}px ${FONT_FAMILY}`;
        ctx.fillStyle = COLORS.subtitle;
        for (const line of subLines) {
          ctx.fillText(line, w / 2, y);
          y += Math.round(subSize * 1.25);
        }
      }
      if (feedback) {
        ctx.font = `700 56px ${FONT_FAMILY}`;
        ctx.fillStyle = COLORS[feedback.tone];
        ctx.fillText(feedback.text, w / 2, h - 66, maxWidth);
      }
    });
  }

  // --- Row buttons -----------------------------------------------------------------------------
  const buttons = new Map<string, { button: PillButton; width: number; face: string }>();
  let rowIds: string[] = [];

  const offPoke = onInteraction((e) => {
    if (e.type !== 'poke' || !e.entityId.startsWith(ACTIVITY_BUTTON_PREFIX)) return;
    const id = e.entityId.slice(ACTIVITY_BUTTON_PREFIX.length);
    if (rowIds.includes(id) && plate.visible) options.onAction(id);
  });

  return {
    mount: options.panel.mount,
    get visible() {
      return plate.visible;
    },
    setContent(next) {
      content = next;
      plate.visible = true;
      dirty = true;
      draw();
    },
    setFeedback(text, tone = 'neutral') {
      const next = text === undefined ? undefined : { text, tone };
      if (feedback?.text === next?.text && feedback?.tone === next?.tone) return;
      feedback = next;
      dirty = true;
    },
    setRow(specs) {
      const gap = NAV_GAP;
      const total = specs.reduce((n, s) => n + s.width, 0) + gap * Math.max(0, specs.length - 1);
      let x = -total / 2;
      const next = new Set(specs.map((s) => s.id));
      for (const [id, b] of buttons) if (!next.has(id)) b.button.setVisible(false);
      for (const spec of specs) {
        let entry = buttons.get(spec.id);
        if (!entry) {
          const button = createPillButton({
            world: options.world,
            mount: options.panel.mount,
            id: `${ACTIVITY_BUTTON_PREFIX}${spec.id}`,
            widthMeters: spec.width,
            heightMeters: NAV_BUTTON_HEIGHT,
            face: spec.face,
            createCanvas: options.createCanvas,
          });
          entry = { button, width: spec.width, face: faceKey(spec.face) };
          buttons.set(spec.id, entry);
        } else if (entry.face !== faceKey(spec.face)) {
          entry.face = faceKey(spec.face);
          entry.button.setFace(spec.face);
        }
        entry.button.mesh.position.set(x + spec.width / 2, 0, 0.004);
        entry.button.setVisible(true);
        x += spec.width + gap;
      }
      rowIds = specs.map((s) => s.id);
    },
    celebrate() {
      void options.motion?.play(plate, popTween(plate));
    },
    hide() {
      plate.visible = false;
      rowIds = [];
      for (const b of buttons.values()) b.button.setVisible(false);
    },
    update(dt) {
      if (disposed || !plate.visible) return;
      sinceDraw += Math.max(0, dt);
      if (dirty && sinceDraw >= REDRAW_INTERVAL) draw();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      offPoke();
      for (const b of buttons.values()) b.button.dispose();
      buttons.clear();
      plate.removeFromParent();
      geometry.dispose();
      material.dispose();
      label.dispose();
    },
  };
}
