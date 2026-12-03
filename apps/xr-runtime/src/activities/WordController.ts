// WordController: 3D Word Building. One word per item (the plan has one word-building activity per
// word, so the runner's "Next" moves to the next word).
//
// Scene: the word's generated model stands to one side as the reference (not interactive); a row of
// empty slot pads lies on the table; scrambled letter blocks sit in a row nearer the child.
//
// Placement is forgiving and nothing is rejected. When a grab ends, the nearest EMPTY slot within
// SNAP_RADIUS (horizontal distance) takes the block, right letter or not: the block snaps in
// (release, then an upright tween). A correct letter turns the pad green and the block glows; a
// wrong letter turns the pad soft red and tints the block gently (it counts as an attempt, no
// wobble). Placed blocks stay grabbable: picking one out empties its slot (pad back to neutral)
// and the block is judged again wherever it is dropped. A drop onto a full slot goes to the nearest
// empty slot in range, otherwise the block settles where it was released (or returns to the tray
// when it was dropped over a full pad). The word is complete only when every slot holds its correct
// letter (judged by letter, so repeated letters are interchangeable); then every block is locked
// and the celebration plays. After repeated wrong placements a gentle hint glows the block that
// belongs in the first incorrect slot. Layout numbers come from the stage config; the word, letters
// and model come from the compiled activity. Nothing here knows a book.
import { DEFAULT_STAGE_CONFIG } from '@wonderpages/generation-engine/browser';
import { WORD_BUILDING_PROMPT } from '@wonderpages/shared';
import {
  emptySlots,
  hintSlot,
  isWordComplete,
  placeInSlot,
  removeFromSlot,
  scrambleLetters,
  slotStatus,
  type SlotStatus,
} from '@wonderpages/xr-behaviors';
import { CanvasTexture, Mesh, MeshBasicMaterial, PlaneGeometry, SRGBColorSpace, type Texture } from 'three';
import { defaultCanvasFactory } from '../ui/canvasLabel';
import { popTween, uprightPositionTween } from './effects';
import type { ActivityInstance, LoadedActivityEntities } from './ActivityScene';
import { BLOCK_SIZE, MIN_BLOCK_SIZE, createLetterBlockFactory, type LetterBlock, type LetterBlockFactory } from './LetterBlock';
import type { ActivityController } from './types';

const SURFACE_Y = DEFAULT_STAGE_CONFIG.surfaceHeightMeters;
const REACH = DEFAULT_STAGE_CONFIG.reachBox;
// Every layout dimension is a multiple of the block size, which adapts to the word length.
const PITCH_RATIO = 1.354; // slot and tray spacing
const MIN_PITCH_RATIO = 1.2; // tightest slot spacing when a long word must be squeezed in
const SLOT_RATIO = 1.138; // slot pad edge
const SNAP_RATIO = 1.154; // snap radius
const REFERENCE_GAP_RATIO = 1.85;
const SLOT_Z = -0.5;
const REFERENCE_Z = -0.58;
/** Fraction of the comfort-zone width the slot row and the tray may use. */
const FIT = 0.94;
/** Horizontal distance between a released block and a slot centre that counts as "at the slot" (nominal block size). */
export const SNAP_RADIUS = SNAP_RATIO * BLOCK_SIZE;
const SNAP_MS = 300;
const SNAP_DELAY_MS = 80;
const RETURN_MS = 480;
const POP_STAGGER_MS = 110;
const HINT_EVERY_WRONG = 3;
const GREEN = 0x3ddc84;
const SOFT_RED = 0xff6b6b;
const HINT_GOLD = 0xffd24d;

let controllerCounter = 0;

const SLOT_STYLE: Record<SlotStatus, { fill: string; stroke: string; dashed: boolean; fallback: number }> = {
  empty: { fill: 'rgba(255, 255, 255, 0.22)', stroke: 'rgba(255, 255, 255, 0.9)', dashed: true, fallback: 0xffffff },
  correct: { fill: 'rgba(80, 200, 130, 0.55)', stroke: 'rgba(61, 220, 132, 0.95)', dashed: false, fallback: 0x3ddc84 },
  incorrect: { fill: 'rgba(255, 120, 120, 0.42)', stroke: 'rgba(255, 140, 140, 0.9)', dashed: false, fallback: 0xff8a8a },
};

function drawSlot(canvas: HTMLCanvasElement, status: SlotStatus): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const style = SLOT_STYLE[status];
  const s = canvas.width;
  ctx.clearRect(0, 0, s, s);
  const inset = s * 0.05;
  ctx.beginPath();
  ctx.roundRect(inset, inset, s - inset * 2, s - inset * 2, s * 0.2);
  ctx.fillStyle = style.fill;
  ctx.fill();
  ctx.lineWidth = s * 0.05;
  ctx.strokeStyle = style.stroke;
  if (style.dashed) ctx.setLineDash([s * 0.1, s * 0.07]);
  ctx.stroke();
}

function slotTexture(status: SlotStatus): CanvasTexture | undefined {
  const canvas = defaultCanvasFactory(256, 256);
  if (!canvas) return undefined;
  drawSlot(canvas, status);
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  return texture;
}

interface Slot {
  x: number;
  mesh: Mesh;
  material: MeshBasicMaterial;
  block?: LetterBlock;
}

export function createWordController(): ActivityController {
  let disposed = false;
  let entities: LoadedActivityEntities | undefined;
  let factory: LetterBlockFactory | undefined;
  const blocks: LetterBlock[] = [];
  const slots: Slot[] = [];
  const textures: Texture[] = [];
  const timers: Array<ReturnType<typeof setTimeout>> = [];
  const cleanups: Array<() => void> = [];
  let slotGeometry: PlaneGeometry | undefined;

  const controller: ActivityController = {
    async start(ctx) {
      const a = ctx.compiled;
      if (a.category !== 'word-building') return controller.onUnavailable?.();
      const word = a.letterSequence.letters;
      if (!word) return controller.onUnavailable?.();
      const n = word.length;

      // Extra verb/adjective words may have no relevant model (text-only cue): no reference object then.
      let reference: ReturnType<LoadedActivityEntities['bySlug']>[number] | undefined;
      if (a.entitySlug) {
        entities = await ctx.scene.load(ctx.item.sentenceId, [{ slug: a.entitySlug, interaction: 'none', instanceCount: 1 }]);
        if (disposed) return;
        reference = entities.bySlug(a.entitySlug)[0];
        if (!reference) return controller.onUnavailable?.();
      }

      // --- Layout (stage-local) -------------------------------------------------------------------
      const availableWidth = ctx.zone.maxX - ctx.zone.minX;
      // Block size: as large as nominal, shrunk (down to the minimum) so the slot row fits the zone.
      const size = Math.min(
        BLOCK_SIZE,
        Math.max(MIN_BLOCK_SIZE, (availableWidth * FIT) / ((n - 1) * PITCH_RATIO + SLOT_RATIO)),
      );
      let pitch = PITCH_RATIO * size;
      if ((n - 1) * pitch + SLOT_RATIO * size > availableWidth * FIT) {
        // Even the smallest block does not fit at the normal spacing: tighten the slot spacing.
        pitch = Math.max(MIN_PITCH_RATIO * size, (availableWidth * FIT - SLOT_RATIO * size) / Math.max(1, n - 1));
      }
      const slotSize = Math.min(SLOT_RATIO * size, pitch * 0.96);
      const snapRadius = SNAP_RATIO * size;
      const restY = SURFACE_Y + size / 2;
      const trayPitch = PITCH_RATIO * size;
      const trayZ = SLOT_Z + snapRadius + 0.07;
      const rowWidth = (n - 1) * pitch + slotSize;
      const referenceGap = reference ? REFERENCE_GAP_RATIO * size : 0;
      let refWidth = 0;
      let refOffset = 0;
      if (reference) {
        reference.object.position.set(0, SURFACE_Y, REFERENCE_Z);
        const rb = ctx.scene.boundsOf(reference.object);
        refWidth = rb.max.x - rb.min.x;
        refOffset = (rb.min.x + rb.max.x) / 2; // bounds centre relative to the object origin
      }
      const total = refWidth + referenceGap + rowWidth;
      let referenceX: number;
      let rowCenter: number;
      let referenceZ = REFERENCE_Z;
      if (total <= availableWidth) {
        const left = ctx.zone.minX + (availableWidth - total) / 2;
        referenceX = left + refWidth / 2;
        rowCenter = left + refWidth + referenceGap + rowWidth / 2;
      } else {
        // Too wide for side by side: the model stands at the back, centred, over the whole row.
        referenceX = (ctx.zone.minX + ctx.zone.maxX) / 2;
        rowCenter = referenceX;
        referenceZ = REACH.minZ + 0.1;
      }
      reference?.object.position.set(referenceX - refOffset, SURFACE_Y, referenceZ);
      const slotX = (i: number): number => rowCenter - ((n - 1) * pitch) / 2 + i * pitch;

      ctx.panel.setPrompt(WORD_BUILDING_PROMPT, a.cue ?? 'Build the word for this picture!'); // never the compiled prompt: it must not name the word

      // --- Slot pads --------------------------------------------------------------------------------
      const padTextures: Record<SlotStatus, CanvasTexture | undefined> = {
        empty: slotTexture('empty'),
        correct: slotTexture('correct'),
        incorrect: slotTexture('incorrect'),
      };
      for (const t of Object.values(padTextures)) if (t) textures.push(t);
      slotGeometry = new PlaneGeometry(slotSize, slotSize);
      for (let i = 0; i < n; i++) {
        const material = new MeshBasicMaterial({
          transparent: true,
          depthWrite: false,
          toneMapped: false,
          ...(padTextures.empty ? { map: padTextures.empty } : { color: 0xffffff, opacity: 0.35 }),
        });
        const mesh = new Mesh(slotGeometry, material);
        mesh.name = `wonderpages-letter-slot-${i}`;
        mesh.rotation.x = -Math.PI / 2;
        mesh.position.set(slotX(i), SURFACE_Y + 0.004, SLOT_Z);
        ctx.stageRoot.group.add(mesh);
        slots.push({ x: slotX(i), mesh, material });
      }
      const paintSlot = (i: number, status: SlotStatus): void => {
        const slot = slots[i]!;
        const tex = padTextures[status];
        if (tex) slot.material.map = tex;
        else {
          slot.material.color.set(SLOT_STYLE[status].fallback);
          slot.material.opacity = status === 'empty' ? 0.35 : 0.6;
        }
        slot.material.needsUpdate = true;
      };

      // --- Scrambled blocks ---------------------------------------------------------------------------
      factory = createLetterBlockFactory({
        world: ctx.world,
        mount: ctx.stageRoot,
        idPrefix: `wp-letter-${controllerCounter++}`,
        size,
      });
      const scrambled = scrambleLetters(word);
      const starts = new Map<string, { x: number; y: number; z: number }>();
      // Tray: one row centred on the slot row; two rows when a single row would not fit the zone.
      const trayRows = (n - 1) * trayPitch + size > availableWidth * FIT ? 2 : 1;
      const perRow = Math.ceil(n / trayRows);
      scrambled.forEach((s, i) => {
        const block = factory!.create(s.letter.toUpperCase(), s.index);
        const row = Math.floor(i / perRow);
        const inRow = i % perRow;
        const count = row === trayRows - 1 ? n - perRow * (trayRows - 1) : perRow;
        const x = rowCenter - ((count - 1) * trayPitch) / 2 + inRow * trayPitch;
        const z = Math.min(REACH.maxZ - 0.04, trayZ + row * trayPitch);
        block.group.position.set(x, restY, z);
        starts.set(block.id, { x, y: restY, z });
        blocks.push(block);
      });

      // --- Interaction ---------------------------------------------------------------------------------
      let state = emptySlots(word);
      let wrongPlacements = 0;
      let completing = false;

      const asInstance = (b: LetterBlock): ActivityInstance => ({
        instanceId: b.id,
        slug: 'letter',
        label: b.letter,
        interaction: 'grab',
        object: b.group,
        entity: b.entity,
      });
      const slotOf = (b: LetterBlock): number => slots.findIndex((s) => s.block === b);

      /** Takes a block out of its slot (if it is in one): the slot is empty and neutral again. */
      function vacate(block: LetterBlock): void {
        const i = slotOf(block);
        if (i < 0) return;
        slots[i]!.block = undefined;
        state = removeFromSlot(state, i);
        paintSlot(i, 'empty');
        block.setTint(undefined);
      }

      cleanups.push(
        ctx.onInteraction((e) => {
          if (e.type !== 'grab' || completing) return;
          const block = blocks.find((b) => b.id === e.entityId);
          if (!block) return;
          ctx.motion.cancel(block.group); // a block still tweening is now in the child's hand
          ctx.glow.clear(block.group);
          vacate(block);
        }),
        ctx.onInteractionEnd((e) => {
          if (e.type !== 'grab' || completing) return;
          const block = blocks.find((b) => b.id === e.entityId);
          if (!block) return;
          judge(block);
        }),
      );

      function nearestEmptySlot(block: LetterBlock): number | undefined {
        const p = block.group.position;
        if (p.y - restY > size * 2.15) return undefined; // lifted high above the table
        let best: { index: number; distance: number } | undefined;
        slots.forEach((slot, i) => {
          if (slot.block) return;
          const distance = Math.hypot(p.x - slot.x, p.z - SLOT_Z);
          if (distance <= snapRadius && (!best || distance < best.distance)) best = { index: i, distance };
        });
        return best?.index;
      }

      function moveTo(block: LetterBlock, target: { x: number; y: number; z: number }): void {
        if (disposed) return;
        void ctx.motion.play(block.group, uprightPositionTween(block.group, target, RETURN_MS));
      }

      function judge(block: LetterBlock): void {
        const target = nearestEmptySlot(block);
        if (target === undefined) {
          // Not at an empty slot. Over a full pad: back to the tray; elsewhere: settle on the table.
          const p = block.group.position;
          const overFull = slots.some((s) => s.block && Math.hypot(p.x - s.x, p.z - SLOT_Z) <= snapRadius);
          moveTo(
            block,
            overFull
              ? starts.get(block.id)!
              : {
                  x: Math.min(ctx.zone.maxX - 0.04, Math.max(ctx.zone.minX + 0.04, p.x)),
                  y: restY,
                  z: Math.min(REACH.maxZ - 0.04, Math.max(REACH.minZ + 0.05, p.z)),
                },
          );
          return;
        }

        // Any block fits any empty slot; the slot's own letter decides whether it is right.
        ctx.scene.releaseGrab(asInstance(block)); // GrabSystem.forceRelease when still held
        state = placeInSlot(state, target, block.letter);
        const slot = slots[target]!;
        slot.block = block;
        const status = slotStatus(state, target);
        const correct = status === 'correct';
        controller.onAttempt?.(correct);
        const done = isWordComplete(state);
        if (done) {
          completing = true;
          for (const b of blocks) ctx.scene.lock(asInstance(b)); // complete: lock every block
        }

        if (correct) wrongPlacements = 0;
        else wrongPlacements++;

        if (done) ctx.panel.setFeedback(undefined, 'positive');
        else if (correct) ctx.panel.setFeedback('Yes! That letter fits.', 'positive');
        else if (wrongPlacements % HINT_EVERY_WRONG === 0) giveHint();
        else ctx.panel.setFeedback('Hmm, not that spot yet. You can move any block!', 'gentle');

        void ctx.motion
          .play(block.group, uprightPositionTween(block.group, { x: slot.x, y: restY, z: SLOT_Z }, SNAP_MS, SNAP_DELAY_MS))
          .then(() => {
            if (disposed || slot.block !== block) return; // picked out again in the meantime
            paintSlot(target, status);
            void ctx.motion.play(slot.mesh, popTween(slot.mesh, 0.12, 450));
            if (correct) {
              block.setTint(GREEN, 0.12);
              ctx.glow.flash(block.group);
              void ctx.motion.play(block.group, popTween(block.group, 0.08, 400)).then(() => {
                if (done && !disposed) celebrate();
              });
            } else {
              block.setTint(SOFT_RED, 0.28);
            }
          });
      }

      /** Gentle hint: the block that belongs in the first incorrect (else first empty) slot glows. */
      function giveHint(): void {
        const i = hintSlot(state);
        if (i !== undefined) {
          const wanted = word[i]!.toLowerCase();
          const helper =
            blocks.find((b) => b.letter.toLowerCase() === wanted && slotOf(b) < 0) ??
            blocks.find((b) => b.letter.toLowerCase() === wanted && slotStatus(state, slotOf(b)) === 'incorrect');
          if (helper) ctx.glow.flash(helper.group, { color: HINT_GOLD });
        }
        ctx.recordHint();
        ctx.panel.setFeedback('Look for the glowing block!', 'gentle');
      }

      function celebrate(): void {
        ctx.panel.setFeedback(`${Array.from(word.toUpperCase()).join('-')}! 🎉`, 'positive');
        let remaining = blocks.length;
        blocks.forEach((b, i) => {
          timers.push(
            setTimeout(() => {
              if (disposed) return;
              void ctx.motion.play(b.group, popTween(b.group, 0.14, 450)).then(() => {
                if (--remaining === 0 && !disposed) controller.onComplete?.();
              });
            }, i * POP_STAGGER_MS),
          );
        });
      }
    },

    dispose() {
      if (disposed) return;
      disposed = true;
      for (const t of timers.splice(0)) clearTimeout(t);
      for (const off of cleanups.splice(0)) off();
      for (const b of blocks.splice(0)) b.dispose();
      factory?.dispose();
      factory = undefined;
      for (const s of slots.splice(0)) {
        s.mesh.removeFromParent();
        s.material.dispose();
      }
      slotGeometry?.dispose();
      slotGeometry = undefined;
      for (const t of textures.splice(0)) t.dispose();
      entities?.dispose();
      entities = undefined;
    },
  };
  return controller;
}
