// Turns a compiled ScenePlan into generation requirements with stable keys.
import { createHash } from 'node:crypto';
import type { RequirementInputs, ScenePlan } from '@wonderpages/shared';

export interface PlannedRequirement {
  key: string;
  hash: string;
  inputs: RequirementInputs;
  /** `discovery` for a Word Discovery visual; `greeting` or `fallback` for a character line. */
  role?: 'discovery' | 'greeting' | 'fallback';
}

export interface PlanRequirements {
  generated: PlannedRequirement[];
  /** Asset ids with a procedural source: built by the runtime, never sent to a provider. */
  procedural: string[];
  /** Procedural discovery entity ids (kept apart so story output is unchanged). */
  discoveryProcedural: string[];
  /** assetId/soundId -> key, so the manifest can be built from the plan. */
  keyById: Record<string, string>;
}

/** `sha256(text + voiceId + modelId + settings)`, plus the output format (it changes the file). */
export function narrationHash(i: Pick<Extract<RequirementInputs, { kind: 'narration' }>, 'text' | 'voiceId' | 'modelId' | 'outputFormat' | 'settings'>): string {
  const material = [i.text, i.voiceId, i.modelId, i.outputFormat, JSON.stringify(i.settings ?? null)].join('\u0000');
  return createHash('sha256').update(material).digest('hex').slice(0, 24);
}
/** assetId, soundId or sentenceId. */
export const requirementId = (i: RequirementInputs): string => (i.kind === 'asset' ? i.assetId : i.kind === 'sound' ? i.soundId : i.sentenceId);
export function hashInputs(inputs: RequirementInputs): string {
  // The id is not part of the hash: identical prompts reuse one generated file.
  const material =
    inputs.kind === 'asset'
      ? { kind: 'asset', prompt: inputs.prompt, heightMeters: inputs.heightMeters }
      : inputs.kind === 'sound'
        ? { kind: 'sound', prompt: inputs.prompt, durationSeconds: inputs.durationSeconds }
        : { kind: 'narration' };
  if (inputs.kind === 'narration') return narrationHash(inputs);
  return createHash('sha256').update(JSON.stringify(material)).digest('hex').slice(0, 24);
}

export function requirementsFromPlan(bookId: string, plan: ScenePlan): PlanRequirements {
  const generated = new Map<string, PlannedRequirement>();
  const procedural: string[] = [];
  const discoveryProcedural: string[] = [];
  const keyById: Record<string, string> = {};
  const add = (id: string, inputs: RequirementInputs, role?: 'discovery') => {
    const hash = hashInputs(inputs);
    const key = `${bookId}:${inputs.kind}:${hash}`;
    keyById[id] = key;
    if (!generated.has(key)) generated.set(key, { key, hash, inputs, ...(role ? { role } : {}) });
  };
  for (const a of plan.assetRequirements) {
    if (a.source.kind === 'procedural') procedural.push(a.assetId);
    else add(a.assetId, { kind: 'asset', assetId: a.assetId, prompt: a.source.prompt, heightMeters: a.heightMeters });
  }
  for (const s of plan.soundRequirements) {
    add(s.soundId, { kind: 'sound', soundId: s.soundId, prompt: s.prompt, durationSeconds: s.durationSeconds });
  }
  // Discovery visuals come after all story requirements, so a visual identical to a story asset (or
  // to another discovery visual) resolves to the existing key and adds no requirement. The plan has
  // no discovery sounds yet; only assets are derived.
  for (const d of plan.discoveryEntities ?? []) {
    if (d.source.kind === 'procedural') discoveryProcedural.push(d.assetId);
    else add(d.assetId, { kind: 'asset', assetId: d.assetId, prompt: d.source.prompt, heightMeters: d.heightMeters }, 'discovery');
  }
  return { generated: [...generated.values()], procedural, discoveryProcedural, keyById };
}
