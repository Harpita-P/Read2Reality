// Fixtures for the Word Discovery tests: facts over the shared planner ANALYSIS (kitten, ball,
// lily, apple, basket, table). Generic nouns only; nothing here is book content.
import type { AnalysisDiscovery, DiscoveryFact, StorybookAnalysis } from '@wonderpages/shared';
import { ANALYSIS } from './scenePlanArbitrary';

export const fact = (text: string, name: string, extra: Partial<DiscoveryFact> = {}): DiscoveryFact => ({
  text,
  visualConcept: { name, description: `a small ${name}` },
  qualifier: false,
  source: 'supplemental',
  ...extra,
});

export const discovery = (entityRef: string, word: string, facts: DiscoveryFact[]): AnalysisDiscovery => ({ word, entityRef, facts });

export const FACTS: Record<string, AnalysisDiscovery> = {
  apple: discovery('apple', 'apple', [
    fact('Apples grow on trees in orchards', 'orchard tree'),
    fact('Many apples are red, green, or yellow', 'colorful apples', { qualifier: true }),
    fact('Seeds inside an apple can grow into new trees', 'apple seed'),
  ]),
  ball: discovery('ball', 'ball', [
    fact('Balls bounce because air pushes back', 'bouncing ball'),
    fact('Some rubber comes from tree sap', 'rubber tree', { qualifier: true }),
    fact('Round things roll easily downhill', 'rolling hill'),
  ]),
  kitten: discovery('kitten', 'kitten', [
    fact('Kittens sleep many hours each day', 'sleeping kitten', { qualifier: true }),
    fact('Whiskers help kittens feel nearby things', 'whiskers'),
    fact('Newborn kittens cannot see at first', 'tiny kitten'),
  ]),
  basket: discovery('basket', 'basket', [
    fact('Baskets can be woven from reeds or willow', 'woven reeds'),
    fact('People carry fruit and bread in baskets', 'fruit and bread'),
    fact('Some baskets are made from thin strips of wood', 'wood strips', { qualifier: true }),
  ]),
  table: discovery('table', 'table', [
    fact('Tables have flat tops to hold things', 'flat tabletop'),
    fact('Some tables fold up to save space', 'folding table', { qualifier: true }),
    fact('Families gather around a table to eat', 'family meal'),
  ]),
};

export const DISCOVERY_REFS = Object.keys(FACTS) as Array<keyof typeof FACTS>;

export const ANALYSIS_WITH_DISCOVERIES: StorybookAnalysis = { ...ANALYSIS, discoveries: DISCOVERY_REFS.map((r) => FACTS[r]!) };

export const CAVE_PROMPT = 'A small bright cave opening in a rocky hill, soft cartoon style';
