/* eslint-disable @typescript-eslint/no-explicit-any */
import { afterAll, describe, expect, it } from 'vitest';
import fc from 'fast-check';
import type { ScenePlan, StorybookAnalysis } from '@wonderpages/shared';
import { matchesSpokenAnswer } from '@wonderpages/xr-behaviors';
import { compileScenePlan } from '../src/planning/compiler';
import { activityId } from '../src/planning/interaction';
import { cardWordOrder } from '../src/planning/prompts';
import { compilableIntentArb } from './support/compilableIntent';
import { ANALYSIS, ENTITY_SLUGS, isProperName, validIntentArb } from './support/scenePlanArbitrary';

const NUM_RUNS = 150;
const runCounts: Record<string, number> = { P12: 0, P13: 0, P16: 0, P17: 0, P18: 0, P19: 0, P23: 0 };
/** Evidence that the generators exercise what each property claims to cover. */
const coverage: Record<string, number> = {};
const cover = (key: string, n = 1): void => {
  coverage[key] = (coverage[key] ?? 0) + n;
};
afterAll(() => {
  console.log(`[Compiler PBT runs] ${JSON.stringify(runCounts)}`);
  console.log(`[Compiler PBT coverage] ${JSON.stringify(coverage)}`);
});

function compileOk(intent: unknown, analysis: StorybookAnalysis = ANALYSIS): ScenePlan {
  const r = compileScenePlan(structuredClone(intent), analysis);
  if (!r.ok) throw new Error(`compile failed: ${r.error.code} ${JSON.stringify(r.error.details).slice(0, 600)}`);
  return r.plan;
}

const labelOf = (slug: string): string => ANALYSIS.entities.find((e) => e.slug === slug)!.label;

// ---------------------------------------------------------------------------
// Property 12 (compile level)
// ---------------------------------------------------------------------------

/** Independent oracle: first sentence (analysis order) with an entity needing both grab and poke. */
function firstConflict(intent: any): { sentenceId: string; entitySlug: string; activityIds: string[] } | undefined {
  for (const sentence of ANALYSIS.sentences) {
    const s = intent.sentences.find((x: any) => x.sentenceId === sentence.id);
    const grab = (slug: string, a: any) => a.category === 'spatial-placement' && a.subjectSlugs.includes(slug);
    const poke = (slug: string, a: any) => a.category === 'sound-association' && a.entitySlug === slug;
    for (const slug of s.visibleEntitySlugs) {
      if (s.activities.some((a: any) => grab(slug, a)) && s.activities.some((a: any) => poke(slug, a))) {
        const activityIds = s.activities
          .map((a: any, i: number) => (grab(slug, a) || poke(slug, a) ? activityId(sentence.id, i) : undefined))
          .filter((x: string | undefined): x is string => x !== undefined);
        return { sentenceId: sentence.id, entitySlug: slug, activityIds };
      }
    }
  }
  return undefined;
}

describe('compiler properties', () => {
  // Feature: scene-interaction-planner, Property 12: Conflicting interaction requirements are always rejected, never resolved by substitution
  it('Property 12: Conflicting interaction requirements are always rejected, never resolved by substitution', () => {
    fc.assert(
      fc.property(validIntentArb, fc.constantFrom(0, 2), fc.nat({ max: 10 }), fc.constantFrom('touch-to-hear', 'hear-and-find'), (valid, si, at, mode) => {
        runCounts.P12!++;
        const intent: any = structuredClone(valid);
        const acts: any[] = intent.sentences[si].activities;
        const grab = { category: 'spatial-placement', subjectSlugs: ['kitten'], relation: 'near', referenceSlug: 'ball', grounding: 'sentence' };
        const poke = { category: 'sound-association', mode, entitySlug: 'kitten', soundId: 'kitten-sound', grounding: 'sentence' };
        acts.splice(at % (acts.length + 1), 0, grab);
        acts.splice(at % (acts.length + 1), 0, poke);
        const expected = firstConflict(intent)!;
        expect(expected).toBeDefined();

        const r = compileScenePlan(structuredClone(intent), ANALYSIS);
        expect(r.ok).toBe(false);
        if (r.ok) return;
        expect('plan' in r).toBe(false);
        expect(r.error.code).toBe('INTERACTION_CONFLICT');
        expect(r.error.details).toMatchObject(expected);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  // Feature: scene-interaction-planner, Property 13: Asset and sound requirements are deduped by id with a complete reference union
  it('Property 13: Asset and sound requirements are deduped by id with a complete reference union', () => {
    fc.assert(
      fc.property(compilableIntentArb, fc.array(fc.boolean(), { minLength: 6, maxLength: 6 }), (base, mask) => {
        runCounts.P13!++;
        const intent: any = structuredClone(base);
        const group = ENTITY_SLUGS.map((_, i) => i).filter((i) => mask[i]);
        if (group.length >= 2) {
          const first = intent.assets[group[0]!];
          for (const i of group) {
            intent.assets[i].assetId = 'shared-model';
            intent.assets[i].source = structuredClone(first.source);
            intent.assets[i].heightMeters = first.heightMeters;
          }
          cover('P13.sharedAssetGroup');
        }
        const plan = compileOk(intent);

        // Oracle: group by id in first-appearance order.
        const byId = new Map<string, string[]>();
        for (const a of intent.assets) byId.set(a.assetId, [...new Set([...(byId.get(a.assetId) ?? []), a.entitySlug])]);
        const visibleIn = (slug: string) => intent.sentences.filter((s: any) => s.visibleEntitySlugs.includes(slug)).map((s: any) => s.sentenceId);
        const expectedAssets = [...byId.entries()]
          .map(([assetId, entitySlugs]) => ({
            assetId,
            entitySlugs,
            sentenceIds: ANALYSIS.sentences.map((s) => s.id).filter((id) => entitySlugs.some((e) => visibleIn(e).includes(id))),
          }))
          .filter((a) => a.sentenceIds.length > 0);
        expect(plan.assetRequirements.map((r) => r.assetId)).toEqual(expectedAssets.map((a) => a.assetId)); // one per id
        for (const exp of expectedAssets) {
          const got = plan.assetRequirements.find((r) => r.assetId === exp.assetId)!;
          expect(got.entitySlugs).toEqual(exp.entitySlugs);
          expect(got.sentenceIds).toEqual(exp.sentenceIds);
          const declared = intent.assets.find((a: any) => a.assetId === exp.assetId);
          expect(got.source).toEqual(declared.source); // generation prompt passes through unchanged
          expect(got.heightMeters).toBe(declared.heightMeters);
          if (exp.entitySlugs.length > 1) cover('P13.multiEntityAsset');
          if (exp.sentenceIds.length > 1) cover('P13.multiSentenceAsset');
        }

        const refs = new Map<string, Set<string>>();
        for (const s of intent.sentences) {
          for (const a of s.activities) {
            const id = a.category === 'sound-association' ? a.soundId : a.category === 'see-and-speak' && a.hint?.soundId ? a.hint.soundId : undefined;
            if (id) refs.set(id, new Set([...(refs.get(id) ?? []), s.sentenceId]));
          }
        }
        const expectedSounds = intent.sounds.filter((s: any) => refs.has(s.soundId));
        expect(plan.soundRequirements.map((r) => r.soundId)).toEqual(expectedSounds.map((s: any) => s.soundId));
        for (const s of expectedSounds) {
          const got = plan.soundRequirements.find((r) => r.soundId === s.soundId)!;
          expect(got.sentenceIds).toEqual(ANALYSIS.sentences.map((x) => x.id).filter((id) => refs.get(s.soundId)!.has(id)));
          expect(got.prompt).toBe(s.prompt);
          expect(got.durationSeconds).toBe(s.durationSeconds);
          if (got.sentenceIds.length > 1) cover('P13.multiSentenceSound');
        }
      }),
      { numRuns: NUM_RUNS },
    );
  });

  // Feature: scene-interaction-planner, Property 16: Every child-facing string comes from a fixed template, never from agent-supplied free text
  it('Property 16: Every child-facing string comes from a fixed template, never from agent-supplied free text', () => {
    const MARK = 'Zorbleflux';
    const article = (w: string) => (/^[aeiou]/i.test(w) ? 'an' : 'a');
    const PHRASE: Record<string, string> = {
      near: 'near', beside: 'beside', inside: 'inside', on: 'on', under: 'under', above: 'above', below: 'below', 'in-front-of': 'in front of', behind: 'behind',
    };
    fc.assert(
      fc.property(
        compilableIntentArb,
        fc.constantFrom('top', 'sentence', 'activity', 'hint', 'asset', 'sound'),
        fc.constantFrom('prompt', 'text', 'label', 'hintText'),
        (base, where, field) => {
          runCounts.P16!++;
          // (a) adversarial text in every agent-controlled free-text field that the validator accepts
          const adversarial: any = structuredClone(base);
          for (const a of adversarial.assets) {
            if (a.source.kind === 'generate') a.source.prompt = `${MARK} generated toy`;
            else {
              a.source.shape = MARK;
              a.source.color = `${MARK} red`;
            }
          }
          for (const s of adversarial.sounds) s.prompt = `${MARK} sound effect`;
          const plan = compileOk(adversarial);
          const strings: string[] = [];
          adversarial.sentences.forEach((si: any, sIdx: number) => {
            si.activities.forEach((a: any, aIdx: number) => {
              const c: any = plan.sentences[sIdx]!.activities[aIdx];
              const label = labelOf(a.entitySlug ?? a.referenceSlug);
              const refer = (slug: string): string => (isProperName(base, slug) ? labelOf(slug) : `the ${labelOf(slug).toLowerCase()}`);
              switch (a.category) {
                case 'see-and-speak': {
                  const word = a.word.toLowerCase();
                  const expectedKeys = ['independentRecall', 'guidedRepetition', 'nonverbal', ...(a.hint ? ['hint'] : [])].sort();
                  expect(Object.keys(c.prompts).sort()).toEqual(expectedKeys);
                  const proper = isProperName(base, a.entitySlug);
                  expect(c.prompts.independentRecall).toBe(proper ? 'Who is this?' : 'What is this?');
                  expect(c.prompts.guidedRepetition).toBe(
                    proper && word === label.toLowerCase() ? `This is ${label}. Can you say ${label}?` : `This is ${article(word)} ${word}. Can you say ${word}?`,
                  );
                  expect(c.prompts.nonverbal).toBe('Can you tap the word that matches?');
                  if (a.hint) {
                    expect(c.prompts.hint).toBe(
                      a.hint.type === 'phonetic'
                        ? `It starts with the letter ${word[0]!.toUpperCase()}.`
                        : `It's a kind of ${a.hint.category}.${a.hint.soundId ? ' Listen to the sound it makes.' : ''}`,
                    );
                  }
                  strings.push(...Object.values<string>(c.prompts));
                  break;
                }
                case 'spatial-placement': {
                  const subjects = a.subjectSlugs.map(refer).join(' and ');
                  const ref = refer(a.referenceSlug);
                  expect(c.prompt).toBe(a.relation === 'give-to' ? `Can you give ${subjects} to ${ref}?` : `Can you put ${subjects} ${PHRASE[a.relation]} ${ref}?`);
                  strings.push(c.prompt);
                  break;
                }
                case 'sound-association':
                  expect(c.prompt).toBe(a.mode === 'touch-to-hear' ? `Touch ${refer(a.entitySlug)} to hear its sound.` : 'Listen! Can you find what made that sound?');
                  strings.push(c.prompt);
                  break;
                case 'word-building':
                  {
                  const spelled = isProperName(base, a.entitySlug) && a.word.toLowerCase() === labelOf(a.entitySlug).toLowerCase() ? labelOf(a.entitySlug) : a.word.toLowerCase();
                  expect(c.prompt).toBe(`Can you spell ${spelled}?`);
                  }
                  strings.push(c.prompt);
                  break;
              }
            });
          });
          expect(strings.length).toBeGreaterThan(0);
          cover('P16.childStrings', strings.length);
          for (const s of strings) expect(s).not.toContain(MARK);

          // (b) free text smuggled in through an undeclared field is rejected, never copied
          const smuggled: any = structuredClone(base);
          const sentence = smuggled.sentences[0];
          const target =
            where === 'top' ? smuggled
            : where === 'sentence' ? sentence
            : where === 'activity' ? sentence.activities[0]
            : where === 'hint' ? (sentence.activities[0].hint ??= { type: 'phonetic' })
            : where === 'asset' ? smuggled.assets[0]
            : smuggled.sounds[0];
          target[`${field}X`] = `${MARK} injected`;
          const r = compileScenePlan(smuggled, ANALYSIS);
          expect(r.ok).toBe(false);
          if (!r.ok) expect(r.error.code).toBe('SCHEMA_INVALID');
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  // Feature: scene-interaction-planner, Property 17: Independent-recall prompt never reveals the target or accepted answers
  it('Property 17: Independent-recall prompt never reveals the target or accepted answers', () => {
    // kitten and ball are never proper names, so their recall prompt is always "What is this?"
    const OBJECT_LEAKS = ['what', 'is', 'this', 'what is', 'is this', 'what is this'];
    fc.assert(
      fc.property(compilableIntentArb, fc.constantFrom('kitten', 'ball'), fc.nat({ max: 5 }), (base, target, pick) => {
        runCounts.P17!++;
        // compiled prompts of every See & Speak in a valid plan
        const plan = compileOk(base);
        for (const sentence of plan.sentences) {
          for (const a of sentence.activities) {
            if (a.category !== 'see-and-speak') continue;
            cover('P17.seeAndSpeak');
            expect(a.prompts.independentRecall).toBe(isProperName(base, a.entitySlug) ? 'Who is this?' : 'What is this?');
            expect(matchesSpokenAnswer(a.prompts.independentRecall, a.acceptedAnswers)).toBe(false);
            expect(matchesSpokenAnswer(a.prompts.independentRecall, [a.word])).toBe(false);
          }
        }
        // an accepted answer that occurs in the prompt is rejected
        const leaky: any = structuredClone(base);
        const leaks = OBJECT_LEAKS;
        leaky.sentences[0].activities.push({
          category: 'see-and-speak',
          entitySlug: target,
          word: target,
          acceptedAnswers: [target, leaks[pick % leaks.length]],
          nonverbalAlternative: { mode: 'word-cards', distractorWords: ['apple'] },
          grounding: 'sentence',
        });
        const r = compileScenePlan(leaky, ANALYSIS);
        expect(r.ok).toBe(false);
        if (!r.ok) expect(r.error.code).toBe('SCHEMA_INVALID');
        // the same answer list without the leak compiles
        leaky.sentences[0].activities.pop();
        leaky.sentences[0].activities.push({
          category: 'see-and-speak',
          entitySlug: target,
          word: target,
          acceptedAnswers: [target],
          nonverbalAlternative: { mode: 'word-cards', distractorWords: ['apple'] },
          grounding: 'sentence',
        });
        expect(compileScenePlan(leaky, ANALYSIS).ok).toBe(true);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  // Feature: scene-interaction-planner, Property 18: Word-card order is a deterministic permutation seeded by activity id
  it('Property 18: Word-card order is a deterministic permutation seeded by activity id', () => {
    const wordArb = fc.string({ minLength: 1, maxLength: 8 });
    fc.assert(
      fc.property(fc.string({ maxLength: 20 }), wordArb, fc.array(wordArb, { minLength: 1, maxLength: 3 }), (id, word, distractors) => {
        runCounts.P18!++;
        const input = [word, ...distractors];
        const a = cardWordOrder(id, input);
        expect([...a].sort()).toEqual([...input].sort());
        expect(cardWordOrder(id, input)).toEqual(a);
        expect(input).toEqual([word, ...distractors]); // input untouched
      }),
      { numRuns: NUM_RUNS },
    );
    fc.assert(
      fc.property(compilableIntentArb, (base) => {
        runCounts.P18!++;
        const intent: any = structuredClone(base);
        const plan = compileOk(intent);
        const again = compileOk(intent);
        expect(again).toEqual(plan); // deterministic end to end
        plan.sentences.forEach((s, sIdx) =>
          s.activities.forEach((a, aIdx) => {
            if (a.category !== 'see-and-speak') return;
            const src = intent.sentences[sIdx].activities[aIdx];
            cover('P18.compiledCards');
            expect([...a.nonverbal.cardWords].sort()).toEqual([src.word.toLowerCase(), ...src.nonverbalAlternative.distractorWords.map((w: string) => w.toLowerCase())].sort());
            expect(a.nonverbal.cardWords).toEqual(cardWordOrder(a.id, [a.word, ...src.nonverbalAlternative.distractorWords]));
          }),
        );
      }),
      { numRuns: NUM_RUNS },
    );
  });

  // Feature: scene-interaction-planner, Property 19: Compiled sentence text always equals the source analysis text
  it('Property 19: Compiled sentence text always equals the source analysis text', () => {
    const textArb = fc.string({ maxLength: 60 });
    fc.assert(
      fc.property(compilableIntentArb, fc.array(textArb, { minLength: 4, maxLength: 4 }), (generated, texts) => {
        runCounts.P19!++;
        // Random sentence text cannot contain a character's name, so the
        // proper-name check (label must occur in the text) would reject it.
        const base: any = structuredClone(generated);
        for (const e of base.entityAffordances) delete e.properName;
        const analysis: StorybookAnalysis = { ...ANALYSIS, sentences: ANALYSIS.sentences.map((s, i) => ({ ...s, text: texts[i]! })) };
        const plan = compileOk(base, analysis);
        expect(plan.sentences.map((s) => s.text)).toEqual(texts);
        expect(plan.sentences.map((s) => s.sentenceId)).toEqual(analysis.sentences.map((s) => s.id));
        // sentence text offered by the intent is rejected, not copied
        const smuggled: any = structuredClone(base);
        smuggled.sentences[1].text = 'INJECTED TEXT';
        const r = compileScenePlan(smuggled, analysis);
        expect(r.ok).toBe(false);
        if (!r.ok) expect(r.error.code).toBe('SCHEMA_INVALID');
      }),
      { numRuns: NUM_RUNS },
    );
  });

  // Feature: scene-interaction-planner, Property 23: Compiled slot count always equals the normalized letter sequence length
  it('Property 23: Compiled slot count always equals the normalized letter sequence length', () => {
    fc.assert(
      fc.property(compilableIntentArb, (base) => {
        runCounts.P23!++;
        const intent: any = structuredClone(base);
        const plan = compileOk(intent);
        plan.sentences.forEach((s, sIdx) =>
          s.activities.forEach((a, aIdx) => {
            if (a.category !== 'word-building') return;
            cover('P23.wordBuilding');
            const word: string = intent.sentences[sIdx].activities[aIdx].word;
            expect(a.letterSequence.letters).toBe(word.toUpperCase());
            expect(a.letterSequence.slotCount).toBe(a.letterSequence.letters.length);
            expect(Object.keys(a.letterSequence).sort()).toEqual(['letters', 'slotCount']);
            expect(Object.keys(a).sort()).toEqual(['category', 'entitySlug', 'grounding', 'id', 'letterSequence', 'prompt']);
          }),
        );
      }),
      { numRuns: NUM_RUNS },
    );
  });
});
