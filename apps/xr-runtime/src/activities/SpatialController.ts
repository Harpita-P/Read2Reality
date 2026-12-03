// SpatialController: Spatial Placement & Grouping. The child grabs the planned subject instances
// and brings them to the reference instances ("hens on nests").
//
// Association is contact / proximity based and checked EVERY FRAME while a subject is held (and
// once more when it is released). `assignToReferences` (pure, xr-behaviors) pairs a subject with
// the nearest AVAILABLE reference whose boxes touch, overlap or are within a forgiving gap
// (40% of the smaller object's largest dimension, at least 5 cm); directional relations also need
// the subject on the right side. On recognition the grab is force-released at once
// (GrabSystem.forceRelease through `scene.lock`, the same path the InteractionSystem guard uses),
// the subject tweens to the relation's final pose (`snapTarget`), is locked, glows green and the
// positive message shows immediately. With several references each takes one subject; a lone
// reference takes them all. Nothing is rejected: moving a subject to a full reference or releasing
// it elsewhere just leaves it where it is, with a gentle hint at most once. Everything comes from
// the compiled activity and the sentence's entities; nothing here knows a book.
import {
  assignToReferences,
  checkRelation,
  isTrying,
  snapTarget,
  toleranceFor,
  type ActivityRelation,
  type Box,
} from '@wonderpages/xr-behaviors';
import { positionTween } from './effects';
import type { ActivityInstance, LoadedActivityEntities } from './ActivityScene';
import type { ActivityContext, ActivityController } from './types';

const SNAP_MS = 350;
/** Lets the force-release settle before the snap tween moves the object. */
const SNAP_DELAY_MS = 60;

const PHRASES: Readonly<Record<string, string>> = {
  on: 'on',
  inside: 'inside',
  near: 'near',
  beside: 'next to',
  under: 'under',
  above: 'above',
  below: 'below',
  'in-front-of': 'in front of',
  behind: 'behind',
  'give-to': 'to',
  'grouped-with': 'with',
};

const lower = (s: string): string => s.trim().toLowerCase();

const centerOf = (b: Box) => ({
  x: (b.min.x + b.max.x) / 2,
  y: (b.min.y + b.max.y) / 2,
  z: (b.min.z + b.max.z) / 2,
});

export function createSpatialController(): ActivityController {
  let disposed = false;
  let entities: LoadedActivityEntities | undefined;
  const cleanups: Array<() => void> = [];

  const controller: ActivityController = {
    async start(ctx) {
      const a = ctx.compiled;
      if (a.category !== 'spatial-placement') return controller.onUnavailable?.();
      const relation = a.relation as ActivityRelation;
      const phrase = PHRASES[relation] ?? 'near';
      const subjectSlugs = a.subjectSlugs.filter((s) => s !== a.referenceSlug);

      entities = await ctx.scene.load(ctx.item.sentenceId, [
        ...subjectSlugs.map((slug) => ({ slug, interaction: 'grab' as const })),
        { slug: a.referenceSlug, interaction: 'none' as const },
      ]);
      if (disposed) return;
      const subjects = subjectSlugs.flatMap((slug) => entities!.bySlug(slug));
      const references = entities.bySlug(a.referenceSlug);
      if (subjects.length === 0 || references.length === 0) return controller.onUnavailable?.();

      const subjectLabel = lower(subjects[0]!.label);
      const referenceLabel = lower(references[0]!.label);
      const hint = `Try putting the ${subjectLabel} ${phrase} the ${referenceLabel}.`;
      // One subject per reference when there are several references; a lone reference takes all.
      const exclusive = references.length > 1;
      const target = exclusive ? Math.min(subjects.length, references.length) : subjects.length;

      const locked = new Set<string>();
      const occupied = new Map<string, number>(); // reference instance id -> subjects on it
      let hinted = false;
      let completing = false;

      ensureNotSolved(ctx, relation, subjects, references);

      const hintOnce = (message: string): void => {
        ctx.panel.setFeedback(message, 'gentle');
        if (hinted) return;
        hinted = true;
        ctx.recordHint();
      };

      /** Context for the outcome: the dropped subject's word and the relation with its reference. */
      const attemptInfo = (subject: ActivityInstance): { wordKey: string; detail: string } => ({
        wordKey: subject.slug,
        detail: `${a.relation} ${a.referenceSlug}`.replace(/-/g, ' '),
      });
      /** Recognises an association for a subject; true when it was placed. */
      function tryAssociate(subject: ActivityInstance): boolean {
        const subjectBox = ctx.scene.boundsOf(subject.object);
        const free = exclusive ? references.filter((r) => (occupied.get(r.instanceId) ?? 0) === 0) : references;
        const result = assignToReferences(
          [{ id: subject.instanceId, box: subjectBox }],
          free.map((r) => ({ id: r.instanceId, box: ctx.scene.boundsOf(r.object) })),
          relation,
          { exclusive },
        );
        const hit = result.assignments[0];
        const reference = hit ? references.find((r) => r.instanceId === hit.referenceId) : undefined;
        if (!reference) return false;
        controller.onAttempt?.(true, attemptInfo(subject));
        place(subject, reference, subjectBox);
        return true;
      }

      /** The subject is at a reference that is already taken: say so gently, never reject. */
      function atFullReference(subject: ActivityInstance): boolean {
        if (!exclusive) return false;
        const subjectBox = ctx.scene.boundsOf(subject.object);
        return references.some(
          (r) => (occupied.get(r.instanceId) ?? 0) > 0 && checkRelation(relation, subjectBox, ctx.scene.boundsOf(r.object)),
        );
      }

      let fullNoticed = false;
      cleanups.push(
        ctx.onUpdate(() => {
          if (completing) return;
          let anyHeld = false;
          for (const s of subjects) {
            if (locked.has(s.instanceId) || !ctx.scene.isHeld(s)) continue;
            anyHeld = true;
            if (completing) return;
            if (tryAssociate(s)) {
              fullNoticed = false;
            } else if (!fullNoticed && atFullReference(s)) {
              fullNoticed = true;
              hintOnce(`That ${referenceLabel} is taken. Try another one!`);
            }
          }
          if (!anyHeld) fullNoticed = false;
        }),
        ctx.onInteractionEnd((e) => {
          if (e.type !== 'grab' || completing) return;
          const subject = subjects.find((s) => s.instanceId === e.entityId);
          if (!subject || locked.has(subject.instanceId)) return;
          if (tryAssociate(subject)) return;
          // Released away from a place that works: stay put, and nudge only if it was close.
          const box = ctx.scene.boundsOf(subject.object);
          if (references.some((r) => isTrying(box, ctx.scene.boundsOf(r.object)))) {
            controller.onAttempt?.(false, attemptInfo(subject));
            hintOnce(`Not quite. ${hint}`);
          }
        }),
      );

      function place(subject: ActivityInstance, reference: ActivityInstance, subjectBox: Box): void {
        locked.add(subject.instanceId);
        const slot = occupied.get(reference.instanceId) ?? 0;
        occupied.set(reference.instanceId, slot + 1);
        const done = locked.size >= target;
        if (done) completing = true;

        // Force-release the hand first (it may still be pinching), then tween to the final pose.
        ctx.scene.lock(subject);
        const referenceBox = ctx.scene.boundsOf(reference.object);
        const goal = snapTarget(relation, referenceBox, subjectBox, slot);
        const c = centerOf(subjectBox);
        const p = subject.object.position;
        const to = { x: p.x + (goal.x - c.x), y: p.y + (goal.y - c.y), z: p.z + (goal.z - c.z) };
        ctx.glow.flash(subject.object);
        ctx.panel.setFeedback(
          done
            ? `You put the ${subjectLabel} ${phrase} the ${referenceLabel}! 🎉`
            : `Yes! ${target - locked.size} to go.`,
          'positive',
        );
        void ctx.motion.play(subject.object, positionTween(subject.object, to, SNAP_MS, SNAP_DELAY_MS)).then(() => {
          if (done && !disposed) controller.onComplete?.();
        });
      }
    },

    dispose() {
      if (disposed) return;
      disposed = true;
      for (const off of cleanups.splice(0)) off();
      entities?.dispose();
      entities = undefined;
    },
  };
  return controller;
}

/**
 * The plan guarantees the starting layout does not already solve the activity; this checks it
 * anyway and slides any subject that already satisfies the relation sideways, away from the
 * reference, staying inside the comfort zone. The step clears the forgiving tolerance.
 */
function ensureNotSolved(
  ctx: ActivityContext,
  relation: ActivityRelation,
  subjects: readonly ActivityInstance[],
  references: readonly ActivityInstance[],
): void {
  const solvedBy = (s: ActivityInstance): Box | undefined => {
    const sb = ctx.scene.boundsOf(s.object);
    for (const r of references) {
      const rb = ctx.scene.boundsOf(r.object);
      if (checkRelation(relation, sb, rb)) return rb;
    }
    return undefined;
  };
  for (const s of subjects) {
    for (let tries = 0; tries < 6; tries++) {
      const rb = solvedBy(s);
      if (!rb) break;
      const sb = ctx.scene.boundsOf(s.object);
      const away = centerOf(sb).x >= centerOf(rb).x ? 1 : -1;
      const step = (sb.max.x - sb.min.x) / 2 + (rb.max.x - rb.min.x) / 2 + toleranceFor(sb, rb) * 1.5 + 0.03;
      let dx = away * step;
      const nextX = s.object.position.x + dx;
      if (nextX < ctx.zone.minX || nextX > ctx.zone.maxX) dx = -dx; // no room that way: go the other
      s.object.position.x += dx;
    }
  }
}
