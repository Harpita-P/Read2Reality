// PerfLogSystem: the optional `?perf=1` logger. Once per second it prints one console line (read it in
// chrome://inspect): frame rate and frame times, what the renderer drew, how many interactables the
// pointers test, and the interaction counters. Registered only when the URL asks for it, so it costs
// nothing otherwise; per frame it only adds three numbers.
import { createSystem, OneHandGrabbable, PokeInteractable, RayInteractable } from '@iwsdk/core';
import { perfCounters } from './perfStats';

/** A frame longer than this counts as a hitch in the log (about two missed frames at 72 Hz). */
export const SLOW_FRAME_MS = 28;

export class PerfLogSystem extends createSystem({
  poke: { required: [PokeInteractable] },
  grab: { required: [OneHandGrabbable] },
  ray: { required: [RayInteractable] },
}) {
  private frames = 0;
  private elapsed = 0;
  private sumMs = 0;
  private maxMs = 0;
  private slow = 0;

  update(delta: number): void {
    const ms = delta * 1000;
    this.frames++;
    this.elapsed += delta;
    this.sumMs += ms;
    if (ms > this.maxMs) this.maxMs = ms;
    if (ms > SLOW_FRAME_MS) this.slow++;
    if (this.elapsed < 1) return;

    const info = this.world.renderer.info;
    const c = perfCounters;
    console.log(
      `[WonderPages perf] fps=${(this.frames / this.elapsed).toFixed(1)} ` +
        `frame avg=${(this.sumMs / this.frames).toFixed(1)}ms max=${this.maxMs.toFixed(1)}ms slow=${this.slow} | ` +
        `calls=${info.render.calls} tris=${info.render.triangles} geo=${info.memory.geometries} tex=${info.memory.textures} | ` +
        `interactables grab=${this.queries.grab.entities.size} poke=${this.queries.poke.entities.size} ray=${this.queries.ray.entities.size} | ` +
        `grabStarts=${c.grabStarts} pokeStarts=${c.pokeStarts} guardReleases=${c.guardReleases} ` +
        `safetyReleases=${c.safetyReleases} handlesPatched=${c.handlesPatched}`,
    );
    this.frames = 0;
    this.elapsed = 0;
    this.sumMs = 0;
    this.maxMs = 0;
    this.slow = 0;
  }
}
