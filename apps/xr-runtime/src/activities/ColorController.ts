// ColorController: Color & Paint. The planned entity appears in a neutral light material; the child
// pokes a paint blob on a painter's palette, then touches the model with the brush to paint it.
//
// Palette (PaintPalette.ts): a procedural artist-palette board below the panel's button row, one
// glossy paint blob per option in the compiled option order, no text. The selected blob lifts,
// gets a white ring and pulses. Each blob is a poke entity.
//
// Paintbrush: IWSDK keeps an index-fingertip space per hand (`world.playerSpaceEntities
// .indexTipSpaces.{left,right}`, objects that follow the tracked fingertip). When a blob is poked,
// the hand whose tip is nearest the blob is picked and a small procedural brush (wooden handle,
// metal ferrule, bristle tip in the selected colour) is parented to that tip. Non-raycastable, so
// it never blocks pokes. If the tip spaces are not available only the selected-blob highlight
// shows. The brush goes away when no colour is selected, on a correct answer and on dispose.
//
// Painting: poking the model with a colour selected sweeps the neutral clones to that colour
// (about 450 ms) with a small burst of paint droplets and a ripple at the brush tip. Correct: a
// short pause, then the original textures fade in (ColorMaterials.reveal), a green glow on the
// restored model, positive message, complete. Incorrect: a gentle message, the model fades back to
// neutral, the selection is cleared and the palette stays. All colours, the question and the
// entity come from the compiled activity.
import { PALETTE_HEX, type PaletteColor } from '@wonderpages/xr-behaviors';
import { Vector3, type Object3D } from 'three';
import { createColorMaterials, type ColorMaterials } from './ColorMaterials';
import { popTween } from './effects';
import {
  BLOB_ID_PREFIX,
  createPaintBrush,
  createPaintBurst,
  createPaintPalette,
  type PaintBrush,
  type PaintBurst,
  type PaintPalette,
} from './PaintPalette';
import type { LoadedActivityEntities } from './ActivityScene';
import type { ActivityContext, ActivityController } from './types';

const TINT_MS = 450;
const PAUSE_MS = 450;
const REVEAL_MS = 750;
const WRONG_HOLD_MS = 1000;
const NEUTRAL_MS = 500;
/** Palette centre below the accessory row (panel frame, metres). */
const PALETTE_DROP = 0.08;
const MAX_TIP_DISTANCE = 0.25;

const titleCase = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

type TipSpaces = Partial<Record<'left' | 'right', { object3D?: Object3D }>>;

function fingertipSpaces(ctx: ActivityContext): TipSpaces | undefined {
  const w = ctx.world as unknown as { playerSpaceEntities?: { indexTipSpaces?: TipSpaces } };
  return w.playerSpaceEntities?.indexTipSpaces;
}

export function createColorController(): ActivityController {
  let disposed = false;
  let entities: LoadedActivityEntities | undefined;
  let palette: PaintPalette | undefined;
  let brush: PaintBrush | undefined;
  let burst: PaintBurst | undefined;
  const materials: ColorMaterials[] = [];
  const timers: Array<ReturnType<typeof setTimeout>> = [];
  const cleanups: Array<() => void> = [];

  const controller: ActivityController = {
    async start(ctx) {
      const a = ctx.compiled;
      if (a.category !== 'color-and-paint') return controller.onUnavailable?.();
      const correctColor = a.correctColor;
      const options = Array.from(new Set(a.options)).filter((c) => PALETTE_HEX[c]);
      if (options.length === 0 || !options.includes(correctColor)) return controller.onUnavailable?.();

      entities = await ctx.scene.load(ctx.item.sentenceId, [{ slug: a.entitySlug, interaction: 'poke' }]);
      if (disposed) return;
      const instances = entities.bySlug(a.entitySlug);
      if (instances.length === 0) return controller.onUnavailable?.();
      const label = instances[0]!.label.toLowerCase();

      for (const inst of instances) {
        materials.push(createColorMaterials(inst.object, { reducedMotion: ctx.reducedMotion }));
      }
      const paintBurst = createPaintBurst(ctx.stageRoot.group);
      burst = paintBurst;
      const paintPalette = createPaintPalette({
        world: ctx.world,
        mount: ctx.panel.mount,
        colors: options,
        centerY: ctx.panel.accessoryY - PALETTE_DROP,
        reducedMotion: ctx.reducedMotion,
      });
      palette = paintPalette;
      cleanups.push(
        ctx.onUpdate((dt) => {
          for (const m of materials) m.update(dt);
          paintPalette.update(dt);
          paintBurst.update(dt);
        }),
      );

      const later = (ms: number, fn: () => void): void => {
        timers.push(
          setTimeout(() => {
            if (!disposed) fn();
          }, ms),
        );
      };

      ctx.panel.setFeedback(`Pick a colour, then touch the ${label}.`, 'neutral');

      // --- State ---------------------------------------------------------------------------------------
      let selected: PaletteColor | undefined;
      let busy = false;
      let finished = false;
      let hinted = false;

      function removeBrush(): void {
        brush?.dispose();
        brush = undefined;
      }

      /** Parents a brush in the selected colour to the fingertip nearest the poked blob. */
      function showBrush(color: PaletteColor, index: number): void {
        removeBrush();
        const tips = fingertipSpaces(ctx);
        if (!tips) return; // no fingertip spaces: the highlighted blob is the only indicator
        const blobPos = paintPalette.blobWorldPosition(index);
        let best: Object3D | undefined;
        let bestD = Infinity;
        for (const hand of ['right', 'left'] as const) {
          const tip = tips[hand]?.object3D;
          if (!tip) continue;
          const d = tip.getWorldPosition(new Vector3()).distanceTo(blobPos);
          if (d < bestD) {
            bestD = d;
            best = tip;
          }
        }
        // Nobody near the blob (e.g. an emulator): default to the right hand.
        if (!best || bestD > MAX_TIP_DISTANCE) best = tips.right?.object3D ?? best;
        if (!best) return;
        const b = createPaintBrush();
        b.setColor(PALETTE_HEX[color]);
        b.attach(best);
        brush = b;
      }

      function select(index: number): void {
        const color = options[index]!;
        selected = color;
        paintPalette.select(index);
        showBrush(color, index);
        ctx.panel.setFeedback(`${titleCase(color)}! Now touch the ${label}.`, 'neutral');
      }

      function clearSelection(): void {
        selected = undefined;
        paintPalette.select(undefined);
        removeBrush();
      }

      /** Where the brush touches, in stage-local space (the brush tip, else the model's top). */
      function touchPoint(instanceId: string): Vector3 {
        if (brush) {
          ctx.stageRoot.group.updateWorldMatrix(true, false);
          return ctx.stageRoot.group.worldToLocal(brush.tipWorldPosition());
        }
        const inst = instances.find((i) => i.instanceId === instanceId) ?? instances[0]!;
        const b = ctx.scene.boundsOf(inst.object);
        return new Vector3((b.min.x + b.max.x) / 2, b.max.y, (b.min.z + b.max.z) / 2);
      }

      function paint(instanceId: string): void {
        const color = selected!;
        const correct = color === correctColor;
        busy = true;
        controller.onAttempt?.(correct, { detail: color });
        for (const m of materials) m.tint(PALETTE_HEX[color], TINT_MS);
        if (!ctx.reducedMotion) paintBurst.spawn(touchPoint(instanceId), PALETTE_HEX[color]);

        if (correct) {
          finished = true;
          removeBrush();
          ctx.panel.setFeedback(`${titleCase(color)} is right! 🎉`, 'positive');
          later(TINT_MS + PAUSE_MS, () => {
            void Promise.all(materials.map((m) => m.reveal(REVEAL_MS))).then(() => {
              if (disposed) return;
              // The originals are back on the meshes: glow and pop the restored model.
              for (const inst of instances) {
                ctx.glow.flash(inst.object);
                void ctx.motion.play(inst.object, popTween(inst.object, 0.08, 500));
              }
              ctx.panel.setFeedback(`Yes! The ${label} ${instances.length > 1 ? 'are' : 'is'} ${color}! 🎉`, 'positive');
              controller.onComplete?.();
            });
          });
        } else {
          ctx.panel.setFeedback('Hmm, not quite — try another colour!', 'gentle');
          later(TINT_MS + WRONG_HOLD_MS, () => {
            for (const m of materials) m.toNeutral(NEUTRAL_MS);
            clearSelection();
            later(NEUTRAL_MS, () => {
              busy = false;
            });
          });
        }
      }

      cleanups.push(
        ctx.onInteraction((e) => {
          if (e.type !== 'poke' || finished) return;
          if (e.entityId.startsWith(BLOB_ID_PREFIX)) {
            const index = paintPalette.indexOfId(e.entityId);
            if (index >= 0 && index < options.length && !busy) select(index);
            return;
          }
          if (!instances.some((i) => i.instanceId === e.entityId) || busy) return;
          if (!selected) {
            if (!hinted) {
              hinted = true;
              ctx.recordHint();
            }
            ctx.panel.setFeedback('Pick a colour first, then touch the ' + label + '.', 'gentle');
            return;
          }
          paint(e.entityId);
        }),
      );
    },

    dispose() {
      if (disposed) return;
      disposed = true;
      for (const t of timers.splice(0)) clearTimeout(t);
      for (const off of cleanups.splice(0)) off();
      brush?.dispose();
      brush = undefined;
      burst?.dispose();
      burst = undefined;
      for (const m of materials.splice(0)) m.restore(); // original materials back before the models go
      palette?.dispose();
      palette = undefined;
      entities?.dispose();
      entities = undefined;
    },
  };
  return controller;
}
