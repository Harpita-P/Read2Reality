// Highlight state for a sentence: which text ranges are lit, by which source, and how strongly.
// Pure and time-stepped (the renderer calls `update(dt)` each frame); no Three.js, no DOM.
//
// Sources: `interaction` (a model touched or held) and `speech` (reading aloud, Spec 6). Each
// (source, key) pair holds at most one range. Alpha eases in and out; a released range lingers
// for `releaseDelaySeconds` before fading, so a quick touch is still readable.
import type { TextSpan } from './textSpans';

export type HighlightSource = 'interaction' | 'speech';

export interface VisibleHighlight extends TextSpan {
  /** 0..1, already eased. */
  alpha: number;
}

export interface HighlightModelOptions {
  fadeInSeconds?: number;
  fadeOutSeconds?: number;
  /** How long a cleared highlight stays fully lit before fading, per source. */
  releaseDelaySeconds?: Partial<Record<HighlightSource, number>>;
  /** Jump straight to the end state (reduced motion). */
  reducedMotion?: boolean;
}

export interface HighlightModel {
  /** Lights `span` for `source`. `key` separates several holders of one source (default ''). */
  highlight(span: TextSpan, source: HighlightSource, key?: string): void;
  /** Releases one key of a source, or every key of the source when `key` is omitted. */
  clear(source: HighlightSource, key?: string): void;
  /** Drops everything at once (a new sentence). */
  reset(): void;
  /** Advances fades. Returns true when any alpha changed, i.e. a redraw is needed. */
  update(deltaSeconds: number): boolean;
  /** Ranges to draw, merged by identical range (max alpha). Valid until the next call. */
  visible(): readonly VisibleHighlight[];
  readonly active: boolean;
}

interface Entry {
  span: TextSpan;
  source: HighlightSource;
  key: string;
  alpha: number;
  held: boolean;
  /** Seconds left before a released entry starts to fade. */
  linger: number;
}

const DEFAULT_RELEASE: Record<HighlightSource, number> = { interaction: 0.6, speech: 0 };

const ease = (t: number): number => t * t * (3 - 2 * t);

export function createHighlightModel(options: HighlightModelOptions = {}): HighlightModel {
  const fadeIn = Math.max(1e-3, options.fadeInSeconds ?? 0.2);
  const fadeOut = Math.max(1e-3, options.fadeOutSeconds ?? 0.45);
  const release = { ...DEFAULT_RELEASE, ...options.releaseDelaySeconds };
  const reduced = options.reducedMotion ?? false;
  /** Linear progress per entry; `alpha` is its eased value. */
  const entries = new Map<string, Entry & { t: number }>();
  const merged: VisibleHighlight[] = [];

  const idOf = (source: HighlightSource, key: string): string => `${source}\u0000${key}`;

  return {
    highlight(span, source, key = '') {
      if (!(span.end > span.start)) return;
      const id = idOf(source, key);
      const existing = entries.get(id);
      if (existing) {
        existing.span = { start: span.start, end: span.end };
        existing.held = true;
        existing.linger = 0;
        if (reduced) {
          existing.t = 1;
          existing.alpha = 1;
        }
        return;
      }
      entries.set(id, {
        span: { start: span.start, end: span.end },
        source,
        key,
        alpha: reduced ? 1 : 0,
        t: reduced ? 1 : 0,
        held: true,
        linger: 0,
      });
    },
    clear(source, key) {
      for (const e of entries.values()) {
        if (e.source !== source || !e.held) continue;
        if (key !== undefined && e.key !== key) continue;
        e.held = false;
        e.linger = reduced ? 0 : release[source];
      }
    },
    reset() {
      entries.clear();
    },
    update(dt) {
      let changed = false;
      for (const [id, e] of entries) {
        const before = e.alpha;
        if (e.held) {
          e.t = Math.min(1, e.t + dt / fadeIn);
        } else if (e.linger > 0) {
          e.linger = Math.max(0, e.linger - dt);
        } else {
          e.t = reduced ? 0 : Math.max(0, e.t - dt / fadeOut);
        }
        e.alpha = reduced ? e.t : ease(e.t);
        if (e.alpha !== before) changed = true;
        if (!e.held && e.linger <= 0 && e.t <= 0) {
          entries.delete(id);
          changed = true;
        }
      }
      return changed;
    },
    visible() {
      merged.length = 0;
      for (const e of entries.values()) {
        if (e.alpha <= 0) continue;
        const same = merged.find((m) => m.start === e.span.start && m.end === e.span.end);
        if (same) same.alpha = Math.max(same.alpha, e.alpha);
        else merged.push({ start: e.span.start, end: e.span.end, alpha: e.alpha });
      }
      return merged;
    },
    get active() {
      return entries.size > 0;
    },
  };
}
