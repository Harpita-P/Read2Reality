import {
  STORYBOOK_ANALYSIS_SCHEMA_VERSION,
  type AgentOutput,
  type SegmentedSentence,
  type StorybookAnalysis,
} from '@wonderpages/shared';

/**
 * Builds the final analysis. Sentence `text` and `sourceRange` come only from the Segmenter; the
 * agent contributes `entitySlugs` and `actions`. The output must already be validated, so the
 * sentence lists are aligned by index.
 */
export function assembleAnalysis(
  sentences: readonly SegmentedSentence[],
  output: AgentOutput,
): StorybookAnalysis {
  return {
    schemaVersion: STORYBOOK_ANALYSIS_SCHEMA_VERSION,
    sentences: sentences.map((seg, i) => {
      const agent = output.sentences[i]!;
      return {
        id: agent.id,
        index: agent.index,
        entitySlugs: agent.entitySlugs,
        actions: agent.actions,
        text: seg.text,
        sourceRange: seg.sourceRange,
      };
    }),
    entities: output.entities,
    vocabulary: output.vocabulary,
    warnings: output.warnings,
    ...(output.discoveries !== undefined ? { discoveries: output.discoveries } : {}),
  };
}
