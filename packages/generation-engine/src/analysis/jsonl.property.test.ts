import { afterAll, describe, it } from 'vitest';
import fc from 'fast-check';
import { JsonlStreamParser, extractRunFinished, parseStream } from './jsonl';

const NUM_RUNS = 200;
const runs = { P8: 0, P9: 0, P10: 0, P11: 0 };
const enc = new TextEncoder();
const BIG = 10_000_000;

const textArb = fc.oneof(
  fc.string({ maxLength: 12 }),
  fc.fullUnicodeString({ maxLength: 12 }),
  fc.constantFrom('caf\u00e9', '\u4eca\u65e5\u306f', '\ud83d\ude00', '\ud83d\udc69\u200d\ud83d\udc67', 'a\u0301'),
);

// Valid JSON object line (JSON.stringify escapes raw newlines, so it stays one line).
const objectLineArb = fc
  .record({ t: textArb, n: fc.integer(), k: textArb })
  .map((o) => JSON.stringify({ type: 'e', text: o.t, n: o.n, [o.k]: true }));

const noiseLineArb: fc.Arbitrary<string> = fc.oneof(
  fc.constant(''),
  fc.constant('   '),
  fc.constantFrom('{"broken":', 'banner text', '[1,2]', '7', 'null', '"s"', 'true'),
  fc.string({ maxLength: 20 }).map((s) => s.replace(/[\r\n\u2028\u2029]/g, ' ')),
  objectLineArb,
);

function runFinishedLine(marker: number, shape: number): string {
  const text = `{"m":${marker}}`;
  switch (shape % 4) {
    case 0:
      return JSON.stringify({ type: 'runFinished', status: 'success', data: { finalText: text, finalTextTruncated: false }, metadata: { turnDurationMs: marker } });
    case 1:
      return JSON.stringify({ event: 'runFinished', status: 'failed', finalText: text, finalTextTruncated: true });
    case 2:
      return JSON.stringify({ kind: 'runFinished', data: { status: 'success', finalText: text }, metadata: { meteringUsage: { marker } } });
    default:
      return JSON.stringify({ type: 'runFinished', data: { status: 'error', finalText: text, metadata: { turnDurationMs: marker } } });
  }
}

function splitAt(buf: Uint8Array, cuts: readonly number[]): Uint8Array[] {
  const points = [...new Set(cuts.map((c) => (buf.length === 0 ? 0 : c % (buf.length + 1))))].sort((a, b) => a - b);
  const out: Uint8Array[] = [];
  let prev = 0;
  for (const p of points) {
    out.push(buf.slice(prev, p));
    prev = p;
  }
  out.push(buf.slice(prev));
  return out;
}

describe('JSON Lines parser properties', () => {
  afterAll(() => {
    console.log(`[Jsonl PBT runs] ${JSON.stringify(runs)}`);
  });

  // Feature: storybook-intelligence, Property 8: Stream parsing is invariant to chunk boundaries
  // **Validates: Requirements 5.1, 5.3**
  it('Property 8: Stream parsing is invariant to chunk boundaries', () => {
    fc.assert(
      fc.property(
        fc.array(fc.tuple(fc.oneof(objectLineArb, noiseLineArb), fc.constantFrom('\n', '\r\n')), { maxLength: 12 }),
        fc.boolean(), // whether the final line is unterminated
        fc.array(fc.nat(), { maxLength: 30 }),
        fc.constantFrom(8, 40, BIG), // includes small limits so overflow handling is covered
        (lines, unterminated, cuts, maxLineBytes) => {
          runs.P8++;
          let text = lines.map(([l, eol]) => l + eol).join('');
          if (unterminated && lines.length > 0) text = text.slice(0, text.length - lines[lines.length - 1][1].length);
          const buf = enc.encode(text);

          const whole = new JsonlStreamParser({ maxLineBytes });
          whole.push(buf);
          whole.end();

          const split = new JsonlStreamParser({ maxLineBytes });
          for (const c of splitAt(buf, cuts)) split.push(c);
          split.end();

          const bytewise = new JsonlStreamParser({ maxLineBytes });
          for (let i = 0; i < buf.length; i++) bytewise.push(buf.slice(i, i + 1));
          bytewise.end();

          const expected = JSON.stringify(whole.events);
          return (
            JSON.stringify(split.events) === expected &&
            JSON.stringify(bytewise.events) === expected &&
            split.overflow === whole.overflow &&
            bytewise.overflow === whole.overflow
          );
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  // Feature: storybook-intelligence, Property 9: Non-runFinished noise never changes extraction
  // Noise never contains a `metadata`-typed event: a metadata event is meaningful (it supplies metrics
  // to runFinished), so it is not noise. Its behaviour is covered in jsonl.test.ts and the fixture tests.
  // **Validates: Requirements 5.2**
  it('Property 9: Non-runFinished noise never changes extraction', () => {
    fc.assert(
      fc.property(
        fc.array(noiseLineArb, { maxLength: 15 }),
        fc.option(fc.record({ marker: fc.nat(), shape: fc.nat() }), { nil: undefined }),
        fc.nat(),
        (noise, rf, position) => {
          runs.P9++;
          const lines = [...noise];
          if (rf) lines.splice(position % (lines.length + 1), 0, runFinishedLine(rf.marker, rf.shape));
          const noisy = parseStream([enc.encode(lines.join('\n'))], BIG).runFinished;
          const alone = parseStream([enc.encode(rf ? runFinishedLine(rf.marker, rf.shape) : '')], BIG).runFinished;
          return JSON.stringify(noisy) === JSON.stringify(alone) && (rf !== undefined || noisy === undefined);
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  // Feature: storybook-intelligence, Property 10: The last runFinished event wins
  // **Validates: Requirements 5.4**
  it('Property 10: The last runFinished event wins', () => {
    fc.assert(
      fc.property(
        fc.array(fc.nat(), { minLength: 1, maxLength: 8 }),
        fc.array(noiseLineArb, { maxLength: 6 }),
        (shapes, noise) => {
          runs.P10++;
          // Distinct markers: the index makes each one unique.
          const markers = shapes.map((_, i) => i + 1);
          const rfLines = shapes.map((s, i) => runFinishedLine(markers[i], s));
          const lines = [...rfLines];
          noise.forEach((n, i) => lines.splice((i * 3) % (lines.length + 1), 0, n));
          const info = extractRunFinished(parseStream([enc.encode(lines.join('\n'))], BIG).events);
          const last = markers.length;
          return info !== undefined && info.finalText === `{"m":${last}}`;
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  // Feature: storybook-intelligence, Property 11: Line-size overflow is detected exactly at the configured limit
  // **Validates: Requirements 5.9**
  it('Property 11: Line-size overflow is detected exactly at the configured limit', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 40 }),
        fc.array(fc.tuple(fc.integer({ min: 0, max: 60 }), fc.constantFrom('\n', '\r\n')), { maxLength: 8 }),
        fc.boolean(),
        fc.array(fc.nat(), { maxLength: 10 }),
        (maxLineBytes, lines, unterminated, cuts) => {
          runs.P11++;
          let text = lines.map(([len, eol]) => 'a'.repeat(len) + eol).join('');
          if (unterminated && lines.length > 0) text = text.slice(0, text.length - lines[lines.length - 1][1].length);
          const p = new JsonlStreamParser({ maxLineBytes });
          for (const c of splitAt(enc.encode(text), cuts)) p.push(c);
          p.end();
          const expected = lines.some(([len]) => len > maxLineBytes);
          return p.overflow === expected;
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });
});
