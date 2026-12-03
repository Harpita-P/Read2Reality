import { describe, expect, it } from 'vitest';
import { AGENT_OUTPUT_SCHEMA_VERSION, DISCOVERY_CONFIG, DISCOVERY_ANALYSIS_SCHEMA_VERSION, type AgentOutput, type ValidationIssue } from '@wonderpages/shared';
import { assembleAnalysis } from '../src/analysis/assemble';
import { validateDiscoveries } from '../src/analysis/discoveryValidator';
import { validateDiscoveryOutput } from '../src/analysis/discoveryService';
import { buildPrompt } from '../src/analysis/prompt';
import { validateAgentOutput } from '../src/analysis/validator';
import { ANALYSIS } from './support/scenePlanArbitrary';
import { FACTS, ANALYSIS_WITH_DISCOVERIES, discovery, fact } from './support/discoveryFixtures';

const ctx = {
  entities: ANALYSIS.entities.map((e) => ({ slug: e.slug, label: e.label, kind: e.kind })),
  sentences: ANALYSIS.sentences.map((s) => ({ id: s.id, text: s.text })),
};
const run = (raw: unknown): ValidationIssue[] => {
  const issues: ValidationIssue[] = [];
  validateDiscoveries(raw, 'discoveries', ctx, issues);
  return issues;
};
const codes = (raw: unknown): string[] => run(raw).map((i) => i.code);
const withFacts = (...texts: string[]) => [discovery('apple', 'apple', texts.map((t, i) => fact(t, `concept ${i}`)))];
const OK = ['Apples grow on trees in orchards', 'Seeds inside an apple can grow into new trees', 'Cider is a drink pressed from fruit'];

describe('discovery analyst validation', () => {
  it('accepts valid discoveries, including none', () => {
    for (const d of Object.values(FACTS)) expect(run([d]), d.entityRef).toEqual([]);
    expect(run(Object.values(FACTS).slice(0, DISCOVERY_CONFIG.maxPerPage))).toEqual([]);
    expect(run([])).toEqual([]);
    expect(codes(withFacts(...OK))).toEqual([]);
  });

  it('rejects a fact count other than 3', () => {
    expect(codes(withFacts(OK[0]!, OK[1]!))).toContain('DISCOVERY_FACT_COUNT');
    expect(codes(withFacts(...OK, 'Apples float in water'))).toContain('DISCOVERY_FACT_COUNT');
  });

  it('rejects duplicate facts after normalisation', () => {
    expect(codes(withFacts(OK[0]!, OK[1]!, 'apples GROW on trees, in orchards!'))).toContain('DISCOVERY_FACT_DUPLICATE');
  });

  it('enforces the word limit', () => {
    const exact = Array.from({ length: DISCOVERY_CONFIG.maxFactWords }, (_, i) => `wordy${i}`).join(' ');
    expect(codes(withFacts(OK[0]!, OK[1]!, exact))).toEqual([]);
    expect(codes(withFacts(OK[0]!, OK[1]!, `${exact} extra`))).toContain('DISCOVERY_FACT_LENGTH');
  });

  it('rejects a fact that repeats a story sentence', () => {
    expect(codes(withFacts(OK[0]!, OK[1]!, 'Lily picks a green apple from the basket'))).toContain('DISCOVERY_FACT_OVERLAP');
    expect(codes(withFacts(OK[0]!, OK[1]!, 'Lily picks a green apple'))).toContain('DISCOVERY_FACT_OVERLAP');
  });

  it('rejects unhedged generalisations unless hedged or qualified', () => {
    for (const bad of ['All apples are red', 'Apples are always sweet', 'Every apple has seeds', 'Apples never rot']) {
      expect(codes(withFacts(OK[0]!, OK[1]!, bad)), bad).toContain('DISCOVERY_FACT_GENERALISATION');
    }
    expect(codes(withFacts(OK[0]!, OK[1]!, 'Most apples are red'))).toEqual([]);
    expect(codes(withFacts(OK[0]!, OK[1]!, 'Apples are often sweet'))).toEqual([]);
    const qualified = [discovery('apple', 'apple', [fact(OK[0]!, 'a'), fact(OK[1]!, 'b'), fact('All apples have a core', 'c', { qualifier: true })])];
    expect(codes(qualified)).toEqual([]);
  });

  it('rejects banned terms in facts and words', () => {
    expect(codes(withFacts(OK[0]!, OK[1]!, 'A bad apple can kill a tree'))).toContain('DISCOVERY_BANNED_TERM');
    expect(codes([discovery('apple', 'weapon', FACTS.apple!.facts)])).toContain('DISCOVERY_BANNED_TERM');
  });

  it('requires an existing, suitable entity and a non-empty visual concept', () => {
    expect(codes([discovery('ghost', 'ghost', FACTS.apple!.facts)])).toContain('DISCOVERY_ENTITY_INVALID');
    expect(codes([discovery('lily', 'lily', FACTS.apple!.facts)])).toContain('DISCOVERY_ENTITY_INVALID'); // a named character
    const empty = discovery('apple', 'apple', FACTS.apple!.facts.map((f, i) => (i === 0 ? { ...f, visualConcept: { name: '', description: 'x' } } : f)));
    expect(codes([empty])).toContain('DISCOVERY_VISUAL_INVALID');
  });

  it('limits discoveries per page and names the path', () => {
    const many = ['apple', 'ball', 'kitten', 'basket'].map((r) => FACTS[r]!);
    // Over-production is trimmed to the page limit, not rejected.
    const issues: ValidationIssue[] = [];
    const kept = validateDiscoveries(many, 'discoveries', ctx, issues);
    expect(issues).toEqual([]);
    expect(kept).toHaveLength(DISCOVERY_CONFIG.maxPerPage);
    expect(kept![0]!.entityRef).toBe('apple');
    const issue = run(withFacts(OK[0]!, OK[1]!, 'Lily picks a green apple from the basket'))[0]!;
    expect(issue.path).toBe('discoveries[0].facts[2].text');
  });

  it('rejects unknown fields and a non-supplemental source', () => {
    const f = { ...fact(OK[0]!, 'a'), source: 'story' } as unknown;
    expect(codes([{ word: 'apple', entityRef: 'apple', facts: [f, fact(OK[1]!, 'b'), fact(OK[2]!, 'c')], extra: 1 }])).toEqual(expect.arrayContaining(['INVALID_ENUM', 'UNKNOWN_FIELD']));
  });
});

describe('discovery mode and backward compatibility', () => {
  it('validates the discovery-only agent output', () => {
    const ok = validateDiscoveryOutput({ schemaVersion: DISCOVERY_ANALYSIS_SCHEMA_VERSION, discoveries: [FACTS.apple] }, ANALYSIS);
    expect(ok.ok).toBe(true);
    expect(validateDiscoveryOutput({ schemaVersion: 'x', discoveries: [] }, ANALYSIS).ok).toBe(false);
    expect(validateDiscoveryOutput({ schemaVersion: DISCOVERY_ANALYSIS_SCHEMA_VERSION, discoveries: [], sentences: [] }, ANALYSIS).ok).toBe(false);
  });

  it('keeps old agent outputs valid and carries optional discoveries through assembly', () => {
    const output: AgentOutput = {
      schemaVersion: AGENT_OUTPUT_SCHEMA_VERSION,
      sentences: ANALYSIS.sentences.map((s) => ({ id: s.id, index: s.index, entitySlugs: s.entitySlugs, actions: s.actions })),
      entities: ANALYSIS.entities,
      vocabulary: ANALYSIS.vocabulary,
      warnings: [],
    };
    const segmented = ANALYSIS.sentences.map((s) => ({ id: s.id, index: s.index, text: s.text, sourceRange: s.sourceRange }));
    const old = validateAgentOutput(output, segmented);
    expect(old.ok).toBe(true);
    expect('discoveries' in assembleAnalysis(segmented, output)).toBe(false);

    const enriched = validateAgentOutput({ ...output, discoveries: [FACTS.apple] }, segmented);
    expect(enriched.ok).toBe(true);
    expect(assembleAnalysis(segmented, { ...output, discoveries: [FACTS.apple!] }).discoveries).toEqual([FACTS.apple]);
    const bad = validateAgentOutput({ ...output, discoveries: [discovery('apple', 'apple', [])] }, segmented);
    expect(bad.ok).toBe(false);
  });

  it('adds the discovery config to the prompt only on request', () => {
    const segmented = ANALYSIS.sentences.map((s) => ({ id: s.id, index: s.index, text: s.text, sourceRange: s.sourceRange }));
    expect(buildPrompt(segmented)).not.toContain('discovery_config');
    expect(buildPrompt(segmented, { discoveries: true })).toContain(`"maxDiscoveries":${DISCOVERY_CONFIG.maxPerPage}`);
    expect(ANALYSIS_WITH_DISCOVERIES.discoveries).toHaveLength(5);
  });
});
