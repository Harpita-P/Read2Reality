import { afterAll, describe, expect, it } from 'vitest';
import fc from 'fast-check';
import type { ActivityIntent } from '@wonderpages/shared';
import { activityId, deriveInteractionTypes } from '../src/planning/interaction';

const NUM_RUNS = 150;
const runCounts: Record<string, number> = { P11: 0, P12: 0 };
afterAll(() => {
  console.log(`[Interaction PBT runs] ${JSON.stringify(runCounts)}`);
});

const SLUGS = ['kitten', 'ball', 'lily', 'apple', 'basket'];
const SENTENCE_ID = 's7';

const spatial = (subjects: string[], reference: string): ActivityIntent => ({
  category: 'spatial-placement',
  subjectSlugs: subjects,
  relation: 'near',
  referenceSlug: reference,
  grounding: 'sentence',
});
const sound = (slug: string, mode: 'touch-to-hear' | 'hear-and-find'): ActivityIntent => ({
  category: 'sound-association',
  mode,
  entitySlug: slug,
  soundId: `${slug}-sound`,
  grounding: 'sentence',
});
const speak = (slug: string): ActivityIntent => ({
  category: 'see-and-speak',
  entitySlug: slug,
  word: slug,
  acceptedAnswers: [slug],
  nonverbalAlternative: { mode: 'word-cards', distractorWords: ['x'] },
  grounding: 'sentence',
});
const build = (slug: string): ActivityIntent => ({
  category: 'word-building',
  word: slug,
  entitySlug: slug,
  grounding: 'sentence',
});

type Role = 'grab' | 'poke' | 'speak' | 'build' | 'none';
const rolesArb = fc.array(fc.constantFrom<Role>('grab', 'poke', 'speak', 'build', 'none'), {
  minLength: SLUGS.length,
  maxLength: SLUGS.length,
});

function rotate<T>(xs: T[], k: number): T[] {
  if (xs.length === 0) return xs;
  const n = k % xs.length;
  return [...xs.slice(n), ...xs.slice(0, n)];
}

/** Activities realizing `roles`; `split` puts each grab entity in its own spatial activity. */
function activitiesFor(roles: readonly Role[], split: boolean, refPick: number, soundModes: boolean, rot: number): ActivityIntent[] {
  const grabbers = SLUGS.filter((_, i) => roles[i] === 'grab');
  const reference = SLUGS[refPick % SLUGS.length]!;
  const out: ActivityIntent[] = [];
  if (grabbers.length > 0) {
    const refFor = (subjects: string[]): string => (subjects.includes(reference) ? 'table' : reference);
    if (split) for (const g of grabbers) out.push(spatial([g], refFor([g])));
    else out.push(spatial(grabbers, refFor(grabbers)));
  }
  SLUGS.forEach((slug, i) => {
    if (roles[i] === 'poke') {
      out.push(sound(slug, 'touch-to-hear'));
      if (soundModes) out.push(sound(slug, 'hear-and-find'));
    }
    if (roles[i] === 'speak') out.push(speak(slug));
    if (roles[i] === 'build') out.push(build(slug));
  });
  return rotate(out, rot);
}

describe('deriveInteractionTypes properties', () => {
  // Feature: scene-interaction-planner, Property 11: Interaction type derivation follows the grab/poke/none precedence with no false conflict
  it('Property 11: Interaction type derivation follows the grab/poke/none precedence with no false conflict', () => {
    fc.assert(
      fc.property(rolesArb, fc.boolean(), fc.nat({ max: 20 }), fc.boolean(), fc.nat({ max: 20 }), (roles, split, refPick, modes, rot) => {
        runCounts.P11!++;
        const activities = activitiesFor(roles, split, refPick, modes, rot);
        const result = deriveInteractionTypes({ sentenceId: SENTENCE_ID, visibleEntitySlugs: SLUGS, activities });
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        SLUGS.forEach((slug, i) => {
          const expected = roles[i] === 'grab' ? 'grab' : roles[i] === 'poke' ? 'poke' : 'none';
          expect(result.types.get(slug)).toBe(expected);
        });
      }),
      { numRuns: NUM_RUNS },
    );
  });

  // Feature: scene-interaction-planner, Property 12: Conflicting interaction requirements are always rejected, never resolved by substitution
  it('Property 12: Conflicting interaction requirements are always rejected, never resolved by substitution', () => {
    fc.assert(
      fc.property(
        rolesArb,
        fc.integer({ min: 0, max: SLUGS.length - 1 }),
        fc.boolean(),
        fc.boolean(),
        fc.nat({ max: 20 }),
        fc.nat({ max: 20 }),
        (roles, conflicted, split, modes, refPick, rot) => {
          runCounts.P12!++;
          const base = activitiesFor(roles.map((r, i) => (i === conflicted ? 'none' : r)), split, refPick, modes, 0);
          const slug = SLUGS[conflicted]!;
          const activities = rotate([...base, spatial([slug], 'table'), sound(slug, 'touch-to-hear')], rot);
          const result = deriveInteractionTypes({ sentenceId: SENTENCE_ID, visibleEntitySlugs: SLUGS, activities });
          expect(result.ok).toBe(false);
          if (result.ok) return;
          expect('types' in result).toBe(false); // nothing was substituted
          const mine = result.conflicts.find((c) => c.entitySlug === slug);
          expect(mine).toBeDefined();
          expect(mine!.sentenceId).toBe(SENTENCE_ID);
          const expectedIds = activities
            .map((a, i) => ({ a, id: activityId(SENTENCE_ID, i) }))
            .filter(({ a }) => (a.category === 'spatial-placement' && a.subjectSlugs.includes(slug)) || (a.category === 'sound-association' && a.entitySlug === slug))
            .map(({ id }) => id);
          expect(mine!.activityIds).toEqual(expectedIds);
          // every reported conflict is a real one: the entity needs both grab and poke
          for (const c of result.conflicts) {
            const needs = (cat: string) =>
              activities.some((a, i) => c.activityIds.includes(activityId(SENTENCE_ID, i)) && a.category === cat);
            expect(needs('spatial-placement') && needs('sound-association')).toBe(true);
          }
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });
});

describe('deriveInteractionTypes examples', () => {
  it('a see-and-speak alone leaves its target at none', () => {
    const r = deriveInteractionTypes({ sentenceId: 's1', visibleEntitySlugs: ['kitten'], activities: [speak('kitten')] });
    expect(r.ok && r.types.get('kitten')).toBe('none');
  });
  it('see-and-speak plus a sound target resolves to poke without conflict', () => {
    const r = deriveInteractionTypes({ sentenceId: 's1', visibleEntitySlugs: ['kitten'], activities: [speak('kitten'), sound('kitten', 'hear-and-find')] });
    expect(r.ok && r.types.get('kitten')).toBe('poke');
  });
  it('the reference of a spatial placement gets no requirement', () => {
    const r = deriveInteractionTypes({ sentenceId: 's1', visibleEntitySlugs: ['ball', 'kitten'], activities: [spatial(['ball'], 'kitten')] });
    expect(r.ok && [r.types.get('ball'), r.types.get('kitten')]).toEqual(['grab', 'none']);
  });
});
