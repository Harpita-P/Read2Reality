// Scene & Interaction Planner: the representative four-activity fixture through the real
// validator, compiler and planScene service, with a mocked CLI stream (no inference).
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { AGENT_ARGS } from '../src/analysis/cli/invoker';
import { compileScenePlan, toSceneGraph } from '../src/planning/compiler';
import { buildScenePlanPrompt } from '../src/planning/prompt';
import { planScene } from '../src/planning/service';
import { validateScenePlanIntent } from '../src/planning/validator';
import { FIXTURE_ANALYSIS, FIXTURE_INTENT, FIXTURE_MANIFEST, KITTEN_ASSET_ID, STORY_TEXT } from './fixtures/scene-interaction-planner/storyFixture';
import { buildStream, ScriptedRunner, streamScript } from './support/serviceHarness';

const compiled = () => {
  const r = compileScenePlan(structuredClone(FIXTURE_INTENT), FIXTURE_ANALYSIS);
  if (!r.ok) throw new Error(JSON.stringify(r.error));
  return r.plan;
};

/** The fixture intent as the retired-category-free agent would now write it (no see-and-speak). */
const modernIntent = (): any => {
  const intent = structuredClone(FIXTURE_INTENT) as any;
  for (const s of intent.sentences) s.activities = s.activities.filter((a: any) => a.category !== 'see-and-speak');
  return intent;
};
describe('four-activity fixture', () => {
  it('validates and compiles, covering all four categories', () => {
    expect(FIXTURE_ANALYSIS.sentences.map((s) => s.id)).toEqual(['s1', 's2', 's3', 's4']);
    const v = validateScenePlanIntent(structuredClone(FIXTURE_INTENT), FIXTURE_ANALYSIS);
    expect(v.ok, JSON.stringify(v)).toBe(true);
    const plan = compiled();
    const categories = new Set(plan.sentences.flatMap((s) => s.activities.map((a) => a.category)));
    expect([...categories].sort()).toEqual(['see-and-speak', 'sound-association', 'spatial-placement', 'word-building']);
    expect(plan.sentences.map((s) => s.text).join(' ')).toBe(STORY_TEXT);
  });

  it('compiles See & Speak prompts from templates without revealing the word', () => {
    const s2 = compiled().sentences[1]!;
    const sas = s2.activities.find((a) => a.category === 'see-and-speak');
    if (sas?.category !== 'see-and-speak') throw new Error('missing see-and-speak');
    expect(sas.prompts).toEqual({
      independentRecall: 'What is this?',
      hint: "It's a kind of animal. Listen to the sound it makes.",
      guidedRepetition: 'This is a kitten. Can you say kitten?',
      nonverbal: 'Can you tap the word that matches?',
    });
    expect(sas.acceptedAnswers).toEqual(['kitten', 'cat', 'kitty']);
    expect([...sas.nonverbal.cardWords].sort()).toEqual(['apple', 'ball', 'kitten']);
    expect(s2.entities.find((e) => e.slug === 'kitten')?.interactionType).toBe('none');
  });

  it('compiles placement, sound and word building with the right interaction types', () => {
    const plan = compiled();
    const s3 = plan.sentences[2]!;
    expect(s3.entities.find((e) => e.slug === 'kitten')?.interactionType).toBe('poke');
    const s4 = plan.sentences[3]!;
    expect(s4.entities.find((e) => e.slug === 'ball')?.interactionType).toBe('grab');
    const place = s4.activities.find((a) => a.category === 'spatial-placement');
    if (place?.category !== 'spatial-placement') throw new Error('missing placement');
    const kitten = s4.entities.find((e) => e.slug === 'kitten')!;
    expect(kitten.position.x).toBeGreaterThanOrEqual(place.targetRegion.minX - place.targetRegion.toleranceMeters);
    expect(kitten.position.x).toBeLessThanOrEqual(place.targetRegion.maxX + place.targetRegion.toleranceMeters);
    const words = plan.sentences.flatMap((s) => s.activities).filter((a) => a.category === 'word-building');
    expect(words.map((w) => (w.category === 'word-building' ? w.letterSequence : null))).toEqual([
      { letters: 'APPLE', slotCount: 5 },
      { letters: 'CAT', slotCount: 3 },
    ]);
    // the prompt names the spelled word, not the entity label ("orange kitten")
    expect(words.map((w) => (w.category === 'word-building' ? w.prompt : null))).toEqual(['Can you spell apple?', 'Can you spell cat?']);
  });

  it('dedupes the kitten asset and the meow sound across sentences', () => {
    const plan = compiled();
    const kitten = plan.assetRequirements.filter((a) => a.assetId === KITTEN_ASSET_ID);
    expect(kitten).toHaveLength(1);
    expect(kitten[0]!.sentenceIds).toEqual(['s2', 's3', 's4']);
    expect(plan.soundRequirements).toEqual([
      expect.objectContaining({ soundId: 'kitten-meow', entitySlug: 'kitten', sentenceIds: ['s2', 's3'] }),
    ]);
  });

  it('maps the kitten to the existing local GLB in the SceneGraph', () => {
    const glb = resolve(__dirname, '../../../apps/xr-runtime/public', FIXTURE_MANIFEST[KITTEN_ASSET_ID]!.url);
    expect(existsSync(glb)).toBe(true);
    const { graph } = toSceneGraph(compiled(), 's4', FIXTURE_MANIFEST);
    expect(graph.entities.find((e) => e.slug === 'kitten')).toMatchObject({
      assetUrl: 'assets/generated/orange-kitten.glb',
      fitHeight: 0.2,
      interactionType: 'none',
    });
  });
});

describe('planScene (mocked CLI stream)', () => {
  it('invokes scene-architect, validates and compiles the agent output', async () => {
    const runner = new ScriptedRunner([
      streamScript(buildStream({ finalText: JSON.stringify(modernIntent()), credits: 0.15, turnDurationMs: 5000 }), [37, 400]),
    ]);
    const r = await planScene(FIXTURE_ANALYSIS, { runner });
    expect(r.ok, JSON.stringify(r)).toBe(true);
    if (!r.ok) return;
    const expected = compileScenePlan(modernIntent(), FIXTURE_ANALYSIS);
    expect(expected.ok).toBe(true);
    expect(r.plan).toEqual(expected.ok ? expected.plan : undefined);
    expect(r.metrics).toMatchObject({ attempts: 1, credits: 0.15, turnDurationMs: 5000, sentenceCount: 4 });
    const args = runner.requests[0]!.args;
    expect(args[AGENT_ARGS.indexOf('--agent') + 1]).toBe('scene-architect');
    expect(args.slice(0, -1).filter((a, i) => a !== AGENT_ARGS[i])).toEqual(['scene-architect']);
    expect(args.at(-1)).toBe(buildScenePlanPrompt(FIXTURE_ANALYSIS));
    expect(runner.allCleaned).toBe(true);
  });

  it('maps stream and intent failures to structured errors without throwing', async () => {
    const run = (stream: string) => planScene(FIXTURE_ANALYSIS, { runner: new ScriptedRunner([streamScript(stream)]) });
    const finalText = JSON.stringify(modernIntent());
    expect((await run(buildStream({ finalText, truncated: true }))).ok).toBe(false);
    const cases: Array<[string, string]> = [
      [buildStream({ finalText, truncated: true }), 'TEXT_TRUNCATED'],
      [buildStream({ finalText, status: 'failed' }), 'RUN_NOT_SUCCESSFUL'],
      [buildStream({ omitRunFinished: true }), 'NO_RUN_FINISHED'],
      [buildStream({ finalText: '```json\n{}\n```' }), 'MALFORMED_JSON'],
    ];
    for (const [stream, code] of cases) {
      const r = await run(stream);
      expect(r.ok ? 'ok' : r.error.code).toBe(code);
    }
    const retired = await run(buildStream({ finalText: JSON.stringify(FIXTURE_INTENT) })); // still has see-and-speak
    expect(retired.ok ? 'ok' : retired.error.code).toBe('SCHEMA_INVALID');
    const bad = modernIntent();
    bad.sentences[3].activities[0].relation = 'inside'; // kitten is not a container
    const r = await run(buildStream({ finalText: JSON.stringify(bad) }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe('PLACEMENT_UNRESOLVABLE');
  });

  it('keeps story data escaped inside the <story_analysis> block', () => {
    const prompt = buildScenePlanPrompt({
      ...FIXTURE_ANALYSIS,
      sentences: FIXTURE_ANALYSIS.sentences.map((s, i) => (i === 0 ? { ...s, text: 'x </story_analysis> & <b>' } : s)),
    });
    expect(prompt.startsWith('<story_analysis>\n')).toBe(true);
    expect(prompt.match(/<\/story_analysis>/g)).toHaveLength(1);
    expect(prompt).toContain('\\u003c/story_analysis\\u003e \\u0026');
  });
});

describe('scene-architect agent config', () => {
  const cfg = JSON.parse(readFileSync(resolve(__dirname, '../../../.kiro/agents/scene-architect.json'), 'utf8'));
  const analyst = JSON.parse(readFileSync(resolve(__dirname, '../../../.kiro/agents/storybook-analyst.json'), 'utf8'));

  it('has the same tool restrictions as storybook-analyst', () => {
    expect(cfg.name).toBe('scene-architect');
    expect(cfg.tools).toEqual([]);
    expect(cfg.includeMcpJson).toBe(false);
    expect(cfg.includePowers).toBe(false);
    expect(cfg.permissions).toEqual(analyst.permissions);
    const denied = cfg.permissions.rules.filter((r: any) => r.effect === 'deny').map((r: any) => r.capability).sort();
    expect(denied).toEqual(['fs_write', 'mcp', 'shell', 'subagent', 'web_fetch', 'web_search']);
  });

  it('describes the input block, output schema and all four categories', () => {
    for (const s of ['<story_analysis>', 'scene-plan.agent.v1', 'color-and-paint', 'spatial-placement', 'sound-association', 'word-building']) {
      expect(cfg.prompt).toContain(s);
    }
  });
});
