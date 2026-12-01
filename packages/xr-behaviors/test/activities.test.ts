import { describe, expect, it } from 'vitest';
import {
  buildActivityItems,
  createActivitySequencer,
  createResultsStore,
  resultsStorageKey,
  scrambleLetters,
  checkRelation,
  snapTarget,
  type PlanSentenceLike,
  type StorageLike,
} from '../src/activities';

const plan: PlanSentenceLike[] = [
  {
    sentenceId: 's1',
    activities: [
      { id: 'a-color', category: 'color-and-paint', entitySlug: 'bat' },
      { id: 'a-legacy', category: 'see-and-speak', entitySlug: 'hen' },
      { id: 'a-find', category: 'sound-association', mode: 'hear-and-find', entitySlug: 'rooster' },
      { id: 'a-touch', category: 'sound-association', mode: 'touch-to-hear', entitySlug: 'cow' },
    ],
  },
  {
    sentenceId: 's2',
    activities: [
      { id: 'a-word1', category: 'word-building', letterSequence: { letters: 'nest' } },
      { id: 'a-spatial', category: 'spatial-placement', subjectSlugs: ['hen'], referenceSlug: 'nest' },
      { id: 'a-word2', category: 'word-building', letterSequence: { letters: 'barn' } },
    ],
  },
];

function memoryStorage(initial: Record<string, string> = {}): StorageLike & { data: Record<string, string> } {
  const data = { ...initial };
  return {
    data,
    getItem: (k) => (k in data ? data[k]! : null),
    setItem: (k, v) => { data[k] = v; },
    removeItem: (k) => { delete data[k]; },
  };
}

describe('activity sequencer', () => {
  it('orders by category, keeps plan order, skips legacy and touch-to-hear', () => {
    const ids = buildActivityItems(plan).map((i) => i.id);
    expect(ids).toEqual(['a-spatial', 'a-word1', 'a-word2', 'a-find', 'a-color']);
  });

  it('reports progress, records skip and complete results, and finishes', () => {
    const seq = createActivitySequencer(buildActivityItems(plan));
    expect(seq.progress().label).toBe('Activity 1 of 5');
    seq.recordAttempt();
    seq.recordAttempt();
    seq.recordReplay();
    const done = seq.complete()!;
    expect(done).toMatchObject({ activityId: 'a-spatial', attempts: 2, completed: true });
    expect(done.assistance).toEqual({ skips: 0, hints: 0, replays: 1 });
    const skipped = seq.skip()!;
    expect(skipped).toMatchObject({ activityId: 'a-word1', completed: false });
    expect(skipped.assistance.skips).toBe(1);
    seq.back();
    expect(seq.current()!.id).toBe('a-word1');
    seq.restart();
    while (!seq.isFinished()) seq.complete();
    expect(seq.progress()).toMatchObject({ index: 5, total: 5 });
    expect(seq.results().map((r) => r.activityId)).toContain('a-color');
  });
});

describe('results store', () => {
  it('round-trips the latest page session', () => {
    const storage = memoryStorage();
    const a = createResultsStore({ storage });
    a.start({ activityId: 'x', activityType: 'word-building', sentenceId: 's1', targetWord: 'nest' });
    a.attempt('x');
    a.complete('x');
    a.save('book', 'page-1');
    const b = createResultsStore({ storage });
    expect(b.load('book', 'page-1')).toEqual(a.all());
  });

  it('discards corrupt or malformed stored data and starts empty', () => {
    const key = resultsStorageKey('book', 'page-1');
    for (const bad of ['{not json', JSON.stringify({ bookId: 'book', pageId: 'page-1', results: [{ nope: 1 }] })]) {
      const storage = memoryStorage({ [key]: bad });
      const store = createResultsStore({ storage });
      expect(store.load('book', 'page-1')).toEqual([]);
      expect(storage.data[key]).toBeUndefined();
    }
  });
});

describe('letters and relations', () => {
  it('never returns the solved order, even for an RNG that does not move anything', () => {
    for (const word of ['nest', 'moo', 'oo', 'ab']) {
      const out = scrambleLetters(word, () => 0.999999);
      expect(out.map((l) => l.index)).not.toEqual(Array.from(word, (_, i) => i));
      if (new Set(word).size > 1) expect(out.map((l) => l.letter).join('')).not.toBe(word);
    }
  });

  it('judges on and inside and snaps to top-center / interior', () => {
    const nest = { min: { x: 0, y: 0, z: 0 }, max: { x: 0.4, y: 0.2, z: 0.4 } };
    const hen = { min: { x: 0.05, y: 0.19, z: 0.05 }, max: { x: 0.35, y: 0.5, z: 0.35 } };
    expect(checkRelation('on', hen, nest)).toBe(true);
    expect(checkRelation('on', { ...hen, min: { ...hen.min, y: 1 }, max: { ...hen.max, y: 1.3 } }, nest)).toBe(false);
    expect(snapTarget('on', nest, hen)).toEqual({ x: 0.2, y: 0.2 + 0.155, z: 0.2 });
    expect(snapTarget('inside', nest, hen).y).toBeCloseTo(0.155);
  });
});
