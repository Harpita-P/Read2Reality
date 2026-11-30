// ChallengeSystem — challenge state machine (Requirements 6.1–6.7).
//
// Deviations from design.md (verified against the installed SDK / this repo):
//  - design.md says the system receives `'interaction'` events via
//    `world.on('interaction')`. There is NO `world.emit`/`world.on` in
//    @iwsdk/core 1.1.0, so the system subscribes to the typed emitter exported
//    by ./InteractionSystem (`onInteraction`).
//  - All state logic lives in the pure `createChallengeController`, which has no
//    IWSDK World dependency (unit-testable). `ChallengeSystem` is a thin wrapper.
//  - Visual effects (prompt, hint glow, encouraging pulse) go through an
//    injectable `ChallengePresenter`. The default presenter is a placeholder
//    that only console.debug's; real visuals are wired in task 16.
//  - Teardown: elics `System` exposes `destroy(): void` (elics/lib/system.d.ts
//    L64), which the wrapper uses to dispose the controller.
//  - `startChallenge` with an empty/whitespace targetId throws a TypeError.
import { createSystem } from '@iwsdk/core';
import { onInteraction, type InteractionEvent } from './InteractionSystem';

export type ChallengeState = 'idle' | 'active' | 'succeeded';

export interface SuccessEvent {
  entityId: string;
  interactionType: 'poke' | 'grab';
  timestamp: number;
}

export interface ChallengeAttempt {
  entityId: string;
  timestamp: number;
}

/** Visual/audio side effects of a challenge. Must never use failure language. */
export interface ChallengePresenter {
  showPrompt(label: string, targetId: string): void;
  clearPrompt(): void;
  /** Gentle, encouraging response to a touched non-target entity. */
  pulseEntity(entityId: string): void;
  /** Time-limited glow cue on the target (only ever called from requestHint). */
  showHint(targetId: string): void;
  clearHint(targetId: string): void;
}

export interface ChallengeScheduler {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface ChallengeControllerOptions {
  subscribe?: (listener: (event: InteractionEvent) => void) => () => void;
  now?: () => number;
  onSuccess?: (event: SuccessEvent) => void;
  presenter?: ChallengePresenter;
  scheduler?: ChallengeScheduler;
  /** Hint duration in ms. Default 2000. */
  hintDurationMs?: number;
}

export interface ChallengeSnapshot {
  readonly status: ChallengeState;
  readonly targetId: string | null;
  readonly emitted: boolean;
  readonly attempts: readonly ChallengeAttempt[];
}

export interface ChallengeController {
  startChallenge(targetId: string, label?: string): void;
  requestHint(): void;
  reset(): void;
  cancel(): void;
  dispose(): void;
  onSuccess(listener: (event: SuccessEvent) => void): () => void;
  readonly state: ChallengeSnapshot;
}

/** PLACEHOLDER presenter: logs only. Wire to real visuals in task 16. */
export const placeholderPresenter: ChallengePresenter = {
  showPrompt: (label, targetId) =>
    console.debug(`[WonderPages] challenge prompt: "${label}" (${targetId})`),
  clearPrompt: () => console.debug('[WonderPages] challenge prompt cleared'),
  pulseEntity: (id) => console.debug(`[WonderPages] pulse ${id}`),
  showHint: (id) => console.debug(`[WonderPages] hint on ${id}`),
  clearHint: (id) => console.debug(`[WonderPages] hint cleared on ${id}`),
};

export const DEFAULT_HINT_DURATION_MS = 2000;

const defaultScheduler: ChallengeScheduler = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
};

export function createChallengeController(
  options: ChallengeControllerOptions = {},
): ChallengeController {
  const subscribe = options.subscribe ?? onInteraction;
  const now = options.now ?? Date.now;
  const presenter = options.presenter ?? placeholderPresenter;
  const scheduler = options.scheduler ?? defaultScheduler;
  const hintDurationMs = options.hintDurationMs ?? DEFAULT_HINT_DURATION_MS;

  const successListeners = new Set<(e: SuccessEvent) => void>();
  if (options.onSuccess) successListeners.add(options.onSuccess);

  let status: ChallengeState = 'idle';
  let targetId: string | null = null;
  let emitted = false;
  let attempts: ChallengeAttempt[] = [];
  let hintActive = false;
  let hintTimer: unknown = undefined;
  let hasTimer = false;
  let disposed = false;

  function clearHint(): void {
    if (hasTimer) {
      scheduler.clearTimeout(hintTimer);
      hasTimer = false;
      hintTimer = undefined;
    }
    if (hintActive) {
      hintActive = false;
      if (targetId !== null) presenter.clearHint(targetId);
    }
  }

  function handle(event: InteractionEvent): void {
    if (disposed || status !== 'active' || targetId === null) return;
    if (event.entityId === targetId) {
      if (emitted) return;
      emitted = true;
      status = 'succeeded';
      clearHint();
      presenter.clearPrompt();
      const success: SuccessEvent = {
        entityId: event.entityId,
        interactionType: event.type,
        timestamp: now(),
      };
      for (const l of [...successListeners]) {
        try {
          l(success);
        } catch (err) {
          console.error('[WonderPages] success listener failed:', err);
        }
      }
    } else {
      attempts.push({ entityId: event.entityId, timestamp: now() });
      presenter.pulseEntity(event.entityId);
    }
  }

  const unsubscribe = subscribe(handle);

  function reset(): void {
    clearHint();
    if (status === 'active') presenter.clearPrompt();
    status = 'idle';
    targetId = null;
    emitted = false;
    attempts = [];
  }

  return {
    startChallenge(id: string, label?: string): void {
      if (disposed) return;
      if (typeof id !== 'string' || id.trim() === '') {
        throw new TypeError('startChallenge requires a non-empty targetId');
      }
      clearHint();
      // Not accepting interactions while the prompt is shown.
      status = 'idle';
      targetId = id;
      emitted = false;
      attempts = [];
      presenter.showPrompt(label ?? id, id);
      status = 'active';
    },
    requestHint(): void {
      if (disposed || status !== 'active' || targetId === null) return;
      if (hasTimer) {
        scheduler.clearTimeout(hintTimer);
        hasTimer = false;
      }
      hintActive = true;
      presenter.showHint(targetId);
      hintTimer = scheduler.setTimeout(() => {
        hasTimer = false;
        hintTimer = undefined;
        clearHint();
      }, hintDurationMs);
      hasTimer = true;
    },
    reset,
    cancel: reset,
    dispose(): void {
      if (disposed) return;
      clearHint();
      disposed = true;
      unsubscribe();
      successListeners.clear();
    },
    onSuccess(listener) {
      successListeners.add(listener);
      return () => {
        successListeners.delete(listener);
      };
    },
    get state(): ChallengeSnapshot {
      return { status, targetId, emitted, attempts: [...attempts] };
    },
  };
}

let injectedPresenter: ChallengePresenter | undefined;

/**
 * Supplies the presenter used by the next `ChallengeSystem.init()`. Call before
 * `world.registerSystem(ChallengeSystem)`. Pass `undefined` to restore the default.
 */
export function setChallengePresenter(presenter: ChallengePresenter | undefined): void {
  injectedPresenter = presenter;
}

export class ChallengeSystem extends createSystem({}) {
  /** Available after `init()`; used by task 16 wiring. */
  controller!: ChallengeController;

  init(): void {
    this.controller = createChallengeController({ presenter: injectedPresenter });
  }

  startChallenge(targetId: string, label?: string): void {
    this.controller.startChallenge(targetId, label);
  }

  requestHint(): void {
    this.controller.requestHint();
  }

  destroy(): void {
    this.controller?.dispose();
  }
}
