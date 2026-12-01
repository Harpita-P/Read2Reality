import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { createReadingTracker, type TranscriptInput } from '../src';

const statuses = (t: ReturnType<typeof createReadingTracker>) => t.snapshot().words.map((w) => w.status);
const say = (text: string, segmentId = 's1', final = true): TranscriptInput => ({ text, segmentId, final });

describe('ReadingTracker', () => {
  it('marks "their" red for "they", then green and advances on "their"', () => {
    const t = createReadingTracker('Their hens sleep.');
    const a = t.feed(say('they', 's1'));
    expect(a.events).toEqual([{ type: 'mismatch', index: 0 }]);
    expect(statuses(t)).toEqual(['incorrect', 'pending', 'pending']);
    expect(a.state.currentIndex).toBe(0);
    const b = t.feed(say('their', 's2'));
    expect(b.events).toEqual([{ type: 'matched', index: 0 }]);
    expect(statuses(t)).toEqual(['correct', 'pending', 'pending']);
    expect(b.state.currentIndex).toBe(1);
  });

  it('ignores case and punctuation, keeps original spans, and compares apostrophes consistently', () => {
    const text = 'It\u2019s a "Big" day!';
    const t = createReadingTracker(text);
    t.feed(say('its A BIG, day', 's1'));
    const s = t.snapshot();
    expect(s.complete).toBe(true);
    expect(s.words.map((w) => text.slice(w.start, w.end))).toEqual(['It\u2019s', 'a', 'Big', 'day']);
  });

  it('does not judge the unstable last partial word and judges each word once as partials grow', () => {
    const t = createReadingTracker('the cat sat');
    expect(t.feed(say('the', 's1', false)).events).toEqual([]);
    expect(statuses(t)).toEqual(['pending', 'pending', 'pending']);
    expect(t.feed(say('the ca', 's1', false)).events).toEqual([{ type: 'matched', index: 0 }]);
    // Revision of the unstable word, then growth: no red for the revised "ca".
    expect(t.feed(say('the cat sa', 's1', false)).events).toEqual([{ type: 'matched', index: 1 }]);
    // A revised, already-consumed word is not re-judged.
    expect(t.feed(say('a cat sa', 's1', false)).events).toEqual([]);
    expect(statuses(t)).toEqual(['correct', 'correct', 'pending']);
  });

  it('commit after partials does not double count', () => {
    const t = createReadingTracker('the cat sat');
    t.feed(say('the cat', 's1', false));
    const c = t.feed(say('the cat sat', 's1', true));
    expect(c.events).toEqual([
      { type: 'matched', index: 1 },
      { type: 'matched', index: 2 },
      { type: 'complete' },
    ]);
    expect(c.state.complete).toBe(true);
  });

  it('a new segment starts a fresh consumed count', () => {
    const t = createReadingTracker('the cat sat');
    t.feed(say('the', 's1', true));
    t.feed(say('cat', 's2', true));
    expect(t.snapshot().currentIndex).toBe(2);
  });

  it('silence changes nothing; repeated wrong word emits once; later correct word turns green', () => {
    const t = createReadingTracker('red fox');
    expect(t.feed(say('', 's1')).events).toEqual([]);
    t.feed(say('dog', 's1'));
    expect(t.feed(say('dog dog', 's1')).events).toEqual([]);
    t.feed(say('red', 's2'));
    expect(statuses(t)).toEqual(['correct', 'pending']);
  });

  it('emits complete once and reset clears state', () => {
    const t = createReadingTracker('hi there');
    expect(t.feed(say('hi there', 's1')).events.at(-1)).toEqual({ type: 'complete' });
    expect(t.feed(say('more', 's2')).events).toEqual([]);
    t.reset();
    expect(t.snapshot()).toMatchObject({ currentIndex: 0, complete: false });
  });
});

const word = fc.constantFrom('the', 'cat', 'sat', 'on', 'a', 'mat', 'they', 'their', 'dog', 'Cat,');
const sentence = fc.array(word, { minLength: 1, maxLength: 6 }).map((w) => w.join(' ') + '.');
const feeds = fc.array(
  fc.record({
    text: fc.array(word, { maxLength: 6 }).map((w) => w.join(' ')),
    segmentId: fc.constantFrom('a', 'b', 'c'),
    final: fc.boolean(),
  }),
  { maxLength: 12 },
);

describe('ReadingTracker properties', () => {
  // Feature: live-speech-reading, Property 1: No advance without a match
  it('Property 1: position only advances on a match; complete only when all words are matched', () => {
    fc.assert(
      fc.property(sentence, feeds, (text, seq) => {
        const t = createReadingTracker(text);
        for (const f of seq) {
          const before = t.snapshot().currentIndex;
          const { state, events } = t.feed(f);
          const matched = events.filter((e) => e.type === 'matched').length;
          expect(state.currentIndex - before).toBe(matched);
          if (events.some((e) => e.type === 'complete')) {
            expect(state.words.every((w) => w.status === 'correct')).toBe(true);
          }
          expect(state.words.slice(0, state.currentIndex).every((w) => w.status === 'correct')).toBe(true);
        }
      }),
      { numRuns: 200 },
    );
  });

  // Feature: live-speech-reading, Property 2: Replay is idempotent
  it('Property 2: replaying every transcript again leaves state unchanged', () => {
    fc.assert(
      fc.property(sentence, feeds, (text, seq) => {
        const t = createReadingTracker(text);
        for (const f of seq) t.feed(f);
        const once = t.snapshot();
        for (const f of seq) t.feed(f);
        expect(t.snapshot()).toEqual(once);
      }),
      { numRuns: 200 },
    );
  });
});
