/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, expect, it } from 'vitest';
import { ANALYSIS_LIMITS, type SegmentedSentence, type ValidationIssueCode } from '@wonderpages/shared';
import { containsWholeWord, validateAgentOutput } from '../src/analysis/validator';
import { MAX_REPORTED_ISSUES, classifyIssue, issuesToError } from '../src/analysis/errors';
import { makeSentence } from './support/agentOutputArbitrary';

const sentences: SegmentedSentence[] = [
  makeSentence(0, 'The little fox runs over the hill.'),
  makeSentence(1, 'It sings of the river!'),
];

function valid(): any {
  return {
    schemaVersion: 'storybook-analysis.agent.v1',
    sentences: [
      {
        id: 's1',
        index: 0,
        entitySlugs: ['little-fox', 'hill'],
        actions: [
          { id: 's1-a1', verb: 'run', actorSlug: 'little-fox', targetSlug: 'hill', description: 'fox runs' },
          { id: 's1-a2', verb: 'look', actorSlug: null, targetSlug: null, description: 'looks around' },
        ],
      },
      { id: 's2', index: 1, entitySlugs: ['little-fox'], actions: [] },
    ],
    entities: [
      {
        slug: 'little-fox',
        label: 'Little fox',
        kind: 'character',
        visualDescription: 'a small red fox',
        descriptionSource: 'generic',
        firstSentenceId: 's1',
        sentenceIds: ['s1', 's2'],
      },
      {
        slug: 'hill',
        label: 'Hill',
        kind: 'object',
        visualDescription: 'a green hill',
        descriptionSource: 'text',
        firstSentenceId: 's1',
        sentenceIds: ['s1'],
      },
    ],
    vocabulary: [
      { word: 'fox', sentenceIds: ['s1'], entitySlugs: ['little-fox'] },
      { word: 'River', sentenceIds: ['s2'], entitySlugs: [] },
    ],
    warnings: [],
  };
}

function codes(raw: unknown, s: readonly SegmentedSentence[] = sentences): ValidationIssueCode[] {
  const r = validateAgentOutput(raw, s);
  return r.ok ? [] : r.issues.map((i) => i.code);
}

describe('validateAgentOutput', () => {
  it('accepts a valid output and returns it unchanged', () => {
    const v = valid();
    const r = validateAgentOutput(v, sentences);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.output).toBe(v);
  });

  it('accepts an empty analysis for an empty sentence list', () => {
    const r = validateAgentOutput(
      { schemaVersion: 'storybook-analysis.agent.v1', sentences: [], entities: [], vocabulary: [], warnings: ['none'] },
      [],
    );
    expect(r.ok).toBe(true);
  });

  it('rejects non-objects', () => {
    for (const bad of [null, 'x', 3, [], undefined]) expect(codes(bad)).toEqual(['INVALID_TYPE']);
  });

  describe('one example per issue code', () => {
    const cases: Array<[ValidationIssueCode, (o: any) => void]> = [
      ['SCHEMA_VERSION_MISMATCH', (o) => (o.schemaVersion = 'storybook-analysis.v1')],
      ['MISSING_FIELD', (o) => delete o.warnings],
      ['UNKNOWN_FIELD', (o) => (o.extra = 1)],
      ['INVALID_TYPE', (o) => (o.entities[0].label = 7)],
      ['INVALID_ENUM', (o) => (o.entities[0].kind = 'monster')],
      ['INVALID_SLUG', (o) => (o.entities[1].slug = 'Hill Top')],
      ['INVALID_ACTION_ID', (o) => (o.sentences[0].actions[1].id = 's1-a5')],
      ['LIMIT_EXCEEDED', (o) => (o.entities[0].label = 'x'.repeat(ANALYSIS_LIMITS.maxLabelChars + 1))],
      ['DANGLING_REFERENCE', (o) => (o.sentences[1].entitySlugs = ['little-fox', 'ghost'])],
      ['EMPTY_VOCAB_SENTENCE_IDS', (o) => (o.vocabulary[0].sentenceIds = [])],
      ['SENTENCE_MISMATCH', (o) => (o.sentences[1].id = 's9')],
      ['DUPLICATE_SENTENCE_ID', (o) => (o.sentences[1].id = 's1')],
      ['DUPLICATE_ACTION_ID', (o) => (o.sentences[0].actions[1].id = 's1-a1')],
      ['DUPLICATE_ENTITY_SLUG', (o) => o.entities.push({ ...o.entities[1] })],
      ['DUPLICATE_VOCAB_WORD', (o) => (o.vocabulary[1].word = 'FOX')],
      ['ENTITY_SENTENCE_INCONSISTENT', (o) => (o.entities[0].sentenceIds = ['s1'])],
      ['FIRST_SENTENCE_NOT_MEMBER', (o) => (o.entities[1].firstSentenceId = 's2')],
      ['VOCAB_NOT_IN_TEXT', (o) => (o.vocabulary[0].word = 'cat')],
    ];
    it.each(cases)('%s', (code, mutate) => {
      const o = valid();
      mutate(o);
      expect(codes(o)).toContain(code);
    });
  });

  describe('structure', () => {
    it('rejects extra fields at every level, including a text-shaped field', () => {
      for (const path of [
        (o: any) => o,
        (o: any) => o.sentences[0],
        (o: any) => o.sentences[0].actions[0],
        (o: any) => o.entities[0],
        (o: any) => o.vocabulary[0],
      ]) {
        const o = valid();
        path(o).text = 'Overwritten display text';
        const r = validateAgentOutput(o, sentences);
        expect(r.ok).toBe(false);
        if (!r.ok) expect(r.issues.map((i) => i.code)).toContain('UNKNOWN_FIELD');
      }
    });

    it('reports a missing field per nested object', () => {
      const o = valid();
      delete o.sentences[0].actions;
      delete o.vocabulary[0].word;
      const r = validateAgentOutput(o, sentences);
      expect(!r.ok && r.issues.filter((i) => i.code === 'MISSING_FIELD').map((i) => i.path)).toEqual([
        'sentences[0].actions',
        'vocabulary[0].word',
      ]);
    });

    it('requires null or a string for actor and target', () => {
      const o = valid();
      o.sentences[0].actions[0].actorSlug = 5;
      expect(codes(o)).toContain('INVALID_TYPE');
      const p = valid();
      delete p.sentences[0].actions[0].targetSlug;
      expect(codes(p)).toContain('MISSING_FIELD');
    });

    it('rejects a non-integer index', () => {
      const o = valid();
      o.sentences[0].index = 0.5;
      expect(codes(o)).toContain('INVALID_TYPE');
    });
  });

  describe('slugs, ids, and duplicates', () => {
    it('accepts digits and hyphen groups, rejects other shapes', () => {
      for (const ok of ['a', 'a1', 'a-b-2', '9']) {
        const o = valid();
        o.entities[1].slug = ok;
        o.sentences[0].entitySlugs = ['little-fox', ok];
        o.sentences[0].actions[0].targetSlug = ok;
        expect(codes(o)).toEqual([]);
      }
      for (const bad of ['', 'A', 'a_b', '-a', 'a-', 'a--b', 'a b', 'é']) {
        const o = valid();
        o.entities[1].slug = bad;
        expect(codes(o)).toContain('INVALID_SLUG');
      }
    });

    it('rejects a slug over the length limit', () => {
      const o = valid();
      o.entities[1].slug = 'a'.repeat(ANALYSIS_LIMITS.maxSlugChars + 1);
      expect(codes(o)).toContain('INVALID_SLUG');
    });

    it('requires action ids to count from 1 in order', () => {
      const o = valid();
      o.sentences[0].actions[0].id = 's1-a2';
      o.sentences[0].actions[1].id = 's1-a1';
      expect(codes(o)).toContain('INVALID_ACTION_ID');
    });

    it('reports a repeated action id as DUPLICATE_ACTION_ID only', () => {
      const o = valid();
      o.sentences[0].actions[1].id = 's1-a1';
      expect(codes(o)).toEqual(['DUPLICATE_ACTION_ID']);
    });

    it('treats vocabulary duplicates case-insensitively', () => {
      const o = valid();
      o.vocabulary[1] = { word: 'Fox', sentenceIds: ['s1'], entitySlugs: [] };
      expect(codes(o)).toEqual(['DUPLICATE_VOCAB_WORD']);
    });
  });

  describe('references', () => {
    it('flags dangling slugs in sentences, actions, vocabulary, and dangling sentence ids', () => {
      const o = valid();
      o.sentences[1].entitySlugs.push('ghost');
      o.sentences[0].actions[0].actorSlug = 'ghost';
      o.sentences[0].actions[1].targetSlug = 'ghost';
      o.vocabulary[0].entitySlugs.push('ghost');
      o.entities[1].sentenceIds.push('s9');
      o.entities[1].firstSentenceId = 's8';
      o.vocabulary[1].sentenceIds.push('s7');
      const r = validateAgentOutput(o, sentences);
      const paths = !r.ok ? r.issues.filter((i) => i.code === 'DANGLING_REFERENCE').map((i) => i.path) : [];
      expect(paths).toEqual([
        'sentences[0].actions[0].actorSlug',
        'sentences[0].actions[1].targetSlug',
        'sentences[1].entitySlugs[1]',
        'entities[1].sentenceIds[1]',
        'entities[1].firstSentenceId',
        'vocabulary[0].entitySlugs[1]',
        'vocabulary[1].sentenceIds[1]',
      ]);
    });

    it('checks firstSentenceId membership separately from existence', () => {
      const o = valid();
      o.entities[1].firstSentenceId = 's2';
      const c = codes(o);
      expect(c).toContain('FIRST_SENTENCE_NOT_MEMBER');
      expect(c).not.toContain('DANGLING_REFERENCE');
    });

    it('requires sentenceIds to equal the sentences listing the entity', () => {
      const o = valid();
      o.sentences[1].entitySlugs.push('hill'); // hill now appears in s2 but its sentenceIds omit it
      expect(codes(o)).toEqual(['ENTITY_SENTENCE_INCONSISTENT']);
      const p = valid();
      p.entities[1].sentenceIds = ['s1', 's1'];
      expect(codes(p)).toEqual(['ENTITY_SENTENCE_INCONSISTENT']);
    });
  });

  describe('sentence identity', () => {
    it('detects count, order, id, and index differences from the Segmenter', () => {
      const removed = valid();
      removed.sentences.pop();
      const added = valid();
      added.sentences.push({ id: 's3', index: 2, entitySlugs: [], actions: [] });
      const swapped = valid();
      swapped.sentences.reverse();
      const reindexed = valid();
      reindexed.sentences[1].index = 5;
      for (const o of [removed, added, swapped, reindexed]) expect(codes(o)).toContain('SENTENCE_MISMATCH');
    });

    it('does not trust the sentence ids the model reports for referencing text', () => {
      const o = valid();
      o.sentences[0].id = 's2'; // swaps identity; mismatch is reported against Segmenter ids
      expect(codes(o)).toContain('SENTENCE_MISMATCH');
    });
  });

  describe('limits', () => {
    const L = ANALYSIS_LIMITS;
    it.each([
      ['label', (o: any) => (o.entities[0].label = 'x'.repeat(L.maxLabelChars + 1))],
      ['visualDescription', (o: any) => (o.entities[0].visualDescription = 'x'.repeat(L.maxDescriptionChars + 1))],
      ['verb', (o: any) => (o.sentences[0].actions[0].verb = 'x'.repeat(L.maxLabelChars + 1))],
      ['action description', (o: any) => (o.sentences[0].actions[0].description = 'x'.repeat(L.maxDescriptionChars + 1))],
      ['word', (o: any) => (o.vocabulary[0].word = 'x'.repeat(L.maxWordChars + 1))],
      ['warning length', (o: any) => (o.warnings = ['x'.repeat(L.maxWarningChars + 1)])],
      ['warning count', (o: any) => (o.warnings = Array.from({ length: L.maxWarnings + 1 }, () => 'w'))],
      [
        'actions per sentence',
        (o: any) => {
          o.sentences[0].actions = Array.from({ length: L.maxActionsPerSentence + 1 }, (_, i) => ({
            id: `s1-a${i + 1}`,
            verb: 'v',
            actorSlug: null,
            targetSlug: null,
            description: 'd',
          }));
        },
      ],
      [
        'entities',
        (o: any) => {
          o.entities = Array.from({ length: L.maxEntities + 1 }, (_, i) => ({ ...o.entities[0], slug: `e-${i}` }));
        },
      ],
      [
        'vocabulary',
        (o: any) => {
          o.vocabulary = Array.from({ length: L.maxVocabulary + 1 }, (_, i) => ({
            word: `w${i}`,
            sentenceIds: [],
            entitySlugs: [],
          }));
        },
      ],
    ])('%s over the limit', (_name, mutate) => {
      const o = valid();
      mutate(o);
      expect(codes(o)).toContain('LIMIT_EXCEEDED');
    });

    it('accepts values exactly at the limits', () => {
      const o = valid();
      o.entities[0].label = 'x'.repeat(L.maxLabelChars);
      o.entities[0].visualDescription = 'x'.repeat(L.maxDescriptionChars);
      o.warnings = Array.from({ length: L.maxWarnings }, () => 'x'.repeat(L.maxWarningChars));
      expect(codes(o)).toEqual([]);
    });

    it('rejects more sentences than the maximum', () => {
      const many = Array.from({ length: L.maxSentences + 1 }, (_, i) => makeSentence(i, `Word${i}.`));
      const o = {
        schemaVersion: 'storybook-analysis.agent.v1',
        sentences: many.map((s) => ({ id: s.id, index: s.index, entitySlugs: [], actions: [] })),
        entities: [],
        vocabulary: [],
        warnings: [],
      };
      expect(codes(o, many)).toEqual(['LIMIT_EXCEEDED']);
    });
  });

  describe('vocabulary grounding against the authoritative text', () => {
    it('matches whole words case-insensitively', () => {
      const o = valid();
      o.vocabulary = [
        { word: 'LITTLE', sentenceIds: ['s1'], entitySlugs: [] },
        { word: 'river', sentenceIds: ['s2'], entitySlugs: [] },
      ];
      expect(codes(o)).toEqual([]);
    });

    it('rejects a vocabulary entry with empty sentenceIds', () => {
      const o = valid();
      o.vocabulary[0].sentenceIds = [];
      const r = validateAgentOutput(o, sentences);
      expect(!r.ok && r.issues.map((i) => [i.code, i.path])).toEqual([
        ['EMPTY_VOCAB_SENTENCE_IDS', 'vocabulary[0].sentenceIds'],
      ]);
    });

    it('rejects a substring that is not a whole word', () => {
      const o = valid();
      o.vocabulary[0] = { word: 'litt', sentenceIds: ['s1'], entitySlugs: [] };
      expect(codes(o)).toEqual(['VOCAB_NOT_IN_TEXT']);
    });

    it('rejects an "ofthe" corruption: the word is not in the authoritative text', () => {
      // Authoritative text contains "of the". A corrupted model copy "ofthe" must not become vocabulary.
      const o = valid();
      o.vocabulary[1] = { word: 'ofthe', sentenceIds: ['s2'], entitySlugs: [] };
      expect(codes(o)).toEqual(['VOCAB_NOT_IN_TEXT']);
      // The correct words remain valid.
      o.vocabulary[1] = { word: 'of', sentenceIds: ['s2'], entitySlugs: [] };
      expect(codes(o)).toEqual([]);
    });

    it('requires the word in every listed sentence', () => {
      const o = valid();
      o.vocabulary[0] = { word: 'fox', sentenceIds: ['s1', 's2'], entitySlugs: [] };
      const r = validateAgentOutput(o, sentences);
      expect(!r.ok && r.issues.map((i) => [i.code, i.path])).toEqual([['VOCAB_NOT_IN_TEXT', 'vocabulary[0].sentenceIds[1]']]);
    });

    it('uses Segmenter text even when the agent output carries different text', () => {
      const o = valid();
      o.sentences[1].text = 'The cat sat.'; // rejected as unknown field, never used for grounding
      o.vocabulary[1] = { word: 'cat', sentenceIds: ['s2'], entitySlugs: [] };
      const c = codes(o);
      expect(c).toContain('UNKNOWN_FIELD');
      expect(c).toContain('VOCAB_NOT_IN_TEXT');
    });

    it('treats punctuation as a word boundary and letters/digits as word characters', () => {
      expect(containsWholeWord('Stop! said Tom.', 'stop')).toBe(true);
      expect(containsWholeWord('Café au lait', 'caf')).toBe(false);
      expect(containsWholeWord('café', 'café')).toBe(true);
      expect(containsWholeWord('abc2 abc', 'abc')).toBe(true);
      expect(containsWholeWord('abc2', 'abc')).toBe(false);
      expect(containsWholeWord('x', '')).toBe(false);
    });
  });

  it('collects every issue instead of stopping at the first', () => {
    const o = valid();
    o.schemaVersion = 'bad';
    o.entities[0].kind = 'monster';
    o.sentences[0].actions[0].id = 'zzz';
    o.vocabulary[0].word = 'cat';
    expect(codes(o).sort()).toEqual(
      ['INVALID_ACTION_ID', 'INVALID_ENUM', 'SCHEMA_VERSION_MISMATCH', 'VOCAB_NOT_IN_TEXT'].sort(),
    );
  });

  it('gives each issue a path, code, and message', () => {
    const o = valid();
    o.entities[0].kind = 'x';
    const r = validateAgentOutput(o, sentences);
    expect(!r.ok && r.issues[0]).toEqual({
      path: 'entities[0].kind',
      code: 'INVALID_ENUM',
      message: expect.any(String),
    });
  });

  it('returns no value when any issue exists', () => {
    const o = valid();
    o.warnings = [1];
    const r = validateAgentOutput(o, sentences);
    expect(r.ok).toBe(false);
    expect('output' in r).toBe(false);
  });
});

describe('issuesToError', () => {
  const issue = (code: ValidationIssueCode) => ({ path: 'p', code, message: 'm' });

  it('classifies codes', () => {
    expect(classifyIssue('SENTENCE_MISMATCH')).toBe('segmentation');
    expect(classifyIssue('VOCAB_NOT_IN_TEXT')).toBe('integrity');
    expect(classifyIssue('DANGLING_REFERENCE')).toBe('schema');
    expect(classifyIssue('LIMIT_EXCEEDED')).toBe('schema');
  });

  it('applies precedence segmentation > schema > integrity', () => {
    expect(issuesToError([issue('VOCAB_NOT_IN_TEXT'), issue('INVALID_SLUG'), issue('SENTENCE_MISMATCH')]).code).toBe(
      'SEGMENTATION_MISMATCH',
    );
    expect(issuesToError([issue('VOCAB_NOT_IN_TEXT'), issue('INVALID_SLUG')]).code).toBe('SCHEMA_INVALID');
    expect(issuesToError([issue('DUPLICATE_VOCAB_WORD')]).code).toBe('INTEGRITY_VIOLATION');
  });

  it('caps details.issues at 100 and reports the total', () => {
    const many = Array.from({ length: 250 }, () => issue('INVALID_SLUG'));
    const e = issuesToError(many);
    expect((e.details.issues as unknown[]).length).toBe(MAX_REPORTED_ISSUES);
    expect(e.details.issueCount).toBe(250);
    const few = issuesToError(many.slice(0, 3));
    expect((few.details.issues as unknown[]).length).toBe(3);
    expect(few.details.issueCount).toBe(3);
  });

  it('carries no analysis field', () => {
    expect('analysis' in issuesToError([issue('INVALID_SLUG')])).toBe(false);
  });
});
