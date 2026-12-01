// Turns a compiled ScenePlan into generation requirements with stable keys.
import { createHash } from 'node:crypto';
import type { RequirementInputs, ScenePlan } from '@wonderpages/shared';

export interface PlannedRequirement {
  key: string;
  hash: string;
  inputs: RequirementInputs;
}

export interface PlanRequirements {
  generated: PlannedRequirement[];
  /** Asset ids with a procedural source: built by the runtime, never sent to a provider. */
  procedural: string[];
  /** assetId/soundId -> key, so the manifest can be built from the plan. */
  keyById: Record<string, string>;
}

export function hashInputs(inputs: RequirementInputs): string {
  // The id is not part of the hash: identical prompts reuse one generated file.
  const material =
    inputs.kind === 'asset'
      ? { kind: 'asset', prompt: inputs.prompt, heightMeters: inputs.heightMeters }
      : { kind: 'sound', prompt: inputs.prompt, durationSeconds: inputs.durationSeconds };
  return createHash('sha256').update(JSON.stringify(material)).digest('hex').slice(0, 24);
}

export function requirementsFromPlan(bookId: string, plan: ScenePlan): PlanRequirements {
  const generated = new Map<string, PlannedRequirement>();
  const procedural: string[] = [];
  const keyById: Record<string, string> = {};
  const add = (id: string, inputs: RequirementInputs) => {
    const hash = hashInputs(inputs);
    const key = `${bookId}:${inputs.kind}:${hash}`;
    keyById[id] = key;
    if (!generated.has(key)) generated.set(key, { key, hash, inputs });
  };
  for (const a of plan.assetRequirements) {
    if (a.source.kind === 'procedural') procedural.push(a.assetId);
    else add(a.assetId, { kind: 'asset', assetId: a.assetId, prompt: a.source.prompt, heightMeters: a.heightMeters });
  }
  for (const s of plan.soundRequirements) {
    add(s.soundId, { kind: 'sound', soundId: s.soundId, prompt: s.prompt, durationSeconds: s.durationSeconds });
  }
  return { generated: [...generated.values()], procedural, keyById };
}
