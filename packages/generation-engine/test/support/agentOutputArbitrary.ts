/* eslint-disable @typescript-eslint/no-explicit-any */
// Test infrastructure for the storybook-intelligence validator tests.
// Builds SegmentedSentence lists directly (no dependency on the Segmenter), valid AgentOutput
// objects consistent with them, and single-fault mutations with known expected issue codes.
import fc from 'fast-check';
import {
  AGENT_OUTPUT_SCHEMA_VERSION,
  ANALYSIS_LIMITS,
  type AgentOutput,
  type SegmentedSentence,
  type ValidationIssueCode,
} from '@wonderpages/shared';

export type IssueClassName = 'segmentation' | 'schema' | 'integrity';

/** Words used in generated sentences. Deliberately excludes the strings used by faults. */
const WORD_POOL = [
  'little', 'fox', 'runs', 'over', 'the', 'big', 'red', 'hill', 'and', 'jumps',
  'into', 'warm', 'river', 'while', 'bird', 'sings', 'soft', 'song', 'cat', 'sleeps',
] as const;

export const ABSENT_WORD = 'qqzzqq';

export function makeSentence(index: number, text: string): SegmentedSentence {
  return { id: `s${index + 1}`, index, text, sourceRange: { start: 0, end: text.length } };
}

/** 2..6 sentences; each has 3..7 pool words, the first sentence has at least two distinct words. */
export const sentencesArb: fc.Arbitrary<SegmentedSentence[]> = fc
  .array(fc.array(fc.constantFrom(...WORD_POOL), { minLength: 3, maxLength: 7 }), {
    minLength: 2,
    maxLength: 6,
  })
  .map((lists) => {
    const first = lists[0]!;
    if (first[0] === first[1]) first[1] = first[0] === 'fox' ? 'cat' : 'fox';
    return lists.map((words, i) => {
      const body = words.join(' ');
      const text = `${body.charAt(0).toUpperCase()}${body.slice(1)}.`;
      return makeSentence(i, text);
    });
  });

function tokensOf(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[.]/g, '')
    .split(' ')
    .filter((t) => t.length > 0);
}

/**
 * Valid output for the given sentences (needs >= 2 sentences with >= 2 distinct words overall).
 * Guarantees: >= 2 entities, entity 1 has >= 1 sentence, sentence 0 has >= 3 actions,
 * >= 2 vocabulary entries. Entity 0 and vocabulary entry 0 are only cloned (or, for the
 * inconsistency fault, have sentenceIds shortened); other faults target entity 1 / vocabulary 1.
 */
export function validOutputArb(sentences: readonly SegmentedSentence[]): fc.Arbitrary<AgentOutput> {
  const n = sentences.length;
  const distinct = [...new Set(sentences.flatMap((s) => tokensOf(s.text)))].sort();
  const verbs = ['run', 'jump', 'sing', 'sleep'] as const;

  const entityArb = (i: number) =>
    fc.record({
      slug: fc.constant(`entity-${i + 1}`),
      label: fc.constantFrom('Fox', 'Bird', 'Hill', 'River', 'Cat'),
      kind: fc.constantFrom('character' as const, 'object' as const),
      visualDescription: fc.constantFrom('a small red fox', 'a tall green hill', 'a blue river'),
      descriptionSource: fc.constantFrom('text' as const, 'generic' as const),
      members: fc.subarray(
        sentences.map((_, k) => k),
        { minLength: 1 },
      ),
    });

  return fc
    .tuple(
      fc.array(fc.nat(), { minLength: 2, maxLength: 5 }).chain((seeds) =>
        fc.tuple(...seeds.map((_, i) => entityArb(i))),
      ),
      fc.subarray(distinct, { minLength: 2, maxLength: Math.min(6, distinct.length) }),
      fc.array(fc.array(fc.nat(), { minLength: 0, maxLength: 3 }), { minLength: n, maxLength: n }),
      fc.array(fc.constantFrom('', 'a note', 'another note'), { minLength: 0, maxLength: 3 }),
      fc.array(fc.nat(), { minLength: 8, maxLength: 8 }),
    )
    .map(([entityDraft, vocabWords, actionSeeds, warningTexts, picks]) => {
      const entities = entityDraft.map((e) => {
        const sentenceIds = e.members.map((k) => sentences[k]!.id);
        return {
          slug: e.slug,
          label: e.label,
          kind: e.kind,
          visualDescription: e.visualDescription,
          descriptionSource: e.descriptionSource,
          firstSentenceId: sentenceIds[picks[0]! % sentenceIds.length]!,
          sentenceIds,
        };
      });
      const slugs = entities.map((e) => e.slug);
      const sentenceOut = sentences.map((s, i) => {
        const count = i === 0 ? 3 + (actionSeeds[i]!.length % 2) : actionSeeds[i]!.length;
        const actions = Array.from({ length: count }, (_, j) => {
          const seed = actionSeeds[i]![j] ?? j + i;
          return {
            id: `${s.id}-a${j + 1}`,
            verb: verbs[seed % verbs.length]!,
            actorSlug: seed % 3 === 0 ? null : slugs[seed % slugs.length]!,
            targetSlug: seed % 2 === 0 ? null : slugs[(seed + 1) % slugs.length]!,
            description: `step ${j + 1}`,
          };
        });
        return {
          id: s.id,
          index: s.index,
          entitySlugs: entities.filter((e) => e.sentenceIds.includes(s.id)).map((e) => e.slug),
          actions,
        };
      });
      const vocabulary = vocabWords.map((word, i) => ({
        word,
        sentenceIds: sentences.filter((s) => tokensOf(s.text).includes(word)).map((s) => s.id),
        entitySlugs: slugs.filter((_, k) => (picks[1]! + i + k) % 2 === 0),
      }));
      return {
        schemaVersion: AGENT_OUTPUT_SCHEMA_VERSION,
        sentences: sentenceOut,
        entities,
        vocabulary,
        warnings: warningTexts,
      } satisfies AgentOutput;
    });
}

/** Sentences plus a matching valid output. */
export const validCaseArb: fc.Arbitrary<{ sentences: SegmentedSentence[]; output: AgentOutput }> =
  sentencesArb.chain((sentences) =>
    validOutputArb(sentences).map((output) => ({ sentences, output })),
  );

// ---------------------------------------------------------------------------
// Fault injection
// ---------------------------------------------------------------------------

export interface FaultKind {
  readonly name: string;
  /** Issue code the validator must report. */
  readonly code: ValidationIssueCode;
  /** Error class this fault belongs to, assigned independently of the validator's mapping. */
  readonly cls: IssueClassName;
  /** Mutates `o` in place. `pick` selects a variant. */
  readonly apply: (o: any, pick: number) => void;
}

const choose = <T>(xs: readonly T[], pick: number): T => xs[pick % xs.length]!;

export const FAULT_KINDS: readonly FaultKind[] = [
  {
    name: 'unknownField',
    code: 'UNKNOWN_FIELD',
    cls: 'schema',
    apply: (o, pick) => {
      const targets = [o, o.sentences[0], o.entities[1], o.sentences[0].actions[1]];
      const t = choose(targets, pick);
      // A text-shaped field is the case the design singles out; alternate names.
      t[pick % 2 === 0 ? 'text' : 'extra'] = 'injected';
    },
  },
  {
    name: 'missingField',
    code: 'MISSING_FIELD',
    cls: 'schema',
    apply: (o, pick) => {
      if (pick % 2 === 0) delete o.entities[1].descriptionSource;
      else delete o.sentences[1].actions;
    },
  },
  {
    name: 'schemaVersion',
    code: 'SCHEMA_VERSION_MISMATCH',
    cls: 'schema',
    apply: (o, pick) => {
      o.schemaVersion = choose(['storybook-analysis.agent.v2', 'x', 1, null], pick);
    },
  },
  {
    name: 'invalidEnum',
    code: 'INVALID_ENUM',
    cls: 'schema',
    apply: (o, pick) => {
      o.entities[1].kind = choose(['monster', 'CHARACTER', 42, null], pick);
    },
  },
  {
    name: 'invalidSlug',
    code: 'INVALID_SLUG',
    cls: 'schema',
    apply: (o, pick) => {
      o.entities[1].slug = choose(['Bad Slug', 'UPPER', 'a'.repeat(ANALYSIS_LIMITS.maxSlugChars + 1), '-x', 'x--y'], pick);
    },
  },
  {
    name: 'invalidActionId',
    code: 'INVALID_ACTION_ID',
    cls: 'schema',
    apply: (o, pick) => {
      const sid = o.sentences[0].id;
      o.sentences[0].actions[0].id = choose(['bogus', '', `${sid}-a0`, `${sid}-a9`], pick);
    },
  },
  {
    name: 'invalidType',
    code: 'INVALID_TYPE',
    cls: 'schema',
    apply: (o, pick) => {
      // Only `description`: the limit fault uses `verb`, and a shared field would mask it.
      o.sentences[0].actions[1].description = choose([5, null, ['x'], {}], pick);
    },
  },
  {
    name: 'dangling',
    code: 'DANGLING_REFERENCE',
    cls: 'schema',
    apply: (o, pick) => {
      switch (pick % 4) {
        case 0:
          o.sentences[0].entitySlugs.push('ghost');
          break;
        case 1:
          o.sentences[0].actions[1].actorSlug = 'ghost';
          break;
        case 2:
          o.vocabulary[1].entitySlugs.push('ghost');
          break;
        default:
          o.vocabulary[1].sentenceIds.push('s999');
      }
    },
  },
  {
    name: 'emptyVocabSentenceIds',
    code: 'EMPTY_VOCAB_SENTENCE_IDS',
    cls: 'schema',
    apply: (o) => {
      // Vocabulary 0 is only cloned by other faults; entry 1 is targeted by dangling/vocabNotInText,
      // and emptying its sentenceIds would mask those.
      o.vocabulary[0].sentenceIds = [];
    },
  },
  {
    name: 'limitExceeded',
    code: 'LIMIT_EXCEEDED',
    cls: 'schema',
    apply: (o, pick) => {
      const L = ANALYSIS_LIMITS;
      switch (pick % 6) {
        case 0:
          o.entities[1].label = 'x'.repeat(L.maxLabelChars + 1);
          break;
        case 1:
          o.entities[1].visualDescription = 'x'.repeat(L.maxDescriptionChars + 1);
          break;
        case 2:
          o.warnings = Array.from({ length: L.maxWarnings + 1 }, () => 'w');
          break;
        case 3:
          o.warnings.push('x'.repeat(L.maxWarningChars + 1));
          break;
        case 4: {
          const acts = o.sentences[0].actions;
          while (acts.length <= L.maxActionsPerSentence) {
            acts.push({
              id: `${o.sentences[0].id}-a${acts.length + 1}`,
              verb: 'run',
              actorSlug: null,
              targetSlug: null,
              description: 'more',
            });
          }
          break;
        }
        default:
          o.sentences[0].actions[1].verb = 'x'.repeat(L.maxLabelChars + 1);
      }
    },
  },
  {
    name: 'duplicateEntitySlug',
    code: 'DUPLICATE_ENTITY_SLUG',
    cls: 'integrity',
    apply: (o) => {
      o.entities.push(structuredClone(o.entities[0]));
    },
  },
  {
    name: 'duplicateVocabWord',
    code: 'DUPLICATE_VOCAB_WORD',
    cls: 'integrity',
    apply: (o, pick) => {
      const clone = structuredClone(o.vocabulary[0]);
      if (pick % 2 === 0) clone.word = clone.word.toUpperCase();
      o.vocabulary.push(clone);
    },
  },
  {
    name: 'duplicateActionId',
    code: 'DUPLICATE_ACTION_ID',
    cls: 'integrity',
    apply: (o) => {
      const acts = o.sentences[0].actions;
      acts[2].id = acts[1].id;
    },
  },
  {
    name: 'firstSentenceNotMember',
    code: 'FIRST_SENTENCE_NOT_MEMBER',
    cls: 'integrity',
    apply: (o) => {
      const e = o.entities[1];
      e.sentenceIds = e.sentenceIds.filter((id: string) => id !== e.firstSentenceId);
    },
  },
  {
    name: 'entitySentenceInconsistent',
    code: 'ENTITY_SENTENCE_INCONSISTENT',
    cls: 'integrity',
    apply: (o) => {
      // Entity 0: entity 1's slug may be altered by other faults, which could mask this one.
      o.entities[0].sentenceIds = o.entities[0].sentenceIds.slice(0, -1);
    },
  },
  {
    name: 'vocabNotInText',
    code: 'VOCAB_NOT_IN_TEXT',
    cls: 'integrity',
    apply: (o, pick) => {
      const v = o.vocabulary[1];
      // 'ofthe'-style corruption (word glued to extra letters) or a word absent from the text.
      v.word = pick % 2 === 0 ? ABSENT_WORD : `${v.word}zz`;
    },
  },
];

export interface SentenceMutation {
  readonly name: string;
  /** Mutates the output's sentence list so it no longer matches the Segmenter. */
  readonly apply: (o: any, a: number, b: number) => void;
}

export const SENTENCE_MUTATIONS: readonly SentenceMutation[] = [
  {
    name: 'reorder',
    apply: (o, a, b) => {
      const list = o.sentences;
      const i = a % list.length;
      const j = (i + 1 + (b % (list.length - 1))) % list.length;
      [list[i], list[j]] = [list[j], list[i]];
    },
  },
  {
    name: 'renumberId',
    apply: (o, a, b) => {
      const s = o.sentences[a % o.sentences.length];
      s.id = `s${o.sentences.length + 1 + (b % 5)}`;
    },
  },
  {
    name: 'renumberIndex',
    apply: (o, a, b) => {
      const s = o.sentences[a % o.sentences.length];
      s.index = s.index + 1 + (b % 5);
    },
  },
  {
    name: 'add',
    apply: (o) => {
      const n = o.sentences.length;
      o.sentences.push({ id: `s${n + 1}`, index: n, entitySlugs: [], actions: [] });
    },
  },
  {
    name: 'remove',
    apply: (o, a) => {
      o.sentences.splice(a % o.sentences.length, 1);
    },
  },
];
