// TEMPORARY MILESTONE FIXTURE (not book content): drives the replayable test
// challenge loop (start -> success -> short delay -> next target, cycling).
//
// Debug hooks (installed by index.ts on `window.__wonderpages`) for IWER/devtools:
//   requestHint()   show a time-limited glow on the current target
//   nextChallenge() advance to the next target (cycles)
//   restart()       go back to the first target
import { onInteraction } from '../systems/InteractionSystem';
import type { ChallengeController, SuccessEvent } from '../systems/ChallengeSystem';
import type { BuiltEntity } from './buildTestScene';

export interface DirectorPresenter {
  celebrate(entityId: string, message?: string): void;
}

export interface TestSceneDirector {
  start(): void;
  requestHint(): void;
  nextChallenge(): void;
  restart(): void;
  dispose(): void;
}

export const NEXT_CHALLENGE_DELAY_MS = 2500;

export function createTestSceneDirector(options: {
  controller: ChallengeController;
  presenter: DirectorPresenter;
  entities: readonly BuiltEntity[];
  nextDelayMs?: number;
}): TestSceneDirector {
  const { controller, presenter, entities } = options;
  const delay = options.nextDelayMs ?? NEXT_CHALLENGE_DELAY_MS;
  let cursor = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;

  const clearTimer = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };

  function begin(): void {
    clearTimer();
    const target = entities[cursor];
    if (disposed || !target) return;
    console.info(`[WonderPages] challenge start: ${target.entityId} ("${target.label}")`);
    controller.startChallenge(target.entityId, target.label);
  }

  const offInteraction = onInteraction((e) => {
    console.info(`[WonderPages] interaction: ${e.entityId} (${e.type})`);
  });
  const offSuccess = controller.onSuccess((e: SuccessEvent) => {
    console.info(`[WonderPages] challenge success: ${e.entityId} (${e.interactionType})`);
    presenter.celebrate(e.entityId);
    clearTimer();
    timer = setTimeout(() => {
      cursor = (cursor + 1) % entities.length;
      begin();
    }, delay);
  });

  return {
    start: begin,
    requestHint: () => controller.requestHint(),
    nextChallenge() {
      if (entities.length === 0) return;
      cursor = (cursor + 1) % entities.length;
      begin();
    },
    restart() {
      cursor = 0;
      begin();
    },
    dispose() {
      disposed = true;
      clearTimer();
      offInteraction();
      offSuccess();
    },
  };
}
