import { afterAll, describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { createEntityRegistry } from './EntityRegistry';

const NUM_RUNS = 100;

/** Actual predicate invocations per property, incremented inside each property body. */
const runCounts: Record<string, number> = {};
function counter(name: string): () => void {
  runCounts[name] = 0;
  return () => {
    runCounts[name]++;
  };
}

// ---------------------------------------------------------------------------
// Generators
// ---------------------------------------------------------------------------

/** Arbitrary strings: ASCII, unicode, punctuation, and empty/degenerate. */
const anySlug = fc.oneof(
  fc.string(),
  fc.string({ unit: 'grapheme' }),
  fc.fullUnicodeString(),
  fc.constantFrom('', '   ', '!!!', 'Dragon', 'dragon', 'Red Apple', 'red-apple', 'a-2', 'a', 'A'),
);

/** Small-alphabet slugs so sanitization collisions (case, separators, suffix lookalikes) are frequent. */
const collidingSlug = fc
  .array(fc.constantFrom('a', 'A', 'b', '2', '-', ' ', '_', '!', 'é'), { maxLength: 6 })
  .map((chars) => chars.join(''));

const slugArbitrary = fc.oneof(anySlug, collidingSlug);

const CASE_VARIANTS: Array<(w: string) => string> = [
  (w) => w,
  (w) => w.toUpperCase(),
  (w) => w[0].toUpperCase() + w.slice(1),
];
const SEPARATORS = ['-', ' ', '_', '--', ' - ', '!', '..'];

/** Builds a slug from words joined by a separator, in a case variant. */
const variantSlug = (words: string[], caseIdx: number, sepIdx: number, pad: string): string =>
  pad + words.map(CASE_VARIANTS[caseIdx]).join(SEPARATORS[sepIdx]) + pad;

/** Two distinct slugs that canonicalize to the same kebab-case key. */
const collidingPair = fc
  .record({
    words: fc.array(fc.stringMatching(/^[a-z]{1,6}$/), { minLength: 1, maxLength: 3 }),
    a: fc.record({
      c: fc.nat(CASE_VARIANTS.length - 1),
      s: fc.nat(SEPARATORS.length - 1),
      p: fc.constantFrom('', ' ', '-'),
    }),
    b: fc.record({
      c: fc.nat(CASE_VARIANTS.length - 1),
      s: fc.nat(SEPARATORS.length - 1),
      p: fc.constantFrom('', ' ', '-'),
    }),
  })
  .map(({ words, a, b }) => [
    variantSlug(words, a.c, a.s, a.p),
    variantSlug(words, b.c, b.s, b.p),
  ])
  .filter(([x, y]) => x !== y);

/** Canonical key as expected from the documented algorithm (base for first assignment). */
const canonicalKey = (s: string): string => {
  const r = s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return r.length === 0 ? 'entity' : r;
};

describe('EntityRegistry properties', () => {
  afterAll(() => {
    console.log(`[EntityRegistry PBT runs] ${JSON.stringify(runCounts)}`);
  });

  it('P1: resolved IDs are distinct while all slugs are active', () => {
    const tick = counter('P1');
    // Feature: xr-runtime-foundation, Property 1: Entity ID uniqueness invariant
    fc.assert(
      fc.property(
        fc.oneof(
          fc.uniqueArray(slugArbitrary, { maxLength: 30 }),
          fc.uniqueArray(collidingSlug, { maxLength: 30 }),
        ),
        (slugs) => {
          tick();
          const registry = createEntityRegistry();
          const ids = slugs.map((s) => registry.resolve(s));
          expect(new Set(ids).size).toBe(slugs.length);
          expect(registry.activeIds().size).toBe(slugs.length);
        },
      ),
      { numRuns: NUM_RUNS },
    );
    expect(runCounts.P1).toBeGreaterThanOrEqual(NUM_RUNS);
  });

  it('P2: repeated resolve of the same slug returns the same ID', () => {
    const tick = counter('P2');
    // Feature: xr-runtime-foundation, Property 2: Entity ID slug-derivation determinism
    fc.assert(
      fc.property(slugArbitrary, fc.integer({ min: 2, max: 20 }), (slug, n) => {
        tick();
        const registry = createEntityRegistry();
        const first = registry.resolve(slug);
        for (let i = 0; i < n; i++) {
          expect(registry.resolve(slug)).toBe(first);
        }
      }),
      { numRuns: NUM_RUNS },
    );
    expect(runCounts.P2).toBeGreaterThanOrEqual(NUM_RUNS);
  });

  it('P3: ID is unchanged after deactivate + activate, even with colliding slugs resolved in between', () => {
    const tick = counter('P3');
    // Feature: xr-runtime-foundation, Property 3: Entity ID stability round-trip
    fc.assert(
      fc.property(
        slugArbitrary,
        fc.array(slugArbitrary, { maxLength: 10 }),
        (slug, others) => {
          tick();
          const registry = createEntityRegistry();
          const id = registry.resolve(slug);
          registry.deactivate(slug);
          // Others include slugs colliding with `slug` on canonical key, plus its case variants.
          const colliders = [slug.toUpperCase(), ` ${slug} `, `${slug}-2`, canonicalKey(slug)];
          const between = [...others, ...colliders].filter((s) => s !== slug);
          const betweenIds = between.map((s) => registry.resolve(s));
          expect(betweenIds).not.toContain(id);
          registry.activate(slug);
          expect(registry.resolve(slug)).toBe(id);
          expect(registry.activeIds().has(id)).toBe(true);
          for (const s of between) registry.resolve(s);
          expect(registry.resolve(slug)).toBe(id);
        },
      ),
      { numRuns: NUM_RUNS },
    );
    expect(runCounts.P3).toBeGreaterThanOrEqual(NUM_RUNS);
  });

  it('P4: ID is unchanged after N no-op frame ticks', () => {
    const tick = counter('P4');
    // Feature: xr-runtime-foundation, Property 4: Entity ID render-frame idempotence
    fc.assert(
      fc.property(slugArbitrary, fc.integer({ min: 1, max: 500 }), (slug, n) => {
        tick();
        const registry = createEntityRegistry();
        const id = registry.resolve(slug);
        for (let i = 0; i < n; i++) {
          registry.activeIds();
          if (registry.resolve(slug) !== id) throw new Error(`ID changed at frame ${i}`);
        }
        expect(registry.resolve(slug)).toBe(id);
        expect(registry.activeIds().has(id)).toBe(true);
        expect(registry.activeIds().size).toBe(1);
      }),
      { numRuns: NUM_RUNS },
    );
    expect(runCounts.P4).toBeGreaterThanOrEqual(NUM_RUNS);
  });

  it('P13: colliding slugs get distinct IDs; reactivating the first keeps its base key', () => {
    const tick = counter('P13');
    // Feature: xr-runtime-foundation, Property 13: Collision-safe entity ID assignment
    fc.assert(
      fc.property(collidingPair, ([first, second]) => {
        tick();
        expect(canonicalKey(first)).toBe(canonicalKey(second));
        const base = canonicalKey(first);
        const registry = createEntityRegistry();

        const idFirst = registry.resolve(first);
        const idSecond = registry.resolve(second);
        expect(idFirst).toBe(base);
        expect(idSecond).not.toBe(idFirst);
        expect(idSecond).toBe(`${base}-2`);
        expect(registry.activeIds().size).toBe(2);

        registry.deactivate(first);
        expect(registry.resolve(first)).toBe(base);
        registry.activate(first);
        expect(registry.resolve(first)).toBe(base);
        expect(registry.resolve(second)).toBe(`${base}-2`);
        expect(registry.activeIds().size).toBe(2);
      }),
      { numRuns: NUM_RUNS },
    );
    expect(runCounts.P13).toBeGreaterThanOrEqual(NUM_RUNS);
  });
});
