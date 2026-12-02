// Read Aloud narration: per-sentence requirements, keys, and word timings. Narration is optional and
// never changes story, discovery or sound keys; a page opts in with `plan-narration`, which stores
// the narrator in pages/<page>/narration.json.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { NARRATION_DEFAULTS, NARRATION_SPEED_MAX, NARRATION_SPEED_MIN, type NarrationConfig, type NarrationWord, type RequirementInputs, type ScenePlan } from '@wonderpages/shared';
import { pageConversationRequirements } from './conversationRequirements';
import { planFeatures } from './features';
import type { Paths } from './paths';
import type { CharacterAlignment } from './providers';
import { narrationHash, requirementsFromPlan, type PlannedRequirement } from './requirements';
export { narrationHash };
type NarrationInputs = Extract<RequirementInputs, { kind: 'narration' }>;
export function narrationKey(bookId: string, i: Parameters<typeof narrationHash>[0]): string {
  return `${bookId}:narration:${narrationHash(i)}`;
}
/** Defaults, then the run.json narrator, then explicit overrides. */
export function resolveNarrationConfig(runNarration?: Partial<NarrationConfig>, overrides: Partial<NarrationConfig> = {}): NarrationConfig {
  const merged: NarrationConfig = { ...NARRATION_DEFAULTS, ...stripUndefined(runNarration), ...stripUndefined(overrides) };
  const settings = { ...NARRATION_DEFAULTS.settings, ...runNarration?.settings, ...overrides.settings };
  if (typeof settings.speed === 'number') {
    if (!Number.isFinite(settings.speed)) throw new Error('Narration speed must be a number.');
    settings.speed = Math.min(NARRATION_SPEED_MAX, Math.max(NARRATION_SPEED_MIN, settings.speed));
  }
  return { ...merged, settings };
}
const stripUndefined = <T extends object>(o: T | undefined): Partial<T> => Object.fromEntries(Object.entries(o ?? {}).filter(([, v]) => v !== undefined)) as Partial<T>;
export interface NarrationPlan {
  config: NarrationConfig;
  generated: PlannedRequirement[];
  keyBySentence: Record<string, string>;
}
/** One requirement per distinct sentence text; sentence text is exactly the plan's text. */
export function narrationRequirements(bookId: string, plan: ScenePlan, config: NarrationConfig): NarrationPlan {
  const generated = new Map<string, PlannedRequirement>();
  const keyBySentence: Record<string, string> = {};
  for (const s of plan.sentences) {
    const inputs: NarrationInputs = { kind: 'narration', sentenceId: s.sentenceId, text: s.text, ...config };
    const hash = narrationHash(inputs);
    const key = `${bookId}:narration:${hash}`;
    keyBySentence[s.sentenceId] = key;
    if (!generated.has(key)) generated.set(key, { key, hash, inputs });
  }
  return { config, generated: [...generated.values()], keyBySentence };
}
export const narrationConfigFile = (paths: Paths, pageId: string): string => join(paths.page(pageId), 'narration.json');
export function recordNarrationConfig(paths: Paths, pageId: string, config: NarrationConfig): void {
  mkdirSync(paths.page(pageId), { recursive: true });
  writeFileSync(narrationConfigFile(paths, pageId), JSON.stringify(config, null, 2) + '\n');
}
/** The narrator recorded for a page by `plan-narration` (a complete config), or undefined. */
export function readRecordedNarration(paths: Paths, pageId: string): Partial<NarrationConfig> | undefined {
  const f = narrationConfigFile(paths, pageId);
  if (!existsSync(f)) return undefined;
  return JSON.parse(readFileSync(f, 'utf8')) as Partial<NarrationConfig>;
}
/**
 * The page's narration plan, or undefined when the page has no narration. The recorded config is
 * used as written (it is complete), so changing NARRATION_DEFAULTS never changes the keys of a page
 * that was already planned; defaults only fill fields an older record lacks.
 */
export function pageNarration(paths: Paths, bookId: string, pageId: string, plan: ScenePlan): NarrationPlan | undefined {
  const raw = readRecordedNarration(paths, pageId);
  if (!raw) return undefined;
  return narrationRequirements(bookId, plan, resolveNarrationConfig(raw));
}
// ------------------------------------------------------------------------------- word timings
const WORD_EDGE = /[\p{L}\p{N}]/u;
/** Word spans of `text`: runs of non-space characters, trimmed to their first and last letter or digit. */
export function wordSpans(text: string): { text: string; charStart: number; charEnd: number }[] {
  const out: { text: string; charStart: number; charEnd: number }[] = [];
  for (const m of text.matchAll(/\S+/gu)) {
    const raw = m[0];
    let a = 0;
    let b = raw.length;
    while (a < b && !WORD_EDGE.test(raw[a]!)) a++;
    while (b > a && !WORD_EDGE.test(raw[b - 1]!)) b--;
    if (a === b) continue; // punctuation only
    out.push({ text: raw.slice(a, b), charStart: m.index! + a, charEnd: m.index! + b });
  }
  return out;
}
const r3 = (n: number) => Math.round(n * 1000) / 1000;
/** Duration split by word length (plus one unit per gap); used when the provider gave no timings. */
export function estimateWordTimings(text: string, durationSeconds: number): NarrationWord[] {
  const spans = wordSpans(text);
  if (spans.length === 0) return [];
  const weight = (s: { text: string }) => s.text.length + 1;
  const total = spans.reduce((n, s) => n + weight(s), 0);
  let t = 0;
  return spans.map((s) => {
    const start = t;
    t += (weight(s) / total) * durationSeconds;
    return { ...s, start: r3(start), end: r3(Math.min(t, durationSeconds)) };
  });
}
/**
 * Maps character-level timings onto the original text. Each text character is matched to the next
 * equal alignment character (identity when the strings are identical), so spans always refer to the
 * original sentence even if the provider normalised some characters. Returns undefined when too few
 * characters could be matched, so the caller can fall back to the estimator.
 */
export function alignmentToWords(text: string, a: CharacterAlignment | undefined, durationSeconds?: number): NarrationWord[] | undefined {
  if (!a || a.characters.length === 0 || a.starts.length !== a.characters.length || a.ends.length !== a.characters.length) return undefined;
  const chars = [...text];
  // Index in `text` is by UTF-16 unit; build per-unit alignment index (-1 = unmatched).
  const idx = new Array<number>(text.length).fill(-1);
  const same = a.characters.join('') === text;
  if (same && a.characters.every((c) => c.length === 1)) {
    for (let i = 0; i < text.length; i++) idx[i] = i;
  } else {
    let k = 0;
    let unit = 0;
    for (const ch of chars) {
      for (let look = k; look < Math.min(a.characters.length, k + 4); look++) {
        if (a.characters[look] === ch) {
          for (let u = 0; u < ch.length; u++) idx[unit + u] = look;
          k = look + 1;
          break;
        }
      }
      unit += ch.length;
    }
  }
  const spans = wordSpans(text);
  const end = Math.max(...a.ends.filter(Number.isFinite), 0);
  const limit = Math.max(durationSeconds ?? end, end);
  const words: NarrationWord[] = [];
  let unmatched = 0;
  for (const s of spans) {
    let start = Infinity;
    let stop = -Infinity;
    for (let i = s.charStart; i < s.charEnd; i++) {
      const j = idx[i]!;
      if (j < 0) continue;
      start = Math.min(start, a.starts[j]!);
      stop = Math.max(stop, a.ends[j]!);
    }
    if (!Number.isFinite(start) || !Number.isFinite(stop)) {
      unmatched++;
      words.push({ ...s, start: NaN, end: NaN });
    } else words.push({ ...s, start, end: stop });
  }
  if (spans.length === 0 || unmatched > spans.length / 2) return undefined;
  // Fill unmatched words between their neighbours, then make the sequence monotonic.
  for (let i = 0; i < words.length; i++) {
    if (!Number.isNaN(words[i]!.start)) continue;
    const prev = i > 0 ? words[i - 1]!.end : 0;
    let j = i;
    while (j < words.length && Number.isNaN(words[j]!.start)) j++;
    const next = j < words.length ? words[j]!.start : limit;
    const n = j - i;
    for (let q = 0; q < n; q++) {
      words[i + q]!.start = prev + ((next - prev) * q) / n;
      words[i + q]!.end = prev + ((next - prev) * (q + 1)) / n;
    }
  }
  let t = 0;
  return words.map((w) => {
    const start = Math.max(t, Math.min(w.start, limit));
    const stop = Math.max(start, Math.min(w.end, limit));
    t = start;
    return { ...w, start: r3(start), end: r3(stop) };
  });
}
/** Seconds of audio, from the last character timing when available, else from the MP3 bitrate. */
export function narrationDuration(bytes: number, outputFormat: string, a?: CharacterAlignment): number {
  const end = a ? Math.max(0, ...a.ends.filter(Number.isFinite)) : 0;
  const kbps = Number(/^mp3_\d+_(\d+)$/.exec(outputFormat)?.[1] ?? 128);
  const fromBytes = bytes / ((kbps * 1000) / 8);
  // The audio can run slightly past the final character (trailing silence); never report less.
  return r3(Math.max(end, fromBytes));
}
export function narrationWords(text: string, a: CharacterAlignment | undefined, durationSeconds: number): { words: NarrationWord[]; estimated: boolean } {
  const mapped = alignmentToWords(text, a, durationSeconds);
  return mapped ? { words: mapped, estimated: false } : { words: estimateWordTimings(text, durationSeconds), estimated: true };
}
/**
 * Story, discovery and sound requirements, plus what was planned for the page: its Read Aloud lines
 * (narration.json and the narration feature) and the character greetings and fallbacks. Membership never depends on
 * the current approvals; the steps skip unapproved kinds with APPROVAL_REQUIRED.
 */
export function pageRequirements(paths: Paths, bookId: string, pageId: string, plan: ScenePlan): PlannedRequirement[] {
  const base = requirementsFromPlan(bookId, plan).generated;
  const n = planFeatures(paths, pageId).narration ? pageNarration(paths, bookId, pageId, plan) : undefined;
  return [...base, ...(n ? n.generated : []), ...pageConversationRequirements(paths, bookId, pageId)];
}
