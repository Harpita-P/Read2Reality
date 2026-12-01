import { describe, expect, it } from 'vitest';
import { JsonlStreamParser, extractRunFinished, parseStream } from './jsonl';

const enc = new TextEncoder();
const bytes = (s: string): Uint8Array => enc.encode(s);
const BIG = 1_000_000;

// Hand-written stream modelled on observed facts: JSON Lines, a runFinished event with
// status/finalText/finalTextTruncated, metadata with meteringUsage/turnDurationMs.
// The envelope key names are assumptions (design A2/A4).
function streamLines(runFinished: Record<string, unknown>[]): string {
  return [
    '',
    'kiro-cli 3.6.2 starting...',
    '{"type":"runStarted","data":{"agent":"storybook-analyst"}}',
    '   ',
    '{"type":"textDelta","data":{"text":"{\\"schemaVersion\\""}}',
    '[1,2,3]',
    '42',
    '"just a string"',
    '{"truncated json',
    ...runFinished.map((e) => JSON.stringify(e)),
    '',
  ].join('\r\n');
}

const successEvent = {
  type: 'runFinished',
  status: 'success',
  data: { finalText: '{"ok":true}', finalTextTruncated: false },
  metadata: { meteringUsage: [{ unit: 'credit', value: 0.18 }], turnDurationMs: 7806 },
};

describe('JsonlStreamParser', () => {
  it('ignores noise and extracts runFinished from a realistic stream', () => {
    const parsed = parseStream([bytes(streamLines([successEvent]))], BIG);
    expect(parsed.overflow).toBe(false);
    expect(parsed.events).toHaveLength(3); // runStarted, textDelta, runFinished
    expect(parsed.runFinished).toEqual({
      status: 'success',
      finalText: '{"ok":true}',
      finalTextTruncated: false,
      turnDurationMs: 7806,
      meteringUsage: [{ unit: 'credit', value: 0.18 }],
      credits: 0.18,
    });
  });

  it('parses an unterminated final line on end()', () => {
    const p = new JsonlStreamParser({ maxLineBytes: BIG });
    p.push(bytes('{"a":1}\n{"b":2}'));
    expect(p.events).toHaveLength(1);
    p.end();
    expect(p.events).toEqual([{ a: 1 }, { b: 2 }]);
    p.end();
    expect(p.events).toHaveLength(2);
  });

  it('does not split a multi-byte character fed one byte at a time', () => {
    const line = bytes('{"w":"caf\u00e9 \u4eca\u65e5 \ud83d\ude00"}\r\n');
    const p = new JsonlStreamParser({ maxLineBytes: BIG });
    for (const b of line) p.push(Uint8Array.of(b));
    p.end();
    expect(p.events).toEqual([{ w: 'caf\u00e9 \u4eca\u65e5 \ud83d\ude00' }]);
  });

  it('flags overflow and drops the oversized line only', () => {
    const p = new JsonlStreamParser({ maxLineBytes: 10 });
    p.push(bytes('{"a":1}\n{"long":"' + 'x'.repeat(50) + '"}\n{"b":2}\n'));
    p.end();
    expect(p.overflow).toBe(true);
    expect(p.events).toEqual([{ a: 1 }, { b: 2 }]);
  });

  it('does not count CR toward the line limit', () => {
    const p = new JsonlStreamParser({ maxLineBytes: 7 });
    p.push(bytes('{"a":1}\r\n'));
    p.end();
    expect(p.overflow).toBe(false);
    expect(p.events).toEqual([{ a: 1 }]);
  });
});

describe('extractRunFinished', () => {
  it('returns undefined when there is no runFinished event', () => {
    const parsed = parseStream([bytes(streamLines([]))], BIG);
    expect(parsed.runFinished).toBeUndefined();
    expect(extractRunFinished([])).toBeUndefined();
  });

  it.each(['failed', 'cancelled', 'error'])('reads back status %s', (status) => {
    const parsed = parseStream([bytes(streamLines([{ ...successEvent, status }]))], BIG);
    expect(parsed.runFinished?.status).toBe(status);
  });

  it('reads finalTextTruncated: true', () => {
    const ev = { ...successEvent, data: { finalText: '{"ok', finalTextTruncated: true } };
    expect(extractRunFinished([ev])?.finalTextTruncated).toBe(true);
  });

  it('treats absent finalTextTruncated as false', () => {
    expect(extractRunFinished([{ type: 'runFinished', data: { finalText: '{}' } }])?.finalTextTruncated).toBe(false);
  });

  it.each(['type', 'event', 'kind'])('accepts the event name under key %s', (key) => {
    const info = extractRunFinished([{ [key]: 'runFinished', status: 'success', finalText: '{}' }]);
    expect(info?.status).toBe('success');
    expect(info?.finalText).toBe('{}');
  });

  it('reads fields from nested data and metadata, preferring data.finalText', () => {
    const info = extractRunFinished([
      {
        type: 'runFinished',
        finalText: 'top',
        data: { status: 'success', finalText: 'nested', metadata: { turnDurationMs: 5 } },
      },
    ]);
    expect(info).toMatchObject({ status: 'success', finalText: 'nested', turnDurationMs: 5 });
  });

  it('returns the last runFinished event', () => {
    const info = extractRunFinished([
      { type: 'runFinished', status: 'failed' },
      { type: 'other' },
      { type: 'runFinished', status: 'success' },
      { type: 'noise' },
    ]);
    expect(info?.status).toBe('success');
  });
});

describe('extractRunFinished metadata event (real envelope)', () => {
  const meta = (data: Record<string, unknown>) => ({ type: 'metadata', data });
  const rf = { type: 'runFinished', data: { status: 'success', finalText: '{}', finalTextTruncated: false } };

  it('takes metrics from the separate metadata event and sums credit entries', () => {
    const info = extractRunFinished([
      meta({
        meteringUsage: [
          { value: 0.5, unit: 'credit', unitPlural: 'credits' },
          { value: 9, unit: 'token', unitPlural: 'tokens' },
          { value: 0.25, unit: 'credit', unitPlural: 'credits' },
        ],
        turnDurationMs: 42,
      }),
      rf,
    ]);
    expect(info?.turnDurationMs).toBe(42);
    expect(info?.credits).toBe(0.75);
    expect(Array.isArray(info?.meteringUsage)).toBe(true);
  });

  it('uses the last metadata event', () => {
    const info = extractRunFinished([meta({ turnDurationMs: 1 }), meta({ turnDurationMs: 2 }), rf]);
    expect(info?.turnDurationMs).toBe(2);
  });

  it('prefers metrics inside runFinished over the metadata event', () => {
    const info = extractRunFinished([meta({ turnDurationMs: 1 }), { ...rf, metadata: { turnDurationMs: 7 } }]);
    expect(info?.turnDurationMs).toBe(7);
  });

  it('leaves credits undefined when there is no credit entry or the usage is not an array', () => {
    expect(extractRunFinished([meta({ meteringUsage: [{ value: 1, unit: 'x' }] }), rf])?.credits).toBeUndefined();
    expect(extractRunFinished([meta({ meteringUsage: { value: 1, unit: 'credit' } }), rf])?.credits).toBeUndefined();
  });

  it('ignores a metadata event when there is no runFinished', () => {
    expect(extractRunFinished([meta({ turnDurationMs: 1 })])).toBeUndefined();
  });
});
