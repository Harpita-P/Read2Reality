/* eslint-disable @typescript-eslint/no-explicit-any */
// Turns a valid ScenePlanIntent (see scenePlanArbitrary) into one the Compiler accepts, without
// touching anything the compiler properties care about (activities, prompts, assets, sounds):
//  - heights are capped at 0.1 m and elevations at 0.2 m, so every ungated and gated relation
//    resolves inside the default reach box (validity of under/below only gets easier);
//  - placement overrides are removed and every entity gets its own anchor, so there is no overlap;
//  - sound-association activities that would give an entity both grab and poke are dropped.
import fc from 'fast-check';
import type { ScenePlanIntent, StageAnchorName } from '@wonderpages/shared';
import { deriveInteractionTypes } from '../../src/planning/interaction';
import { ENTITY_SLUGS, validIntentArb } from './scenePlanArbitrary';

const ANCHORS: StageAnchorName[] = ['left', 'center', 'right', 'front-left', 'front-center', 'front-right'];

export function makeCompilable(source: ScenePlanIntent, shift = 0): any {
  const intent: any = structuredClone(source);
  for (const a of intent.entityAffordances) {
    a.heightMeters = Math.min(a.heightMeters, 0.1);
    if (a.elevationMeters !== undefined) a.elevationMeters = Math.min(a.elevationMeters, 0.2);
  }
  for (const asset of intent.assets) asset.heightMeters = Math.min(asset.heightMeters, 0.1);
  ENTITY_SLUGS.forEach((slug, i) => {
    intent.defaultPlacements[slug] = { kind: 'anchor', anchor: ANCHORS[(i + shift) % ANCHORS.length] };
  });
  for (const s of intent.sentences) {
    delete s.placementOverrides;
    for (;;) {
      const r = deriveInteractionTypes(s);
      if (r.ok) break;
      const bad = new Set(r.conflicts.map((c) => c.entitySlug));
      s.activities = s.activities.filter((a: any) => !(a.category === 'sound-association' && bad.has(a.entitySlug)));
    }
  }
  return intent;
}

export const compilableIntentArb: fc.Arbitrary<any> = fc
  .tuple(validIntentArb, fc.nat({ max: 5 }))
  .map(([intent, shift]) => makeCompilable(intent, shift));
