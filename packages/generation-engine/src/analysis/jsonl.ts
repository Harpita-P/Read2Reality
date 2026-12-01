// Tolerant JSON Lines stream parser for `--output-format stream-json` output.
// Pure: no I/O, no Node-only imports.
//
// Envelope verified against a real capture (design A2-A4, 2026-11-30): `runFinished.data` holds
// status/finalText/finalTextTruncated; `meteringUsage` and `turnDurationMs` arrive in a separate
// `{type:"metadata", data:{...}}` event before `runFinished`. Both are isolated in
// `extractRunFinished`.

export interface RunFinishedInfo {
  /** Raw status value; the caller decides whether it counts as success (design A3). */
  status: string | undefined;
  /** Unvalidated; `parseFinalText` checks that it is a string. */
  finalText: unknown;
  /** Absent or non-boolean is treated as false. */
  finalTextTruncated: boolean;
  turnDurationMs?: number;
  /** Raw metering value (a real run emits an array of `{ value, unit, unitPlural }`). */
  meteringUsage?: unknown;
  /** Sum of entries whose `unit` is `"credit"`; absent when there are none. */
  credits?: number;
}

export interface ParsedStream {
  events: readonly unknown[];
  overflow: boolean;
  runFinished: RunFinishedInfo | undefined;
}

const LF = 0x0a;
const CR = 0x0d;

export class JsonlStreamParser {
  private readonly maxLineBytes: number;
  private readonly parts: Uint8Array[] = [];
  private lineLen = 0; // bytes of the current line so far, including a possible trailing CR
  private lastByteCR = false;
  private discarding = false; // current line already known to exceed the limit
  private readonly _events: unknown[] = [];
  private _overflow = false;
  private ended = false;

  constructor(opts: { maxLineBytes: number }) {
    this.maxLineBytes = opts.maxLineBytes;
  }

  get events(): readonly unknown[] {
    return this._events;
  }

  get overflow(): boolean {
    return this._overflow;
  }

  push(chunk: Uint8Array): void {
    let from = 0;
    for (let i = 0; i < chunk.length; i++) {
      if (chunk[i] === LF) {
        this.append(chunk, from, i);
        this.finishLine();
        from = i + 1;
      }
    }
    this.append(chunk, from, chunk.length);
  }

  /** Flushes an unterminated final line. Safe to call more than once. */
  end(): void {
    if (this.ended) return;
    this.ended = true;
    if (this.lineLen > 0 || this.discarding) this.finishLine();
  }

  private append(chunk: Uint8Array, start: number, endExclusive: number): void {
    const n = endExclusive - start;
    if (n <= 0) return;
    this.lineLen += n;
    this.lastByteCR = chunk[endExclusive - 1] === CR;
    if (this.discarding) return;
    // Effective length is at least lineLen - 1 (a trailing CR is not counted), so more than
    // max + 1 bytes means the line is definitely over the limit. Stop buffering it.
    if (this.lineLen > this.maxLineBytes + 1) {
      this._overflow = true;
      this.discarding = true;
      this.parts.length = 0;
      return;
    }
    this.parts.push(chunk.slice(start, endExclusive));
  }

  private finishLine(): void {
    const wasDiscarding = this.discarding;
    const effective = this.lineLen - (this.lastByteCR ? 1 : 0);
    const parts = this.parts.splice(0, this.parts.length);
    const total = this.lineLen;
    this.lineLen = 0;
    this.lastByteCR = false;
    this.discarding = false;
    if (wasDiscarding) return;
    if (effective > this.maxLineBytes) {
      this._overflow = true;
      return;
    }
    if (effective === 0) return;
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const p of parts) {
      bytes.set(p, offset);
      offset += p.length;
    }
    const line = new TextDecoder('utf-8').decode(bytes.subarray(0, effective)).trim();
    if (line === '') return;
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      return;
    }
    if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
      this._events.push(value);
    }
  }
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

const TYPE_KEYS = ['type', 'event', 'kind'] as const;

function isRunFinished(e: Record<string, unknown>): boolean {
  return TYPE_KEYS.some((k) => e[k] === 'runFinished');
}

/** Candidate containers in lookup order for a field. */
function containers(e: Record<string, unknown>, order: readonly ('top' | 'data' | 'metadata')[]) {
  const data = isRecord(e.data) ? e.data : undefined;
  const metadata = isRecord(e.metadata)
    ? e.metadata
    : data && isRecord(data.metadata)
      ? data.metadata
      : undefined;
  const out: Record<string, unknown>[] = [];
  for (const o of order) {
    const c = o === 'top' ? e : o === 'data' ? data : metadata;
    if (c) out.push(c);
  }
  return out;
}

function lookup(
  e: Record<string, unknown>,
  key: string,
  order: readonly ('top' | 'data' | 'metadata')[],
): unknown {
  for (const c of containers(e, order)) {
    if (Object.prototype.hasOwnProperty.call(c, key) && c[key] !== undefined) return c[key];
  }
  return undefined;
}

/** Sums `value` over array entries whose `unit` is exactly `"credit"`. */
export function sumCredits(meteringUsage: unknown): number | undefined {
  if (!Array.isArray(meteringUsage)) return undefined;
  let total = 0;
  let found = false;
  for (const entry of meteringUsage) {
    if (isRecord(entry) && entry.unit === 'credit' && typeof entry.value === 'number' && Number.isFinite(entry.value)) {
      total += entry.value;
      found = true;
    }
  }
  return found ? total : undefined;
}

function isMetadata(e: Record<string, unknown>): boolean {
  return TYPE_KEYS.some((k) => e[k] === 'metadata');
}

/**
 * Selects the last `runFinished` event and reads its fields from top level, `data`, and `metadata`.
 * When the `runFinished` event lacks `turnDurationMs` or `meteringUsage` (the real CLI emits them in a
 * separate `metadata` event), they are taken from the last `metadata` event in the stream.
 */
export function extractRunFinished(events: readonly unknown[]): RunFinishedInfo | undefined {
  let found: Record<string, unknown> | undefined;
  let meta: Record<string, unknown> | undefined;
  for (const e of events) {
    if (!isRecord(e)) continue;
    if (isRunFinished(e)) found = e;
    else if (isMetadata(e)) meta = e;
  }
  if (!found) return undefined;
  const status = lookup(found, 'status', ['top', 'data']);
  const truncated = lookup(found, 'finalTextTruncated', ['data', 'top']);
  const info: RunFinishedInfo = {
    status: typeof status === 'string' ? status : undefined,
    finalText: lookup(found, 'finalText', ['data', 'top', 'metadata']),
    finalTextTruncated: truncated === true,
  };
  let duration = lookup(found, 'turnDurationMs', ['metadata', 'data', 'top']);
  if (duration === undefined && meta) duration = lookup(meta, 'turnDurationMs', ['data', 'top']);
  if (typeof duration === 'number' && Number.isFinite(duration)) info.turnDurationMs = duration;
  let usage = lookup(found, 'meteringUsage', ['metadata', 'data', 'top']);
  if (usage === undefined && meta) usage = lookup(meta, 'meteringUsage', ['data', 'top']);
  if (usage !== undefined) {
    info.meteringUsage = usage;
    const credits = sumCredits(usage);
    if (credits !== undefined) info.credits = credits;
  }
  return info;
}

export function parseStream(chunks: Iterable<Uint8Array>, maxLineBytes: number): ParsedStream {
  const parser = new JsonlStreamParser({ maxLineBytes });
  for (const c of chunks) parser.push(c);
  parser.end();
  return {
    events: parser.events,
    overflow: parser.overflow,
    runFinished: extractRunFinished(parser.events),
  };
}
