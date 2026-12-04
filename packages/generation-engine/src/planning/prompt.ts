import type { StorybookAnalysis } from '@wonderpages/shared';
import { creativeDirectionBlock } from '../analysis/prompt';

/**
 * Builds the scene-architect prompt: the validated analysis as JSON inside a
 * `<story_analysis>` block, with `<`, `>`, `&` escaped (as in analysis/prompt.ts) so story
 * text can never close the block. Only fields the planner needs are sent.
 */
export function buildScenePlanPrompt(analysis: StorybookAnalysis, creativeDirection?: string): string {
  const data = {
    sentences: analysis.sentences.map((s) => ({
      id: s.id,
      text: s.text,
      entitySlugs: s.entitySlugs,
      actions: s.actions,
    })),
    entities: analysis.entities.map((e) => ({
      slug: e.slug,
      label: e.label,
      kind: e.kind,
      visualDescription: e.visualDescription,
      sentenceIds: e.sentenceIds,
      ...(e.appearance ? { appearance: e.appearance } : {}),
    })),
    vocabulary: analysis.vocabulary,
  };
  const json = JSON.stringify(data).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026');
    const block = `<story_analysis>\n${json}\n</story_analysis>`;
  const direction = creativeDirectionBlock(creativeDirection);
  return direction ? `${block}\n${direction}` : block;
}
