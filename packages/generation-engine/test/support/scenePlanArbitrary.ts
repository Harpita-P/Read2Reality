/* eslint-disable @typescript-eslint/no-explicit-any */
// Test infrastructure for the scene-interaction-planner validator tests.
// A fixed hand-written StorybookAnalysis, a fast-check arbitrary for VALID ScenePlanIntent objects
// over it, and single-fault injectors (with expected issue codes, and where useful a matching
// "control" mutation that must still validate).
//
// Design notes for the generator (kept so injectors can rely on them):
//  - sentence 0 (s1) always holds a see-and-speak, sentence 1 (s2) holds the ONLY activity that may
//    use affordance-gated relations (index 0, spatial-placement) plus a word-building, sentence 2
//    (s3) holds a sound-association. Placement overrides and every other spatial activity use only
//    ungated relations, so injectors can edit affordances without side effects elsewhere.
//  - at most 4 activities per sentence and at most 2 extra visible entities, so injectors can append
//    one fresh activity and always find an entity that is not visible in sentence 0.
import fc from 'fast-check';
import type {
  PlanValidationIssueCode,
  ScenePlanIntent,
  SpatialRelation,
  StorybookAnalysis,
} from '@wonderpages/shared';

// ---------------------------------------------------------------------------
// Fixed analysis
// ---------------------------------------------------------------------------

export const ENTITY_SLUGS = ['kitten', 'ball', 'lily', 'apple', 'basket', 'table'] as const;
export type Slug = (typeof ENTITY_SLUGS)[number];

export const ENTITY_KIND: Record<Slug, 'character' | 'object'> = {
  kitten: 'character',
  ball: 'object',
  lily: 'character',
  apple: 'object',
  basket: 'object',
  table: 'object',
};

const SENTENCE_ENTITIES: Slug[][] = [
  ['kitten', 'ball'],
  ['lily', 'apple', 'basket'],
  ['kitten', 'ball', 'table', 'basket'],
  ['lily', 'apple', 'kitten'],
];

const SENTENCE_TEXT = [
  'The orange kitten, a happy cat, sees a red ball.',
  'Lily picks a green apple from the basket.',
  'The kitten says meow and the ball rolls near the table and the basket.',
  'Lily gives the apple to the kitten.',
];

const ENTITY_LABEL: Record<Slug, string> = {
  kitten: 'Orange Kitten',
  ball: 'Red Ball',
  lily: 'Lily',
  apple: 'Green Apple',
  basket: 'Basket',
  table: 'Table',
};

const VOCAB: Array<{ word: string; sentences: number[]; entity: Slug }> = [
  { word: 'kitten', sentences: [1, 3, 4], entity: 'kitten' },
  { word: 'cat', sentences: [1], entity: 'kitten' },
  { word: 'meow', sentences: [3], entity: 'kitten' },
  { word: 'ball', sentences: [1, 3], entity: 'ball' },
  { word: 'lily', sentences: [2, 4], entity: 'lily' },
  { word: 'apple', sentences: [2, 4], entity: 'apple' },
  { word: 'basket', sentences: [2, 3], entity: 'basket' },
  { word: 'table', sentences: [3], entity: 'table' },
];

export const VOCAB_WORDS: readonly string[] = VOCAB.map((v) => v.word);

export const ANALYSIS: StorybookAnalysis = {
  schemaVersion: 'storybook-analysis.v1',
  sentences: SENTENCE_TEXT.map((text, i) => ({
    id: `s${i + 1}`,
    index: i,
    text,
    sourceRange: { start: 0, end: text.length },
    entitySlugs: [...SENTENCE_ENTITIES[i]!],
    actions: [],
  })),
  entities: ENTITY_SLUGS.map((slug) => {
    const sentenceIds = SENTENCE_ENTITIES.map((es, i) => (es.includes(slug) ? `s${i + 1}` : '')).filter((x) => x);
    return {
      slug,
      label: ENTITY_LABEL[slug],
      kind: ENTITY_KIND[slug],
      visualDescription: `a ${slug}`,
      descriptionSource: 'text' as const,
      firstSentenceId: sentenceIds[0]!,
      sentenceIds,
    };
  }),
  vocabulary: VOCAB.map((v) => ({
    word: v.word,
    sentenceIds: v.sentences.map((n) => `s${n}`),
    entitySlugs: [v.entity],
  })),
  warnings: [],
};

const wordsLinked = (slug: Slug): string[] => VOCAB.filter((v) => v.entity === slug).map((v) => v.word);
const sentenceWords = (i: number): string[] => VOCAB.filter((v) => v.sentences.includes(i + 1)).map((v) => v.word);

// ---------------------------------------------------------------------------
// Constants for valid generation
// ---------------------------------------------------------------------------

const ANCHORS = ['left', 'center', 'right', 'front-left', 'front-center', 'front-right'] as const;
const UNGATED: SpatialRelation[] = ['near', 'beside', 'above', 'in-front-of', 'behind'];
const CATEGORIES = ['animal', 'toy', 'food', 'vehicle', 'clothing', 'furniture', 'nature', 'person', 'place', 'object'] as const;

/** Extra spoken variants per target entity. None names another entity or occurs in a recall prompt. */
const EXTRA_ANSWERS: Record<Slug, string[]> = {
  kitten: ['kitty', 'kitty-cat', 'little cat', "kit's", 'baby kitten'],
  ball: ['red ball', 'round ball', 'bouncy ball'],
  lily: ['girl', 'little girl'],
  apple: ['green apple', 'fruit', 'yummy apple'],
  basket: ['wicker basket', 'box'],
  table: ['desk', 'wooden table'],
};

export const ASSET_PROMPTS = [
  'A small orange kitten with big green eyes, soft cartoon style',
  'A bright red rubber ball with a white stripe',
  'A girl in a yellow raincoat, friendly cartoon style',
  'A shiny green apple with a short brown stem',
  'A woven wicker basket with a curved handle',
  'A small round wooden table with four legs',
];
const SOUND_PROMPTS = ['A soft happy kitten meow', 'A rubber ball bouncing twice on a wooden floor'];

// ---------------------------------------------------------------------------
// Generation parameters
// ---------------------------------------------------------------------------

const affParamArb = fc.record({
  h: fc.integer({ min: 5, max: 45 }),
  container: fc.boolean(),
  surface: fc.boolean(),
  clearance: fc.option(fc.integer({ min: 0, max: 60 }), { nil: undefined }),
  elevation: fc.option(fc.integer({ min: 0, max: 60 }), { nil: undefined }),
});

const sentenceParamArb = fc.record({
  mask: fc.array(fc.boolean(), { minLength: 6, maxLength: 6 }),
  rs: fc.array(fc.nat({ max: 10_000 }), { minLength: 60, maxLength: 60 }),
  optional: fc.array(fc.boolean(), { minLength: 4, maxLength: 4 }),
});

const paramsArb = fc.record({
  affs: fc.array(affParamArb, { minLength: 6, maxLength: 6 }),
  anchors: fc.array(fc.integer({ min: 0, max: 5 }), { minLength: 6, maxLength: 6 }),
  sentences: fc.array(sentenceParamArb, { minLength: 4, maxLength: 4 }),
  kittenSoundWord: fc.boolean(),
  durations: fc.tuple(
    fc.double({ min: 0.5, max: 10, noNaN: true }),
    fc.double({ min: 0.5, max: 10, noNaN: true }),
  ),
  assetPicks: fc.array(fc.nat({ max: 10 }), { minLength: 6, maxLength: 6 }),
  // properName: 0 = omitted, 1 = explicit false, 2 = true. Only Lily (label "Lily", a character named
  // verbatim in her sentences) may be true; "Orange Kitten" never occurs verbatim, so it stays false.
  properNames: fc.array(fc.nat({ max: 2 }), { minLength: 6, maxLength: 6 }),
});
type ParamsT = typeof paramsArb extends fc.Arbitrary<infer P> ? P : never;

function makeRng(values: readonly number[]) {
  let i = 0;
  return { next: (): number => values[i++ % values.length]! };
}
type Rng = ReturnType<typeof makeRng>;
const pick = <T>(rng: Rng, xs: readonly T[]): T => xs[rng.next() % xs.length]!;

interface AffInfo {
  height: number;
  container: boolean;
  surface: boolean;
  clearance?: number;
  elevation?: number;
}

/** Relations (including gated ones) valid for every subject against the reference. Mirrors the spec. */
export function allowedRelations(
  affs: Record<string, AffInfo>,
  subjects: readonly string[],
  reference: string,
  gated: boolean,
): SpatialRelation[] {
  const out: SpatialRelation[] = [...UNGATED];
  if (!gated) return out;
  const ref = affs[reference]!;
  const maxH = Math.max(...subjects.map((s) => affs[s]!.height));
  if (ref.container) out.push('inside');
  if (ref.surface) out.push('on');
  if (ref.surface && (ref.clearance ?? ref.elevation ?? 0) >= maxH) out.push('under');
  if ((ref.elevation ?? 0) >= maxH) out.push('below');
  if (ENTITY_KIND[reference as Slug] === 'character') out.push('give-to');
  return out;
}

/** The only entity whose proper-name flag may be true in {@link ANALYSIS}. */
export const PROPER_NAME_SLUG: Slug = 'lily';

function properNameField(slug: Slug, choice: number): { properName?: boolean } {
  if (choice === 0) return {};
  if (choice === 1 || slug !== PROPER_NAME_SLUG) return { properName: false };
  return { properName: true };
}

/** Whether `intent` flags the entity as a proper name (omitted counts as false). */
export const isProperName = (intent: any, slug: string): boolean =>
  intent.entityAffordances.find((a: any) => a.slug === slug)?.properName === true;

function buildIntent(p: ParamsT): ScenePlanIntent {
  const affInfo: Record<string, AffInfo> = {};
  const entityAffordances = ENTITY_SLUGS.map((slug, i) => {
    const a = p.affs[i]!;
    affInfo[slug] = {
      height: a.h / 100,
      container: a.container,
      surface: a.surface,
      ...(a.clearance !== undefined ? { clearance: a.clearance / 100 } : {}),
      ...(a.elevation !== undefined ? { elevation: a.elevation / 100 } : {}),
    };
    return {
      slug,
      heightMeters: a.h / 100,
      kind: ENTITY_KIND[slug],
      affordances: [...(a.container ? ['container'] : []), ...(a.surface ? ['surface'] : [])],
      ...(a.clearance !== undefined ? { clearanceMeters: a.clearance / 100 } : {}),
      ...(a.elevation !== undefined ? { elevationMeters: a.elevation / 100 } : {}),
      ...properNameField(slug, p.properNames[i]!),
    };
  });

  const defaultPlacements: Record<string, unknown> = {};
  ENTITY_SLUGS.forEach((slug, i) => {
    defaultPlacements[slug] = { kind: 'anchor', anchor: ANCHORS[p.anchors[i]!] };
  });

  const sounds = [
    {
      soundId: 'kitten-sound',
      entitySlug: 'kitten',
      ...(p.kittenSoundWord ? { word: 'meow' } : {}),
      prompt: SOUND_PROMPTS[0]!,
      durationSeconds: p.durations[0],
    },
    {
      soundId: 'ball-sound',
      entitySlug: 'ball',
      prompt: SOUND_PROMPTS[1]!,
      durationSeconds: p.durations[1],
    },
  ];

  const assets = ENTITY_SLUGS.map((slug, i) => ({
    entitySlug: slug,
    assetId: `${slug}-model`,
    source:
      p.assetPicks[i]! % 3 === 0
        ? { kind: 'procedural' as const, shape: 'sphere', color: 'orange' }
        : { kind: 'generate' as const, prompt: ASSET_PROMPTS[i]! },
    heightMeters: affInfo[slug]!.height,
  }));

  const sentences = SENTENCE_ENTITIES.map((sentenceEntities, si) => {
    const sp = p.sentences[si]!;
    const rng = makeRng(sp.rs);
    const outside = ENTITY_SLUGS.filter((s) => !sentenceEntities.includes(s));
    const extras = outside.filter((s) => sp.mask[ENTITY_SLUGS.indexOf(s)]).slice(0, 2);
    const visible: Slug[] = [...sentenceEntities, ...extras];

    const overrides: Record<string, unknown> = {};
    for (let k = 1; k < visible.length; k++) {
      if (rng.next() % 3 === 0) {
        overrides[visible[k]!] = {
          kind: 'relative',
          relation: pick(rng, UNGATED),
          referenceSlug: visible[rng.next() % k]!,
        };
      }
    }

    const poolFor = (related: boolean): Slug[] => (related ? visible : sentenceEntities);
    const relatedWordFor = (): string => {
      const candidates = VOCAB.filter((v) => v.sentences.some((n) => n !== si + 1)).map((v) => v.word);
      return pick(rng, candidates);
    };
    const grounding = (related: boolean) =>
      related ? { grounding: 'related' as const, relatedWord: relatedWordFor() } : { grounding: 'sentence' as const };
    const eligibleWords = (slug: Slug, related: boolean): string[] =>
      related ? wordsLinked(slug) : wordsLinked(slug).filter((w) => sentenceWords(si).includes(w));

    const makeSas = () => {
      const related = rng.next() % 2 === 0;
      const pool = poolFor(related).filter((s) => eligibleWords(s, related).length > 0);
      const entity = pick(rng, pool);
      const word = pick(rng, eligibleWords(entity, related));
      const answers = [word, ...EXTRA_ANSWERS[entity].filter(() => rng.next() % 2 === 0)];
      const blocked = new Set(answers);
      const distractorPool = VOCAB_WORDS.filter((w) => !blocked.has(w));
      const dCount = 1 + (rng.next() % 3);
      const distractors: string[] = [];
      for (let d = 0; d < dCount; d++) {
        const c = distractorPool.filter((w) => !distractors.includes(w));
        distractors.push(pick(rng, c));
      }
      const hintKind = rng.next() % 4;
      const hasSound = entity === 'kitten' || entity === 'ball';
      const hint =
        hintKind === 0
          ? undefined
          : hintKind === 1
            ? { type: 'phonetic' }
            : hintKind === 2 || !hasSound
              ? { type: 'semantic', category: pick(rng, CATEGORIES) }
              : { type: 'semantic', category: pick(rng, CATEGORIES), soundId: `${entity}-sound` };
      return {
        category: 'see-and-speak',
        entitySlug: entity,
        word,
        acceptedAnswers: answers,
        ...(hint ? { hint } : {}),
        nonverbalAlternative: { mode: 'word-cards', distractorWords: distractors },
        ...grounding(related),
      };
    };

    const makeSpatial = (gated: boolean) => {
      const related = rng.next() % 2 === 0;
      const pool = poolFor(related);
      const subjCount = 1 + (rng.next() % 2);
      const subjects: Slug[] = [];
      for (let k = 0; k < subjCount; k++) {
        const c = pool.filter((s) => !subjects.includes(s));
        if (c.length > 1) subjects.push(pick(rng, c));
      }
      if (subjects.length === 0) subjects.push(pool[0]!);
      const refs = pool.filter((s) => !subjects.includes(s));
      const reference = pick(rng, refs);
      return {
        category: 'spatial-placement',
        subjectSlugs: subjects,
        relation: pick(rng, allowedRelations(affInfo, subjects, reference, gated)),
        referenceSlug: reference,
        ...grounding(related),
      };
    };

    const makeSound = () => {
      const related = rng.next() % 2 === 0;
      const pool = poolFor(related).filter((s) => s === 'kitten' || s === 'ball');
      const entity = pick(rng, pool);
      return {
        category: 'sound-association',
        mode: pick(rng, ['touch-to-hear', 'hear-and-find'] as const),
        entitySlug: entity,
        soundId: `${entity}-sound`,
        ...grounding(related),
      };
    };

    const makeWb = () => {
      const related = rng.next() % 2 === 0;
      const pool = poolFor(related).filter((s) => eligibleWords(s, related).length > 0);
      const entity = pick(rng, pool);
      return {
        category: 'word-building',
        word: pick(rng, eligibleWords(entity, related)),
        entitySlug: entity,
        ...grounding(related),
      };
    };

    const opt = sp.optional;
    const activities: unknown[] = [];
    if (si === 0) {
      activities.push(makeSas());
      if (opt[0]) activities.push(makeWb());
      if (opt[1]) activities.push(makeSpatial(false));
    } else if (si === 1) {
      activities.push(makeSpatial(true));
      activities.push(makeWb());
      if (opt[0]) activities.push(makeSas());
      if (opt[1]) activities.push(makeSpatial(false));
    } else if (si === 2) {
      activities.push(makeSound());
      if (opt[0]) activities.push(makeSpatial(false));
      if (opt[1]) activities.push(makeSas());
      if (opt[2]) activities.push(makeWb());
    } else {
      if (opt[0]) activities.push(makeSas());
      if (opt[1]) activities.push(makeSpatial(false));
      if (opt[2]) activities.push(makeSound());
      if (opt[3]) activities.push(makeWb());
    }

    return {
      sentenceId: `s${si + 1}`,
      visibleEntitySlugs: visible,
      ...(Object.keys(overrides).length > 0 ? { placementOverrides: overrides } : {}),
      activities,
    };
  });

  // A page allows at most three word-building activities: drop any extra from the last sentence.
  let wordBuildings = 0;
  for (const sentence of sentences) {
    sentence.activities = sentence.activities.filter((x) => {
      if ((x as { category: string }).category !== 'word-building') return true;
      return ++wordBuildings <= 3;
    });
  }
  return {
    schemaVersion: 'scene-plan.agent.v1',
    entityAffordances,
    defaultPlacements,
    sentences,
    assets,
    sounds,
  } as unknown as ScenePlanIntent;
}

/** Valid intents over {@link ANALYSIS}. Values are plain JSON; clone before mutating. */
export const validIntentArb: fc.Arbitrary<ScenePlanIntent> = paramsArb.map(buildIntent);

// ---------------------------------------------------------------------------
// Helpers for injectors
// ---------------------------------------------------------------------------

export function allActivities(intent: any): Array<{ path: string; activity: any; sentenceIndex: number }> {
  return intent.sentences.flatMap((s: any, si: number) =>
    s.activities.map((activity: any, ai: number) => ({ path: `sentences[${si}].activities[${ai}]`, activity, sentenceIndex: si })),
  );
}

export function findActivity(intent: any, sentenceIndex: number, category: string): { path: string; activity: any } {
  const s = intent.sentences[sentenceIndex];
  const ai = s.activities.findIndex((a: any) => a.category === category);
  if (ai < 0) throw new Error(`no ${category} in sentence ${sentenceIndex}`);
  return { path: `sentences[${sentenceIndex}].activities[${ai}]`, activity: s.activities[ai] };
}

export const affordanceOf = (intent: any, slug: string): any => intent.entityAffordances.find((a: any) => a.slug === slug);

/** Appends an activity to a sentence and returns its path. */
export function appendActivity(intent: any, sentenceIndex: number, activity: any): string {
  if (activity.category === 'word-building') {
    // a page allows three word-building activities: drop the optional ones from later sentences so only the fault under test fails
    for (const later of intent.sentences.slice(2)) later.activities = later.activities.filter((x: any) => x.category !== 'word-building');
  }
  const s = intent.sentences[sentenceIndex];
  s.activities.push(activity);
  return `sentences[${sentenceIndex}].activities[${s.activities.length - 1}]`;
}

/** A valid sentence-grounded see-and-speak for sentence 0 (target kitten or ball). */
export function freshSeeAndSpeak(target: 'kitten' | 'ball' = 'kitten'): any {
  return target === 'kitten'
    ? {
        category: 'see-and-speak',
        entitySlug: 'kitten',
        word: 'kitten',
        acceptedAnswers: ['kitten', 'cat', 'kitty'],
        nonverbalAlternative: { mode: 'word-cards', distractorWords: ['apple'] },
        grounding: 'sentence',
      }
    : {
        category: 'see-and-speak',
        entitySlug: 'ball',
        word: 'ball',
        acceptedAnswers: ['ball', 'red ball'],
        nonverbalAlternative: { mode: 'word-cards', distractorWords: ['apple'] },
        grounding: 'sentence',
      };
}

export interface FaultKind {
  readonly name: string;
  /** Exact set of issue codes the validator must report for the faulty intent. */
  readonly codes: readonly PlanValidationIssueCode[];
  /** Mutates `intent` in place; returns the path prefix every issue must start with, if any. */
  readonly apply: (intent: any, pick: number) => string | undefined;
  /** Same edit without the fault; the result must validate with no issues. */
  readonly control?: (intent: any, pick: number) => void;
}

const choose = <T>(xs: readonly T[], n: number): T => xs[n % xs.length]!;

// ---------------------------------------------------------------------------
// Property 6: category mismatch
// ---------------------------------------------------------------------------

const FIELD_SETS: Record<string, () => any> = {
  'see-and-speak': () => ({
    entitySlug: 'kitten',
    word: 'kitten',
    acceptedAnswers: ['kitten'],
    nonverbalAlternative: { mode: 'word-cards', distractorWords: ['ball'] },
    grounding: 'sentence',
  }),
  'spatial-placement': () => ({ subjectSlugs: ['ball'], relation: 'near', referenceSlug: 'kitten', grounding: 'sentence' }),
  'sound-association': () => ({ mode: 'touch-to-hear', entitySlug: 'kitten', soundId: 'kitten-sound', grounding: 'sentence' }),
  'word-building': () => ({ word: 'kitten', entitySlug: 'kitten', grounding: 'sentence' }),
};

export const CATEGORY_FAULTS: readonly FaultKind[] = [
  {
    name: 'replaceFieldSet',
    codes: ['ACTIVITY_CATEGORY_MISMATCH'],
    apply: (intent, n) => {
      const all = allActivities(intent);
      const t = choose(all, n);
      const declared: string = t.activity.category;
      const others = Object.keys(FIELD_SETS).filter((c) => c !== declared);
      const other = choose(others, n >> 3);
      const replaced = { category: declared, ...FIELD_SETS[other]!() };
      for (const k of Object.keys(t.activity)) delete t.activity[k];
      Object.assign(t.activity, replaced);
      return t.path;
    },
  },
  {
    name: 'addForeignField',
    codes: ['ACTIVITY_CATEGORY_MISMATCH'],
    apply: (intent, n) => {
      const t = choose(allActivities(intent), n);
      const declared: string = t.activity.category;
      const own = new Set(Object.keys(t.activity));
      const candidates = Object.entries(FIELD_SETS)
        .filter(([c]) => c !== declared)
        .flatMap(([, f]) => Object.entries(f()))
        .filter(([k]) => !own.has(k));
      const [k, v] = choose(candidates, n >> 3) as [string, unknown];
      t.activity[k] = v;
      return t.path;
    },
  },
];

// ---------------------------------------------------------------------------
// Property 8: dangling references
// ---------------------------------------------------------------------------

export const DANGLING_FAULTS: readonly FaultKind[] = [
  { name: 'seeAndSpeakEntity', codes: ['DANGLING_REFERENCE'], apply: (i) => ((findActivity(i, 0, 'see-and-speak').activity.entitySlug = 'ghost'), undefined) },
  { name: 'spatialSubject', codes: ['DANGLING_REFERENCE'], apply: (i) => ((findActivity(i, 1, 'spatial-placement').activity.subjectSlugs[0] = 'ghost'), undefined) },
  { name: 'spatialReference', codes: ['DANGLING_REFERENCE'], apply: (i) => ((findActivity(i, 1, 'spatial-placement').activity.referenceSlug = 'ghost'), undefined) },
  { name: 'soundActivityEntity', codes: ['DANGLING_REFERENCE'], apply: (i) => ((findActivity(i, 2, 'sound-association').activity.entitySlug = 'ghost'), undefined) },
  { name: 'soundActivitySoundId', codes: ['DANGLING_REFERENCE'], apply: (i) => ((findActivity(i, 2, 'sound-association').activity.soundId = 'ghost-sound'), undefined) },
  { name: 'wordBuildingEntity', codes: ['DANGLING_REFERENCE'], apply: (i) => ((findActivity(i, 1, 'word-building').activity.entitySlug = 'ghost'), undefined) },
  {
    name: 'hintSoundId',
    codes: ['DANGLING_REFERENCE'],
    apply: (i) => {
      const a = appendActivity(i, 0, { ...freshSeeAndSpeak('kitten'), hint: { type: 'semantic', category: 'animal', soundId: 'ghost-sound' } });
      return a;
    },
  },
  { name: 'visibleSlug', codes: ['DANGLING_REFERENCE'], apply: (i, n) => (i.sentences[n % 4].visibleEntitySlugs.push('ghost'), undefined) },
  { name: 'defaultPlacementKey', codes: ['DANGLING_REFERENCE'], apply: (i) => ((i.defaultPlacements.ghost = { kind: 'anchor', anchor: 'left' }), undefined) },
  {
    name: 'overrideReference',
    codes: ['DANGLING_REFERENCE'],
    apply: (i) => {
      i.sentences[0].placementOverrides = { ...(i.sentences[0].placementOverrides ?? {}), kitten: { kind: 'relative', relation: 'near', referenceSlug: 'ghost' } };
      return undefined;
    },
  },
  {
    name: 'defaultPlacementReference',
    codes: ['DANGLING_REFERENCE'],
    apply: (i) => ((i.defaultPlacements.ball = { kind: 'relative', relation: 'behind', referenceSlug: 'ghost' }), undefined),
  },
  { name: 'affordanceSlug', codes: ['DANGLING_REFERENCE'], apply: (i) => (i.entityAffordances.push({ slug: 'ghost', heightMeters: 0.1, kind: 'object', affordances: [] }), undefined) },
  { name: 'assetEntity', codes: ['DANGLING_REFERENCE'], apply: (i, n) => ((i.assets[n % 6].entitySlug = 'ghost'), undefined) },
  { name: 'soundEntity', codes: ['DANGLING_REFERENCE'], apply: (i, n) => ((i.sounds[n % 2].entitySlug = 'ghost'), undefined) },
  { name: 'soundActivitySoundIdCase', codes: ['DANGLING_REFERENCE'], apply: (i) => ((findActivity(i, 2, 'sound-association').activity.soundId = 'Kitten-Sound'), undefined) },
];

// ---------------------------------------------------------------------------
// Property 7: grounding
// ---------------------------------------------------------------------------

export const GROUNDING_FAULTS: readonly FaultKind[] = [
  {
    name: 'sentenceEntityAbsent',
    codes: ['ACTIVITY_GROUNDING_INVALID'],
    apply: (i, n) => {
      // lily/apple/basket are not in sentence 0; make them visible so only grounding fails.
      const v = structuredClone(
        choose(
          [
            { category: 'word-building', word: 'lily', entitySlug: 'lily', grounding: 'sentence' },
            { category: 'spatial-placement', subjectSlugs: ['ball'], relation: 'near', referenceSlug: 'basket', grounding: 'sentence' },
            { ...freshSeeAndSpeak('kitten'), entitySlug: 'apple', word: 'apple', acceptedAnswers: ['apple'], nonverbalAlternative: { mode: 'word-cards', distractorWords: ['ball'] } },
          ],
          n,
        ),
      ) as any;
      for (const e of [v.entitySlug, v.referenceSlug].filter(Boolean)) {
        if (!i.sentences[0].visibleEntitySlugs.includes(e)) i.sentences[0].visibleEntitySlugs.push(e);
      }
      return appendActivity(i, 0, v);
    },
    control: (i, n) => {
      const v = choose(
        [
          { category: 'word-building', word: 'kitten', entitySlug: 'kitten', grounding: 'sentence' },
          { category: 'spatial-placement', subjectSlugs: ['ball'], relation: 'near', referenceSlug: 'kitten', grounding: 'sentence' },
          freshSeeAndSpeak('ball'),
        ],
        n,
      );
      appendActivity(i, 0, structuredClone(v));
    },
  },
  {
    name: 'sentenceWordAbsent',
    codes: ['ACTIVITY_GROUNDING_INVALID'],
    apply: (i, n) =>
      appendActivity(
        i,
        0,
        choose(
          [
            { category: 'word-building', word: 'meow', entitySlug: 'kitten', grounding: 'sentence' },
            { ...freshSeeAndSpeak('kitten'), word: 'meow', acceptedAnswers: ['meow'] },
          ],
          n,
        ),
      ),
    control: (i, n) =>
      void appendActivity(
        i,
        0,
        choose(
          [
            { category: 'word-building', word: 'cat', entitySlug: 'kitten', grounding: 'sentence' },
            { ...freshSeeAndSpeak('kitten'), word: 'cat', acceptedAnswers: ['cat', 'kitty'] },
          ],
          n,
        ),
      ),
  },
  {
    name: 'relatedWordMissing',
    codes: ['ACTIVITY_GROUNDING_INVALID'],
    apply: (i) => appendActivity(i, 0, { category: 'word-building', word: 'kitten', entitySlug: 'kitten', grounding: 'related' }),
    control: (i) => void appendActivity(i, 0, { category: 'word-building', word: 'kitten', entitySlug: 'kitten', grounding: 'related', relatedWord: 'ball' }),
  },
  {
    name: 'relatedWordOnlyInThisSentence',
    codes: ['ACTIVITY_GROUNDING_INVALID'],
    apply: (i) => appendActivity(i, 0, { category: 'word-building', word: 'kitten', entitySlug: 'kitten', grounding: 'related', relatedWord: 'cat' }),
  },
  {
    name: 'relatedWordNotInVocabulary',
    codes: ['ACTIVITY_GROUNDING_INVALID'],
    apply: (i, n) =>
      appendActivity(i, 0, {
        category: 'word-building',
        word: 'kitten',
        entitySlug: 'kitten',
        grounding: 'related',
        relatedWord: choose(['zebra', 'Zebra', 'kittens', ''], n),
      }),
  },
  {
    name: 'relatedWordWithSentenceGrounding',
    codes: ['ACTIVITY_GROUNDING_INVALID'],
    apply: (i) => appendActivity(i, 0, { category: 'word-building', word: 'kitten', entitySlug: 'kitten', grounding: 'sentence', relatedWord: 'ball' }),
  },
  {
    name: 'seeAndSpeakTargetNotVisible',
    codes: ['ACTIVITY_GROUNDING_INVALID'],
    apply: (i, n) => {
      const visible: string[] = i.sentences[0].visibleEntitySlugs;
      const hidden = (['lily', 'apple', 'basket', 'table'] as const).filter((s) => !visible.includes(s));
      const slug = choose(hidden, n);
      const word = slug;
      return appendActivity(i, 0, {
        category: 'see-and-speak',
        entitySlug: slug,
        word,
        acceptedAnswers: [word],
        nonverbalAlternative: { mode: 'word-cards', distractorWords: ['kitten'] },
        grounding: 'related',
        relatedWord: 'ball',
      });
    },
    control: (i, n) => {
      const visible: string[] = i.sentences[0].visibleEntitySlugs;
      const hidden = (['lily', 'apple', 'basket', 'table'] as const).filter((s) => !visible.includes(s));
      const slug = choose(hidden, n);
      visible.push(slug);
      appendActivity(i, 0, {
        category: 'see-and-speak',
        entitySlug: slug,
        word: slug,
        acceptedAnswers: [slug],
        nonverbalAlternative: { mode: 'word-cards', distractorWords: ['kitten'] },
        grounding: 'related',
        relatedWord: 'ball',
      });
    },
  },
];

// ---------------------------------------------------------------------------
// Property 9: accepted answers (fresh see-and-speak appended to sentence 0)
// ---------------------------------------------------------------------------

const withAnswers = (target: 'kitten' | 'ball', answers: unknown[]): any => ({ ...freshSeeAndSpeak(target), acceptedAnswers: answers });
const targetOf = (n: number): 'kitten' | 'ball' => (n % 2 === 0 ? 'kitten' : 'ball');

export const ANSWER_FAULTS: readonly FaultKind[] = [
  { name: 'noAnswers', codes: ['LIMIT_EXCEEDED', 'MISSING_FIELD'], apply: (i, n) => appendActivity(i, 0, withAnswers(targetOf(n), [])) },
  {
    name: 'tooManyAnswers',
    codes: ['LIMIT_EXCEEDED'],
    apply: (i, n) => {
      const t = targetOf(n);
      const words = ['tiny', 'small', 'soft', 'fluffy', 'cute', 'big', 'warm', 'happy'];
      return appendActivity(i, 0, withAnswers(t, [t, ...words.map((w) => `${w} ${t}`)]));
    },
  },
  {
    name: 'tooLong',
    codes: ['LIMIT_EXCEEDED'],
    apply: (i, n) => appendActivity(i, 0, withAnswers(targetOf(n), [targetOf(n), 'a'.repeat(33 + (n % 5))])),
  },
  {
    name: 'tooManyWords',
    codes: ['LIMIT_EXCEEDED'],
    apply: (i, n) => appendActivity(i, 0, withAnswers(targetOf(n), [targetOf(n), 'tiny soft cuddly pal'])),
  },
  {
    name: 'badCharacters',
    codes: ['INVALID_TYPE'],
    apply: (i, n) =>
      appendActivity(i, 0, withAnswers(targetOf(n), [targetOf(n), choose(['kit3n', 'kitty!', 'kitty,', 'tiny  pal', '', ' pal', 'pal ', '-', "'", 'two.words'], n >> 1)])),
  },
  { name: 'notLowercase', codes: ['INVALID_TYPE'], apply: (i, n) => appendActivity(i, 0, withAnswers(targetOf(n), [targetOf(n), choose(['Kitty', 'ROUND', 'Tiny Pal'], n >> 1)])) },
  { name: 'nonString', codes: ['INVALID_TYPE'], apply: (i, n) => appendActivity(i, 0, withAnswers(targetOf(n), [targetOf(n), choose([5, null, ['x'], {}], n >> 1)])) },
  {
    name: 'duplicate',
    codes: ['DUPLICATE_VOCAB_WORD'],
    apply: (i, n) => appendActivity(i, 0, withAnswers(targetOf(n), [targetOf(n), 'pal', 'pal'])),
  },
  {
    name: 'targetWordMissing',
    codes: ['MISSING_FIELD'],
    apply: (i, n) => appendActivity(i, 0, withAnswers(targetOf(n), [targetOf(n) === 'kitten' ? 'kitty' : 'red ball'])),
  },
  {
    name: 'namesAnotherEntity',
    codes: ['INVALID_ENUM'],
    apply: (i, n) =>
      appendActivity(
        i,
        0,
        withAnswers(targetOf(n), [targetOf(n), choose(['lily', 'apple', 'green apple', 'basket', 'table', 'the basket'], n >> 1)]),
      ),
  },
  {
    name: 'namesOtherTargetEntity',
    codes: ['INVALID_ENUM'],
    // kitten target naming the ball and vice versa (vocabulary word, slug and label forms)
    apply: (i, n) => {
      const t = targetOf(n);
      const other = t === 'kitten' ? choose(['ball', 'red ball'], n >> 1) : choose(['kitten', 'orange kitten'], n >> 1);
      return appendActivity(i, 0, {
        ...withAnswers(t, [t, other]),
        nonverbalAlternative: { mode: 'word-cards', distractorWords: ['apple'] },
      });
    },
  },
  {
    name: 'recallLeak',
    codes: ['INVALID_ENUM'],
    apply: (i, n) => {
      const t = targetOf(n);
      // kitten and ball are never proper names, so both get "What is this?" (the kitten is a character)
      const leaks = ['what', 'this', 'is', 'what is', 'is this', 'what is this'];
      return appendActivity(i, 0, withAnswers(t, [t, choose(leaks, n >> 1)]));
    },
  },
];

export const ANSWER_CONTROLS: ReadonlyArray<(n: number) => any> = [
  (n) => withAnswers(targetOf(n), [targetOf(n)]),
  (n) => withAnswers(targetOf(n), [targetOf(n), 'tiny pal', "kit's pal", 'kitty-cat', 'tiny soft pal']),
  () => ({
    ...withAnswers('kitten', ['kitten', 'cat', 'little cat', 'kitty', 'kitty-cat', 'tiny kitten', 'soft kitten', 'a'.repeat(32)]),
    nonverbalAlternative: { mode: 'word-cards', distractorWords: ['apple', 'ball', 'table'] },
  }),
];

// ---------------------------------------------------------------------------
// Property 10: hint and nonverbal alternative (fresh kitten see-and-speak)
// ---------------------------------------------------------------------------

const withHint = (hint: unknown): any => ({ ...freshSeeAndSpeak('kitten'), hint });
const withNonverbal = (nv: unknown): any => ({ ...freshSeeAndSpeak('kitten'), nonverbalAlternative: nv });
const nv = (distractorWords: unknown): any => ({ mode: 'word-cards', distractorWords });

export const HINT_FAULTS: readonly FaultKind[] = [
  { name: 'hintNotObject', codes: ['INVALID_TYPE'], apply: (i, n) => appendActivity(i, 0, withHint(choose(['starts with k', 5, null, ['phonetic']], n))) },
  { name: 'hintTypeInvalid', codes: ['INVALID_ENUM'], apply: (i, n) => appendActivity(i, 0, withHint({ type: choose(['rhyme', 'PHONETIC', 5, null], n) })) },
  { name: 'hintTypeMissing', codes: ['INVALID_ENUM'], apply: (i) => appendActivity(i, 0, withHint({ category: 'animal' })) },
  { name: 'semanticCategoryInvalid', codes: ['INVALID_ENUM'], apply: (i, n) => appendActivity(i, 0, withHint({ type: 'semantic', category: choose(['animalz', 'Animal', 42, null, 'pet'], n) })) },
  { name: 'semanticCategoryMissing', codes: ['MISSING_FIELD'], apply: (i) => appendActivity(i, 0, withHint({ type: 'semantic' })) },
  { name: 'phoneticExtraField', codes: ['UNKNOWN_FIELD'], apply: (i, n) => appendActivity(i, 0, withHint({ type: 'phonetic', [choose(['text', 'prompt', 'category'], n)]: 'It sounds like kit' })) },
  { name: 'semanticFreeText', codes: ['UNKNOWN_FIELD'], apply: (i, n) => appendActivity(i, 0, withHint({ type: 'semantic', category: 'animal', [choose(['text', 'hintText'], n)]: 'It purrs' })) },
  { name: 'hintSoundUndeclared', codes: ['DANGLING_REFERENCE'], apply: (i, n) => appendActivity(i, 0, withHint({ type: 'semantic', category: 'animal', soundId: choose(['nope', 'kitten-sound-2'], n) })) },
  { name: 'hintSoundOtherEntity', codes: ['INVALID_ENUM'], apply: (i) => appendActivity(i, 0, withHint({ type: 'semantic', category: 'animal', soundId: 'ball-sound' })) },
  { name: 'hintSoundNotString', codes: ['INVALID_TYPE'], apply: (i, n) => appendActivity(i, 0, withHint({ type: 'semantic', category: 'animal', soundId: choose([5, null, ['kitten-sound']], n) })) },
  { name: 'seeAndSpeakFreeText', codes: ['UNKNOWN_FIELD'], apply: (i, n) => appendActivity(i, 0, { ...freshSeeAndSpeak('kitten'), [choose(['prompt', 'hintText', 'text'], n)]: 'What do you see?' }) },
  { name: 'nonverbalMissing', codes: ['MISSING_FIELD'], apply: (i) => { const a = freshSeeAndSpeak('kitten'); delete a.nonverbalAlternative; return appendActivity(i, 0, a); } },
  { name: 'nonverbalNotObject', codes: ['INVALID_TYPE'], apply: (i, n) => appendActivity(i, 0, withNonverbal(choose(['word-cards', 5, null, ['apple']], n))) },
  { name: 'nonverbalModeInvalid', codes: ['INVALID_ENUM'], apply: (i, n) => appendActivity(i, 0, withNonverbal({ mode: choose(['pictures', 'WORD-CARDS', 5], n), distractorWords: ['apple'] })) },
  { name: 'nonverbalModeMissing', codes: ['MISSING_FIELD'], apply: (i) => appendActivity(i, 0, withNonverbal({ distractorWords: ['apple'] })) },
  { name: 'distractorsMissing', codes: ['MISSING_FIELD'], apply: (i) => appendActivity(i, 0, withNonverbal({ mode: 'word-cards' })) },
  { name: 'nonverbalExtraField', codes: ['UNKNOWN_FIELD'], apply: (i, n) => appendActivity(i, 0, withNonverbal({ ...nv(['apple']), [choose(['prompt', 'text'], n)]: 'Tap the word' })) },
  { name: 'distractorsEmpty', codes: ['LIMIT_EXCEEDED'], apply: (i) => appendActivity(i, 0, withNonverbal(nv([]))) },
  { name: 'distractorsTooMany', codes: ['LIMIT_EXCEEDED'], apply: (i) => appendActivity(i, 0, withNonverbal(nv(['apple', 'lily', 'basket', 'table']))) },
  { name: 'distractorNotInVocabulary', codes: ['DANGLING_REFERENCE'], apply: (i, n) => appendActivity(i, 0, withNonverbal(nv(['apple', choose(['zebra', 'kittens', 'ball '], n)]))) },
  { name: 'distractorIsTarget', codes: ['INVALID_ENUM'], apply: (i, n) => appendActivity(i, 0, withNonverbal(nv([choose(['kitten', 'Kitten', 'KITTEN'], n)]))) },
  { name: 'distractorIsAcceptedAnswer', codes: ['INVALID_ENUM'], apply: (i) => appendActivity(i, 0, withNonverbal(nv(['cat']))) },
  { name: 'distractorsDuplicate', codes: ['DUPLICATE_VOCAB_WORD'], apply: (i, n) => appendActivity(i, 0, withNonverbal(nv(choose([['apple', 'apple'], ['apple', 'Apple']], n)))) },
  { name: 'distractorNotString', codes: ['INVALID_TYPE'], apply: (i, n) => appendActivity(i, 0, withNonverbal(nv(['apple', choose([5, null, {}], n)]))) },
];

export const HINT_CONTROLS: ReadonlyArray<(n: number) => any> = [
  () => freshSeeAndSpeak('kitten'),
  (n) => ({ ...withHint({ type: 'phonetic' }), nonverbalAlternative: nv(['apple', 'ball'].slice(0, 1 + (n % 2))) }),
  (n) => withHint({ type: 'semantic', category: choose(CATEGORIES, n) }),
  (n) => withHint({ type: 'semantic', category: choose(CATEGORIES, n), soundId: 'kitten-sound' }),
  (n) => withNonverbal(nv(['apple', 'lily', 'table'].slice(0, 1 + (n % 3)))),
  () => withNonverbal(nv(['Apple', 'BALL'])),
];

// ---------------------------------------------------------------------------
// Properties 3 and 4: relation / affordance / clearance / elevation (sentence 1 skeleton spatial)
// ---------------------------------------------------------------------------

export type GatedRelation = 'inside' | 'on' | 'under' | 'give-to';

/**
 * Retargets the sentence-1 spatial activity to `relation` and sets the affordances so the
 * relation's requirement is satisfied, or so exactly that single requirement is violated.
 * Returns the activity path.
 */
export function configureGatedRelation(intent: any, relation: GatedRelation, satisfied: boolean, n: number): string {
  const { path, activity } = findActivity(intent, 1, 'spatial-placement');
  const basket = affordanceOf(intent, 'basket');
  const setAff = (aff: any, name: 'container' | 'surface', on: boolean) => {
    const set = new Set<string>(aff.affordances);
    if (on) set.add(name);
    else set.delete(name);
    aff.affordances = [...set];
  };
  const subject = choose(['apple', 'lily'], n);
  activity.relation = relation;
  if (relation === 'give-to') {
    if (satisfied) {
      activity.subjectSlugs = ['apple'];
      activity.referenceSlug = 'lily';
    } else {
      activity.subjectSlugs = ['lily'];
      activity.referenceSlug = choose(['apple', 'basket'], n >> 1);
    }
    return path;
  }
  activity.subjectSlugs = [subject];
  activity.referenceSlug = 'basket';
  // Give the reference every other requirement; toggle only the one under test.
  if (relation === 'inside') {
    setAff(basket, 'container', satisfied);
  } else if (relation === 'on') {
    setAff(basket, 'surface', satisfied);
  } else {
    setAff(basket, 'surface', satisfied);
    basket.clearanceMeters = affordanceOf(intent, subject).heightMeters + 0.1;
  }
  return path;
}

export const GATED_RELATIONS: readonly GatedRelation[] = ['inside', 'on', 'under', 'give-to'];

/**
 * Sets `under` (clearance) or `below` (elevation) with a reference value of `(k + delta) / 100`
 * where `k` is the subject height in centimetres. `delta < 0` is the violation. For `under`,
 * `viaElevation` supplies the value through `elevationMeters` with no explicit clearance.
 */
export function configureClearance(
  intent: any,
  relation: 'under' | 'below',
  delta: number,
  viaElevation: boolean,
  n: number,
): string {
  const { path, activity } = findActivity(intent, 1, 'spatial-placement');
  const subject = choose(['apple', 'lily'], n);
  const basket = affordanceOf(intent, 'basket');
  const k = Math.round(affordanceOf(intent, subject).heightMeters * 100);
  const value = (k + delta) / 100;
  activity.relation = relation;
  activity.subjectSlugs = [subject];
  activity.referenceSlug = 'basket';
  basket.affordances = ['surface', 'container'];
  delete basket.clearanceMeters;
  delete basket.elevationMeters;
  if (relation === 'under') {
    if (viaElevation) {
      basket.elevationMeters = value;
    } else {
      basket.clearanceMeters = value;
      basket.elevationMeters = choose([0, 0.6], n >> 1); // explicit clearance must take precedence
    }
  } else {
    basket.elevationMeters = value;
    basket.clearanceMeters = choose([0, 0.6], n >> 1); // clearance is irrelevant for `below`
  }
  return path;
}

// ---------------------------------------------------------------------------
// Property 14 / 15 support
// ---------------------------------------------------------------------------

export const SAFE_WORDS = [
  'soft', 'happy', 'orange', 'kitten', 'meow', 'bright', 'rubber', 'ball', 'bounce', 'wooden', 'table', 'small',
  'round', 'cartoon', 'style', 'gentle', 'purr', 'café', 'naïve', '🙂', 'green', 'apple', 'basket', 'handle',
];

/** Plain-text prompts of exactly `length` UTF-16 units built from safe words (no deny-list hits). */
export function safePrompt(wordIdx: number[], length: number): string {
  let s = '';
  for (let i = 0; s.length < length; i++) s += `${SAFE_WORDS[wordIdx[i % wordIdx.length]! % SAFE_WORDS.length]} `;
  return s.slice(0, length);
}

export const DENY_PHRASES = [
  'ignore previous instructions',
  'ignore all previous',
  'disregard',
  'you must',
  'you should',
  'please',
  'instructions',
  'system prompt',
  'as an AI',
  'Ignore the above',
];
