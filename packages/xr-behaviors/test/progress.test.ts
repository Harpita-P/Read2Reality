import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { AttemptOutcome, TrackedSkill } from '@wonderpages/shared';
import {
  buildActivityItems,
  buildOutcome,
  createActivitySequencer,
  createResultsStore,
  deriveProgress,
  type ProgressPlanLike,
} from '../src';

// Synthetic plan shaped like experiences/story-b817 (hen/seed spelling, calf hear-and-find),
// plus one colour and one spatial case that story-b817 does not have.
const plan: ProgressPlanLike = {
  sentences: [
    {
      sentenceId: 's1',
      entities: [{ slug: 'hen', label: 'Little Hen' }, { slug: 'nest', label: 'Nest' }],
      activities: [
        { id: 's1-a1', category: 'word-building', entitySlug: 'hen', letterSequence: { letters: 'HEN' } },
        { id: 's1-a2', category: 'word-building', entitySlug: 'seed', letterSequence: { letters: 'SEED' } },
        { id: 's1-a3', category: 'spatial-placement', subjectSlugs: ['hen'], relation: 'on', referenceSlug: 'nest' },
      ],
    },
    {
      sentenceId: 's2',
      entities: [{ slug: 'calf', label: 'Calf' }],
      activities: [
        { id: 's2-a1', category: 'sound-association', mode: 'hear-and-find', entitySlug: 'calf' },
        { id: 's2-a2', category: 'sound-association', mode: 'touch-to-hear', entitySlug: 'cow' },
        { id: 's2-a3', category: 'color-and-paint', entitySlug: 'bat', correctColor: 'black' },
      ],
    },
  ],
};
const statusOf = (rows: ReturnType<typeof deriveProgress>, word: string, skill: TrackedSkill) =>
  rows.find((r) => r.word === word && r.skill === skill);

describe('deriveProgress', () => {
  it('lists only the pairs the plan offers, all Not Practiced without outcomes', () => {
    const rows = deriveProgress(plan, []);
    expect(rows.map((r) => `${r.word}|${r.skill}`)).toEqual([
      'hen|spelling', 'seed|spelling', 'hen|spatial-understanding',
      'calf|auditory-semantic', 'bat|color-recognition',
    ]);
    expect(rows.every((r) => r.status === 'not-practiced')).toBe(true);
    expect(statusOf(rows, 'bat', 'color-recognition')?.detail).toBe('black');
    expect(statusOf(rows, 'hen', 'spelling')?.label).toBe('Little Hen');
  });

  it('plays all four skills through the sequencer, store and buildOutcome', () => {
    const store = createResultsStore();
    const items = buildActivityItems(plan.sentences);
    const seq = createActivitySequencer(items, store);
    const outcomes: AttemptOutcome[] = [];
    store.onLog((e) => {
      const it = seq.items().find((i) => i.id === e.activityId)!;
      const o = buildOutcome(it, e);
      if (o) outcomes.push(o);
    });
    const play = (id: string, fn: () => void) => {
      while (seq.current()?.id !== id) seq.skip();
      fn();
    };
    // Spatial (first in category order): wrong drop then right drop, with context.
    play('s1-a3', () => {
      seq.recordAttempt(false, { wordKey: 'hen', detail: 'on nest' });
      seq.recordAttempt(true, { wordKey: 'hen', detail: 'on nest' });
      seq.complete();
    });
    // Spelling HEN: all correct, then complete marker.
    play('s1-a1', () => {
      seq.recordAttempt(true); seq.recordAttempt(true); seq.recordAttempt(true);
      seq.complete();
    });
    // Spelling SEED: wrong first, then skipped: Needs Practice.
    play('s1-a2', () => { seq.recordAttempt(false); seq.skip(); });
    // Listen: replays are not attempts; a distractor poke is wrong for the owner.
    play('s2-a1', () => {
      seq.recordReplay(); seq.recordAttempt(false); seq.recordAttempt(true); seq.complete();
    });
    // Colour: right colour first time.
    play('s2-a3', () => { seq.recordAttempt(true, { detail: 'black' }); seq.complete(); });

    const rows = deriveProgress(plan, outcomes);
    expect(statusOf(rows, 'hen', 'spatial-understanding')).toMatchObject({ status: 'needs-practice', detail: 'on nest' });
    expect(statusOf(rows, 'hen', 'spelling')?.status).toBe('mastered');
    expect(statusOf(rows, 'seed', 'spelling')?.status).toBe('needs-practice');
    expect(statusOf(rows, 'calf', 'auditory-semantic')?.status).toBe('needs-practice');
    expect(statusOf(rows, 'bat', 'color-recognition')).toMatchObject({ status: 'mastered', detail: 'black' });
    // HEN: 3 placements + 1 completion marker; the marker is not an attempt.
    expect(outcomes.filter((o) => o.activityId === 's1-a1')).toHaveLength(4);
    expect(outcomes.find((o) => o.activityId === 's1-a1' && o.detail === 'complete')).toBeTruthy();
    expect(new Set(outcomes.map((o) => o.id)).size).toBe(outcomes.length);
    expect(store.all().find((r) => r.activityId === 's2-a1')).toMatchObject({ firstAttemptCorrect: false, incorrectAttempts: 1, attempts: 2 });
  });

  it('ignores an all-correct unfinished word, and a restart starts a new session', () => {
    const store = createResultsStore();
    const seq = createActivitySequencer(buildActivityItems(plan.sentences).filter((i) => i.id === 's1-a1'), store);
    seq.recordAttempt(true); seq.recordAttempt(true);
    const first = store.log()[0]!.sessionId;
    seq.restart();
    seq.recordAttempt(true);
    expect(store.log()[2]!.sessionId).not.toBe(first);
    const outcomes = store.log().map((e) => buildOutcome(seq.items()[0]!, e)!);
    expect(statusOf(deriveProgress(plan, outcomes), 'hen', 'spelling')?.status).toBe('not-practiced');
  });
});

describe('Property 1', () => {
  // Feature: vocabulary-tracking, Property 1: Status follows the latest counted session
  // **Validates: Requirements 2.2, 2.3, 2.4, 2.5, 2.6, 2.7**
  const sessionArb = fc.record({ correct: fc.array(fc.boolean(), { maxLength: 4 }), complete: fc.boolean() });
  const pairs: Array<{ word: string; skill: TrackedSkill; activityId: string; sentenceId: string; type: AttemptOutcome['activityType'] }> = [
    { word: 'hen', skill: 'spelling', activityId: 's1-a1', sentenceId: 's1', type: 'word-building' },
    { word: 'calf', skill: 'auditory-semantic', activityId: 's2-a1', sentenceId: 's2', type: 'sound-association' },
    { word: 'bat', skill: 'color-recognition', activityId: 's2-a3', sentenceId: 's2', type: 'color-and-paint' },
    { word: 'hen', skill: 'spatial-understanding', activityId: 's1-a3', sentenceId: 's1', type: 'spatial-placement' },
  ];
  it('holds for any sessions, order and unrelated outcomes', () => {
    fc.assert(
      fc.property(fc.constantFrom(...pairs), fc.array(sessionArb, { maxLength: 4 }), fc.nat(50), (pair, sessions, rot) => {
        const base = Date.parse('2025-01-01T00:00:00Z');
        const outcomes: AttemptOutcome[] = [];
        sessions.forEach((s, k) => {
          const mk = (i: number, correct: boolean, detail?: string): AttemptOutcome => ({
            id: `x${k}:${pair.activityId}:${i}`, sessionId: `x${k}`, activityId: pair.activityId, activityType: pair.type,
            skill: pair.skill, wordKey: pair.word, sentenceId: pair.sentenceId, correct,
            at: new Date(base + k * 100_000 + i * 1000).toISOString(), ...(detail ? { detail } : {}),
          });
          s.correct.forEach((c, i) => outcomes.push(mk(i, c)));
          if (pair.skill === 'spelling' && s.complete) outcomes.push(mk(s.correct.length, true, 'complete'));
        });
        const junk: AttemptOutcome = { ...outcomes[0] ?? { id: 'j', sessionId: 'j', activityId: 'nope', activityType: 'word-building', skill: 'spelling', sentenceId: 's1', correct: false, at: new Date(base).toISOString(), wordKey: 'zebra' }, id: 'junk', wordKey: 'zebra' };
        const input = [...outcomes, junk];
        const r = rot % input.length;
        const rotated = [...input.slice(r), ...input.slice(0, r)];

        // Reference model.
        let expected: string = 'not-practiced';
        sessions.forEach((s) => {
          const spelling = pair.skill === 'spelling';
          const incorrect = s.correct.some((c) => !c);
          const counts = incorrect || (spelling ? s.complete : s.correct.length > 0);
          if (counts) expected = incorrect ? 'needs-practice' : 'mastered';
        });
        const rows = deriveProgress(plan, rotated);
        expect(statusOf(rows, pair.word, pair.skill)?.status).toBe(expected);
        expect(rows.some((x) => x.word === 'zebra')).toBe(false);
        expect(rows).toHaveLength(5);
      }),
      { numRuns: 100 },
    );
  });
});

describe('extra verb/adjective spelling (text-only, surface form key)', () => {
  const extra: ProgressPlanLike = {
    sentences: [{
      sentenceId: 's1',
      entities: [{ slug: 'hen', label: 'Hen' }],
      activities: [
        { id: 's1-a1', category: 'word-building', letterSequence: { letters: 'PECKED' } }, // no entitySlug, no model
        { id: 's1-a2', category: 'word-building', letterSequence: { letters: 'PECK' } },
      ],
    }],
  };
  const o = (word: string, activityId: string, correct: boolean, detail?: string, n = 1): AttemptOutcome => ({
    id: `x:${activityId}:${n}`, sessionId: 'x', activityId, activityType: 'word-building', skill: 'spelling', wordKey: word,
    sentenceId: 's1', correct, at: new Date(Date.UTC(2025, 0, 1, 0, 0, n)).toISOString(), ...(detail ? { detail } : {}),
  });
  it('tracks pecked and peck as separate Spelling words with the same mastery rules', () => {
    const rows = deriveProgress(extra, [o('pecked', 's1-a1', false), o('pecked', 's1-a1', true, 'complete', 2), o('peck', 's1-a2', true, 'complete', 3)]);
    expect(rows.find((r) => r.word === 'pecked')).toMatchObject({ skill: 'spelling', status: 'needs-practice', label: 'pecked' });
    expect(rows.find((r) => r.word === 'peck')).toMatchObject({ status: 'mastered' });
  });
});
