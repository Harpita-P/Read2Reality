/** Which screen a runtime URL opens. Pure so it can be checked without a browser. */
export type RuntimeRoute = 'lobby' | 'xr';
const truthy = (v: string | null): boolean => v === '1' || v === 'true';
/**
 * `?lobby=1` always opens the lobby. A bare URL (no book, page, experience or testscene parameter) also
 * does. Anything else keeps its existing behaviour: `?book=&page=` and `?experience=1` (picker) start
 * the experience flow, `?testscene=1` starts the test scene.
 */
export function chooseRoute(search: string): RuntimeRoute {
  const q = new URLSearchParams(search);
  if (truthy(q.get('lobby'))) return 'lobby';
  const hasFlow = ['book', 'page', 'experience', 'testscene'].some((k) => q.has(k));
  return hasFlow ? 'xr' : 'lobby';
}
