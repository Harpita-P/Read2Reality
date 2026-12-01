/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
  INDEPENDENT_RECALL_PROMPTS,
  cardWordOrder,
  fnv1a32,
  guidedRepetitionPrompt,
  hearAndFindPrompt,
  hintPrompt,
  independentRecallPrompt,
  nonverbalPrompt,
  placementPrompt,
  touchToHearPrompt,
  wordBuildingPrompt,
} from '../src/planning/prompts';
import { validateScenePlanIntent } from '../src/planning/validator';
import { ANALYSIS, validIntentArb } from './support/scenePlanArbitrary';
import { makeCompilable } from './support/compilableIntent';

const kitten = { label: 'Orange Kitten', properName: false };
const ball = { label: 'Red Ball', properName: false };
const apple = { label: 'Green Apple', properName: false };
const lily = { label: 'Lily', properName: true };

describe('child-facing templates', () => {
  it('independent recall: "Who is this?" only for proper names, "What is this?" otherwise', () => {
    expect(independentRecallPrompt(false)).toBe('What is this?');
    expect(independentRecallPrompt(true)).toBe('Who is this?');
    expect(INDEPENDENT_RECALL_PROMPTS).toEqual({ common: 'What is this?', properName: 'Who is this?' });
  });

  it('hint: phonetic letter, semantic category, and the sound suffix only when a soundId is present', () => {
    expect(hintPrompt({ type: 'phonetic' }, 'kitten')).toBe('It starts with the letter K.');
    expect(hintPrompt({ type: 'semantic', category: 'animal' }, 'kitten')).toBe("It's a kind of animal.");
    expect(hintPrompt({ type: 'semantic', category: 'animal', soundId: 'kitten-sound' }, 'kitten')).toBe(
      "It's a kind of animal. Listen to the sound it makes.",
    );
  });

  it('guided repetition: article + target word for common nouns; the label only for a proper name that is the word', () => {
    expect(guidedRepetitionPrompt('ball', 'Red Ball', false)).toBe('This is a ball. Can you say ball?');
    expect(guidedRepetitionPrompt('apple', 'Green Apple', false)).toBe('This is an apple. Can you say apple?');
    expect(guidedRepetitionPrompt('umbrella', 'Umbrella', false)).toBe('This is an umbrella. Can you say umbrella?');
    expect(guidedRepetitionPrompt('lily', 'Lily', true)).toBe('This is Lily. Can you say Lily?');
    expect(guidedRepetitionPrompt('Lily', 'Lily', true)).toBe('This is Lily. Can you say Lily?');
    // proper name, but the target word is something else: drill the word, not the label
    expect(guidedRepetitionPrompt('girl', 'Lily', true)).toBe('This is a girl. Can you say girl?');
    // the kitten is a character-kind animal: never the label
    expect(guidedRepetitionPrompt('kitten', 'Orange Kitten', false)).toBe('This is a kitten. Can you say kitten?');
  });

  it('nonverbal, sound, spelling and placement prompts use "the" + lowercase label, or the bare proper name', () => {
    expect(nonverbalPrompt()).toBe('Can you tap the word that matches?');
    expect(touchToHearPrompt(kitten)).toBe('Touch the orange kitten to hear its sound.');
    expect(touchToHearPrompt(lily)).toBe('Touch Lily to hear its sound.');
    expect(hearAndFindPrompt()).toBe('Listen! Can you find what made that sound?');
    expect(wordBuildingPrompt('apple', apple)).toBe('Can you spell apple?');
    expect(wordBuildingPrompt('lily', lily)).toBe('Can you spell Lily?');
    expect(placementPrompt([ball], 'near', kitten)).toBe('Can you put the red ball near the orange kitten?');
    expect(placementPrompt([ball], 'near', lily)).toBe('Can you put the red ball near Lily?');
    expect(placementPrompt([ball, apple], 'in-front-of', { label: 'Basket', properName: false })).toBe(
      'Can you put the red ball and the green apple in front of the basket?',
    );
    expect(placementPrompt([ball], 'give-to', lily)).toBe('Can you give the red ball to Lily?');
    expect(placementPrompt([lily], 'near', kitten)).toBe('Can you put Lily near the orange kitten?');
  });
});

describe('cardWordOrder', () => {
  it('uses the 32-bit FNV-1a hash of the activity id as seed (known test vectors)', () => {
    expect(fnv1a32('')).toBe(0x811c9dc5);
    expect(fnv1a32('a')).toBe(0xe40c292c);
    expect(fnv1a32('foobar')).toBe(0xbf9cf968);
  });
  it('is a permutation, repeatable, and does not mutate its input', () => {
    const words = ['kitten', 'ball', 'apple'];
    const order = cardWordOrder('s1-a1', words);
    expect([...order].sort()).toEqual([...words].sort());
    expect(cardWordOrder('s1-a1', words)).toEqual(order);
    expect(words).toEqual(['kitten', 'ball', 'apple']);
  });
  it('handles empty and single-word lists', () => {
    expect(cardWordOrder('x', [])).toEqual([]);
    expect(cardWordOrder('x', ['only'])).toEqual(['only']);
  });
  it('is not the identity for every id (the shuffle depends on the seed)', () => {
    const words = ['a', 'b', 'c', 'd'];
    const orders = new Set(Array.from({ length: 40 }, (_, i) => cardWordOrder(`id-${i}`, words).join('')));
    expect(orders.size).toBeGreaterThan(1);
  });
});

describe('validator uses the template module for the recall leak check', () => {
  it('rejects an accepted answer that occurs in the prompt rendered by independentRecallPrompt', () => {
    const intent: any = makeCompilable(fc.sample(validIntentArb, { numRuns: 1, seed: 7 })[0]!);
    intent.sentences[0].activities.push({
      category: 'see-and-speak',
      entitySlug: 'ball',
      word: 'ball',
      acceptedAnswers: ['ball', 'what'],
      nonverbalAlternative: { mode: 'word-cards', distractorWords: ['apple'] },
      grounding: 'sentence',
    });
    const r = validateScenePlanIntent(intent, ANALYSIS);
    expect(r.ok).toBe(false);
  });
});
