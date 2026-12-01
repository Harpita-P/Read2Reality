import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
  assignLetter,
  assignToReferences,
  checkRelation,
  emptySlots,
  hintSlot,
  isWordComplete,
  placeInSlot,
  removeFromSlot,
  slotStatus,
  type ActivityRelation,
  type Box,
  type Placed,
} from '../src/activities';

const NUM_RUNS = 200;

describe('activity pure logic properties', () => {
  // Feature: interactive-vocabulary-activities, Property 1: Letter blocks always complete the word
  // **Validates: Requirements 5.3, 5.5, 5.6**
  it('Property 1: letter blocks always complete the word', () => {
    const wordArb = fc.stringMatching(/^[a-e]{2,8}$/);
    fc.assert(
      fc.property(
        wordArb,
        fc.infiniteStream(fc.nat()),
        fc.constantFrom('x', 'z', 'q'),
        (word, stream, foreign) => {
          // A random permutation of the letters via sorting on random keys.
          const keys = stream.take(word.length);
          const blocks = Array.from(word)
            .map((letter) => ({ letter, k: keys.next().value as number }))
            .sort((a, b) => a.k - b.k)
            .map((b) => b.letter);

          let state = emptySlots(word);
          expect(assignLetter(state, foreign)).toBeUndefined();
          for (const letter of blocks) {
            const slot = assignLetter(state, letter);
            expect(slot).toBeDefined();
            expect(slotStatus(state, slot!)).toBe('empty');
            state = placeInSlot(state, slot!, letter);
            expect(slotStatus(state, slot!)).toBe('correct');
          }
          expect(isWordComplete(state)).toBe(true);
          // Nothing is left to place once the word is complete.
          expect(Array.from(word).every((l) => assignLetter(state, l) === undefined)).toBe(true);

          // Wrong placements are allowed and recoverable: park a foreign letter, it blocks
          // completion, and removing it lets the right letter finish the word.
          let messy = removeFromSlot(state, 0);
          messy = placeInSlot(messy, 0, foreign);
          expect(slotStatus(messy, 0)).toBe('incorrect');
          expect(isWordComplete(messy)).toBe(false);
          expect(hintSlot(messy)).toBe(0);
          messy = placeInSlot(removeFromSlot(messy, 0), 0, word[0]!);
          expect(isWordComplete(messy)).toBe(true);
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  // Feature: interactive-vocabulary-activities, Property 2: Grouping is one subject per reference
  // **Validates: Requirements 4.2, 4.4**
  it('Property 2: grouping is one subject per reference', () => {
    const f = (min: number, max: number) => fc.double({ min, max, noNaN: true, noDefaultInfinity: true });
    const boxArb: fc.Arbitrary<Box> = fc
      .record({ x: f(-1, 1), y: f(0, 1), z: f(-1, 1), w: f(0.05, 0.6), h: f(0.05, 0.6), d: f(0.05, 0.6) })
      .map(({ x, y, z, w, h, d }) => ({ min: { x, y, z }, max: { x: x + w, y: y + h, z: z + d } }));
    const placedArb = (prefix: string) =>
      fc.array(boxArb, { minLength: 1, maxLength: 6 }).map((boxes): Placed[] =>
        boxes.map((box, i) => ({ id: `${prefix}${i}`, box })));
    const relationArb = fc.constantFrom<ActivityRelation>(
      'on', 'inside', 'near', 'beside', 'under', 'above', 'in-front-of', 'behind', 'grouped-with',
    );

    fc.assert(
      fc.property(placedArb('s'), placedArb('r'), relationArb, (subjects, references, relation) => {
        const { assignments, unassignedSubjectIds } = assignToReferences(subjects, references, relation);
        const refs = assignments.map((a) => a.referenceId);
        const subs = assignments.map((a) => a.subjectId);
        expect(new Set(refs).size).toBe(refs.length);
        expect(new Set(subs).size).toBe(subs.length);
        expect(assignments.length + unassignedSubjectIds.length).toBe(subjects.length);
        for (const a of assignments) {
          const s = subjects.find((p) => p.id === a.subjectId)!;
          const r = references.find((p) => p.id === a.referenceId)!;
          expect(checkRelation(relation, s.box, r.box)).toBe(true);
        }
      }),
      { numRuns: NUM_RUNS },
    );
  });
});
