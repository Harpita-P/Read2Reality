import { DISCOVERY_CONFIG as C, type SegmentedSentence, type StorybookAnalysis } from '@wonderpages/shared';

const escapeJson = (json: string): string =>
  json.replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026');

/** The Discovery_Limit and phrasing rules as data, read from the single `DISCOVERY_CONFIG`. */
export function discoveryConfigBlock(): string {
  const json = JSON.stringify({
    maxDiscoveries: C.maxPerPage,
    factsPerDiscovery: C.factsPerDiscovery,
    maxFactWords: C.maxFactWords,
    hedgeWords: C.hedgeWords,
    absoluteWords: C.absoluteWords,
    bannedTerms: C.bannedTerms,
  });
  return `<discovery_config>\n${escapeJson(json)}\n</discovery_config>`;
}

/**
 * Builds the single-string agent prompt. Sentences are embedded as JSON records
 * `{id, index, text}` with `<`, `>`, `&` escaped as JSON unicode escapes, so the literal
 * `</story_text>` can only appear as the closing tag. With `discoveries: true` a
 * `<discovery_config>` block asks the agent to also return optional `discoveries`.
 */
export function buildPrompt(
  sentences: readonly SegmentedSentence[],
  options: { discoveries?: boolean } = {},
): string {
  const records = sentences.map((s) => ({ id: s.id, index: s.index, text: s.text }));
  const base = `<story_text>\n${escapeJson(JSON.stringify(records))}\n</story_text>`;
  return options.discoveries === true ? `${base}\n${discoveryConfigBlock()}` : base;
}

/**
 * Discovery-mode prompt: the story text, the stored analysis entities and vocabulary, and the
 * discovery config. The agent returns only `discoveries`.
 */
export function buildDiscoveryPrompt(analysis: StorybookAnalysis): string {
  const story = analysis.sentences.map((s) => ({ id: s.id, index: s.index, text: s.text }));
  const known = {
    entities: analysis.entities.map((e) => ({
      slug: e.slug,
      label: e.label,
      kind: e.kind,
      visualDescription: e.visualDescription,
      sentenceIds: e.sentenceIds,
    })),
    vocabulary: analysis.vocabulary.map((v) => ({ word: v.word, entitySlugs: v.entitySlugs })),
  };
  return [
    '<mode>discoveries</mode>',
    `<story_text>\n${escapeJson(JSON.stringify(story))}\n</story_text>`,
    `<story_analysis>\n${escapeJson(JSON.stringify(known))}\n</story_analysis>`,
    discoveryConfigBlock(),
  ].join('\n');
}
