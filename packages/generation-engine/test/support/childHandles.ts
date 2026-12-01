const CHILD_KINDS = new Set(['ChildProcess', 'ProcessWrap']);

export function countChildHandles(): number {
  return process.getActiveResourcesInfo().filter((r) => CHILD_KINDS.has(r)).length;
}

export interface ChildHandleSettle {
  /** Child handles listed immediately when called. */
  immediate: number;
  /** Handles remaining when polling stopped. */
  final: number;
  /** Event-loop turns (setImmediate / 10 ms timer alternations) polled before reaching zero. */
  turns: number;
  elapsedMs: number;
}

/** Polls until no child-process handles remain, or `windowMs` elapses. */
export async function waitForNoChildHandles(windowMs = 1000): Promise<ChildHandleSettle> {
  const start = Date.now();
  const immediate = countChildHandles();
  let turns = 0;
  let count = immediate;
  while (count > 0 && Date.now() - start < windowMs) {
    turns++;
    await (turns % 2 === 1 ? new Promise<void>((r) => setImmediate(r)) : new Promise<void>((r) => setTimeout(r, 10)));
    count = countChildHandles();
  }
  return { immediate, final: count, turns, elapsedMs: Date.now() - start };
}
