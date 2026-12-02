// Interaction counters for the optional `?perf=1` logger (see PerfLogSystem). Plain numbers that are
// bumped by the InteractionSystem; nothing here allocates or reads the DOM, so it is free when unused.
export interface PerfCounters {
  /** Touch pointer pressed a grab handle and the fallback guard released it. */
  guardReleases: number;
  /** Grab released by the pinch-inactive / non-hand-holder safety loop. */
  safetyReleases: number;
  /** Grab begins (the `Grabbed` tag was added; one per real grab). */
  grabStarts: number;
  /** Poke begins. */
  pokeStarts: number;
  /** Grab handles patched so that touch pointers can never capture them. */
  handlesPatched: number;
}

export const perfCounters: PerfCounters = {
  guardReleases: 0,
  safetyReleases: 0,
  grabStarts: 0,
  pokeStarts: 0,
  handlesPatched: 0,
};

/** True when the page URL carries `perf=1`. */
export function perfRequested(search: string = typeof location === 'undefined' ? '' : location.search): boolean {
  return new URLSearchParams(search).get('perf') === '1';
}
