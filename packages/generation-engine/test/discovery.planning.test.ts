/* eslint-disable @typescript-eslint/no-explicit-any */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { DISCOVERY_PLAN_SCHEMA_VERSION, type AssetManifest, type ScenePlan } from '@wonderpages/shared';
import { compileScenePlan, toSceneGraph } from '../src/planning/compiler';
import { stripDiscoveries } from '../src/planning/discovery';
import { validateDiscoveryPlanOutput } from '../src/planning/discoveryService';
import { validateScenePlanIntent } from '../src/planning/validator';
import { compilableIntentArb } from './support/compilableIntent';
import { CAVE_PROMPT, ANALYSIS_WITH_DISCOVERIES as ANALYSIS } from './support/discoveryFixtures';

const base: any = fc.sample(compilableIntentArb, { seed: 7, numRuns: 1 })[0];

const procedural = (shape: string, color = 'yellow', heightMeters = 0.1) => ({ kind: 'procedural', shape, color, heightMeters });
const generate = (prompt: string, heightMeters = 0.2) => ({ kind: 'generate', prompt, heightMeters });
const facts = (...visuals: unknown[]) => visuals.map((visual, factIndex) => ({ factIndex, visual }));

const DISCOVERIES = [
  { entityRef: 'apple', facts: facts(procedural('crescent+star'), generate(CAVE_PROMPT), { kind: 'story-entity', entitySlug: 'basket', heightMeters: 0.1 }) },
  {
    entityRef: 'ball',
    facts: facts(procedural('crescent+star', 'Yellow', 0.12), generate(` ${CAVE_PROMPT.toLowerCase()}. `), procedural('egg', 'white', 0.05)),
  },
];

const compile = (discoveries?: unknown) => compileScenePlan({ ...structuredClone(base), ...(discoveries === undefined ? {} : { discoveries }) }, ANALYSIS);
const manifestFor = (plan: ScenePlan): AssetManifest =>
  Object.fromEntries([...plan.assetRequirements, ...(plan.discoveryEntities ?? [])].map((a) => [a.assetId, { url: `assets/${a.assetId}.glb` }]));

describe('architect discoveries: validation', () => {
  const issuesFor = (discoveries: unknown) => {
    const r = validateScenePlanIntent({ ...structuredClone(base), discoveries }, ANALYSIS);
    return r.ok ? [] : r.issues.map((i) => i.code);
  };

  it('accepts valid discoveries and an empty list', () => {
    expect(issuesFor(DISCOVERIES)).toEqual([]);
    expect(issuesFor([])).toEqual([]);
  });

  it('rejects an unknown entityRef, a bad shape token and a dangling story entity', () => {
    expect(issuesFor([{ ...DISCOVERIES[0], entityRef: 'ghost' }])).toContain('DISCOVERY_ENTITY_INVALID');
    expect(issuesFor([{ entityRef: 'apple', facts: facts(procedural('crescent+banana'), procedural('egg'), procedural('star')) }])).toContain('DISCOVERY_VISUAL_INVALID');
    expect(issuesFor([{ entityRef: 'apple', facts: facts(procedural('star'), procedural('egg'), { kind: 'story-entity', entitySlug: 'ghost', heightMeters: 0.1 }) }])).toContain('DANGLING_REFERENCE');
  });

  it('rejects wrong fact counts, oversized visuals and too many discoveries', () => {
    expect(issuesFor([{ entityRef: 'apple', facts: facts(procedural('star'), procedural('egg')) }])).toContain('DISCOVERY_FACT_COUNT');
    expect(issuesFor([{ entityRef: 'apple', facts: facts(procedural('star', 'red', 2), procedural('egg'), procedural('arch')) }])).toContain('LIMIT_EXCEEDED');
    const four = ['apple', 'ball', 'kitten', 'basket'].map((entityRef) => ({ ...DISCOVERIES[0], entityRef }));
    expect(issuesFor(four)).toContain('DISCOVERY_LIMIT');
  });

  it('validates a discovery-mode agent output against the compiled plan', () => {
    const plan = (compile() as any).plan as ScenePlan;
    const ok = validateDiscoveryPlanOutput({ schemaVersion: DISCOVERY_PLAN_SCHEMA_VERSION, discoveries: DISCOVERIES }, plan, ANALYSIS);
    expect(ok.ok).toBe(true);
    expect(validateDiscoveryPlanOutput({ schemaVersion: DISCOVERY_PLAN_SCHEMA_VERSION, discoveries: DISCOVERIES, assets: [] }, plan, ANALYSIS).ok).toBe(false);
  });
});

describe('compiler: discoveries', () => {
  it('dedups identical visuals across discoveries and keeps ids separate from story ids', () => {
    const r = compile(DISCOVERIES) as any;
    expect(r.ok).toBe(true);
    const plan: ScenePlan = r.plan;
    // crescent+star (same shape and colour) and the cave (same normalised prompt and height) are shared.
    expect(plan.discoveryEntities).toHaveLength(3);
    const ids = plan.discoveryEntities!.map((e) => e.id);
    expect(new Set(ids).size).toBe(3);
    const story = new Set([...ANALYSIS.entities.map((e) => e.slug), ...plan.assetRequirements.map((a) => a.assetId)]);
    for (const id of ids) {
      expect(id.startsWith('d-')).toBe(true);
      expect(story.has(id)).toBe(false);
    }
    const [apple, ball] = plan.discoveries!;
    expect(apple!.facts[0]!.visual.assetId).toBe(ball!.facts[0]!.visual.assetId);
    expect(apple!.facts[1]!.visual.assetId).toBe(ball!.facts[1]!.visual.assetId);
    // Story entity reuse points at a story asset and adds no entity.
    expect(apple!.facts[2]!.visual.storyAsset).toBe(true);
    expect(plan.assetRequirements.some((a) => a.assetId === apple!.facts[2]!.visual.assetId)).toBe(true);
    // Text and concepts come from the analysis.
    expect(apple!.facts.map((f) => f.text)).toEqual(ANALYSIS.discoveries!.find((d) => d.entityRef === 'apple')!.facts.map((f) => f.text));
  });

  it('is identical to the old output without discoveries', () => {
    const without = compile() as any;
    const empty = compile([]) as any;
    expect(without.ok && empty.ok).toBe(true);
    expect('discoveries' in without.plan || 'discoveryEntities' in without.plan).toBe(false);
    expect(empty.plan).toEqual(without.plan);
    expect(JSON.stringify(stripDiscoveries((compile(DISCOVERIES) as any).plan))).toBe(JSON.stringify(without.plan));
  });

  it('keeps discovery entities out of scene graphs, scene configurations and activities', () => {
    const without = (compile() as any).plan as ScenePlan;
    const withD = (compile(DISCOVERIES) as any).plan as ScenePlan;
    expect(withD.sentences).toEqual(without.sentences);
    expect(withD.assetRequirements).toEqual(without.assetRequirements);
    expect(withD.soundRequirements).toEqual(without.soundRequirements);
    const discoveryIds = new Set(withD.discoveryEntities!.map((e) => e.id));
    for (const s of withD.sentences) {
      const g = toSceneGraph(withD, s.sentenceId, manifestFor(withD));
      expect(g).toEqual(toSceneGraph(without, s.sentenceId, manifestFor(without)));
      expect(g.graph.entities.some((e) => discoveryIds.has(e.slug))).toBe(false);
      expect(s.entities.some((e) => discoveryIds.has(e.slug))).toBe(false);
      expect(JSON.stringify(s.activities)).not.toMatch(/"d-/);
    }
  });
});
