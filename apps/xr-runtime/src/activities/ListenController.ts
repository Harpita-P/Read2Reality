// ListenController: Listen & Identify (hear-and-find). The child hears the planned sound and pokes
// the model that makes it. One prominent Listen button replays the sound; there are no per-model
// Listen buttons and nothing marks the answer before the child chooses.
//
// Audio: the sound plays once on its own only when audio is already unlocked (play() reports
// `blocked` otherwise, and the panel asks the child to tap Listen). Every later press counts as a
// replay (assistance). A wrong choice wobbles the model with a gentle "try again"; the right one
// glows green and stays lit.
import { createPillButton, type PillButton } from '../ui/PillButton';
import { popTween, wobbleTween } from './effects';
import type { LoadedActivityEntities } from './ActivityScene';
import type { ActivityController } from './types';

export const LISTEN_ACTIVITY_BUTTON_ID = 'wp-listen-activity';
const BUTTON_WIDTH = 0.3;
const BUTTON_HEIGHT = 0.08;

export function createListenController(): ActivityController {
  let disposed = false;
  let entities: LoadedActivityEntities | undefined;
  let button: PillButton | undefined;
  const cleanups: Array<() => void> = [];

  const controller: ActivityController = {
    async start(ctx) {
      const a = ctx.compiled;
      if (a.category !== 'sound-association') return controller.onUnavailable?.();
      const optionSlugs = a.optionSlugs?.length ? a.optionSlugs : [a.entitySlug, ...(a.distractorSlugs ?? [])];
      const slugs = Array.from(new Set(optionSlugs));
      const { soundId, entitySlug } = a;

      entities = await ctx.scene.load(
        ctx.item.sentenceId,
        slugs.map((slug) => ({ slug, interaction: 'poke' as const })),
      );
      if (disposed) return;
      const options = slugs.flatMap((slug) => entities!.bySlug(slug));
      if (!options.some((o) => o.slug === entitySlug)) return controller.onUnavailable?.();

      let answered = false;
      let plays = 0;
      let unavailable = false;

      button = createPillButton({
        world: ctx.world,
        mount: ctx.panel.mount,
        id: LISTEN_ACTIVITY_BUTTON_ID,
        widthMeters: BUTTON_WIDTH,
        heightMeters: BUTTON_HEIGHT,
        face: { text: 'Listen', glyph: 'speaker', glyphSide: 'left', fill: '#ef9f4f', ink: '#ffffff' },
      });
      button.mesh.position.set(0, ctx.panel.accessoryY, 0.004);

      /** Plays the sound. `manual` presses unlock audio first (they are the child's own gesture). */
      async function playSound(manual: boolean): Promise<void> {
        if (manual) await ctx.soundPlayer.unlock();
        if (disposed) return;
        const result = await ctx.soundPlayer.play(soundId);
        if (disposed) return;
        if (result === 'playing') {
          if (plays > 0) ctx.recordReplay();
          plays++;
          if (!answered) ctx.panel.setFeedback(undefined);
        } else if (result === 'blocked') {
          ctx.panel.setFeedback('Tap Listen to hear the sound.', 'neutral');
        } else if (!unavailable) {
          unavailable = true; // the sound file is missing or broken: this item cannot be played
          controller.onUnavailable?.();
        }
      }

      const offInteraction = ctx.onInteraction((e) => {
        if (e.type !== 'poke' || answered) return;
        if (e.entityId === LISTEN_ACTIVITY_BUTTON_ID) {
          void playSound(true);
          return;
        }
        const chosen = options.find((o) => o.instanceId === e.entityId);
        if (!chosen) return;
        if (chosen.slug === entitySlug) {
          answered = true;
          controller.onAttempt?.(true);
          ctx.glow.flash(chosen.object, { hold: true });
          void ctx.motion.play(chosen.object, popTween(chosen.object, 0.08, 500));
          ctx.panel.setFeedback('Yes! You found it! 🎉', 'positive');
          controller.onComplete?.();
        } else {
          controller.onAttempt?.(false);
          void ctx.motion.play(chosen.object, wobbleTween(chosen.object));
          ctx.panel.setFeedback('Try again! Press Listen to hear it once more.', 'gentle');
        }
      });
      cleanups.push(offInteraction);

      // Auto-play once only if audio is already running; otherwise ask for a tap.
      void playSound(false);
    },

    dispose() {
      if (disposed) return;
      disposed = true;
      for (const off of cleanups.splice(0)) off();
      button?.dispose();
      button = undefined;
      entities?.dispose();
      entities = undefined;
    },
  };
  return controller;
}
