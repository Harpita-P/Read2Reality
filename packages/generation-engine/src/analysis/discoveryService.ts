import {
  DISCOVERY_ANALYSIS_SCHEMA_VERSION,
  type AnalysisDiscovery,
  type AnalysisError,
  type AnalysisMetrics,
  type StorybookAnalysis,
  type ValidationIssue,
} from '@wonderpages/shared';
import { runAgentForJson, type AgentRunOptions } from './agentRun';
import { issuesToError, makeError } from './errors';
import { validateDiscoveries } from './discoveryValidator';
import { buildDiscoveryPrompt } from './prompt';
import { segmentStory } from './segmenter';

export type AnalyzeDiscoveriesOptions = AgentRunOptions & { preferredEntities?: readonly string[] };

export type AnalyzeDiscoveriesResult =
  | { ok: true; discoveries: AnalysisDiscovery[]; metrics: AnalysisMetrics }
  | { ok: false; error: AnalysisError; metrics: AnalysisMetrics };

/**
 * Validates a discovery-mode agent response against a stored analysis: exactly
 * `{ schemaVersion, discoveries }`, with every discovery passing the deterministic screen.
 */
export function validateDiscoveryOutput(
  raw: unknown,
  analysis: StorybookAnalysis,
): { ok: true; discoveries: AnalysisDiscovery[] } | { ok: false; issues: ValidationIssue[] } {
  const issues: ValidationIssue[] = [];
  const isObj = typeof raw === 'object' && raw !== null && !Array.isArray(raw);
  if (!isObj) return { ok: false, issues: [{ path: '$', code: 'INVALID_TYPE', message: 'Output must be a JSON object.' }] };
  const o = raw as Record<string, unknown>;
  if (o.schemaVersion !== DISCOVERY_ANALYSIS_SCHEMA_VERSION) {
    issues.push({ path: 'schemaVersion', code: 'SCHEMA_VERSION_MISMATCH', message: `Expected "${DISCOVERY_ANALYSIS_SCHEMA_VERSION}".` });
  }
  for (const k of Object.keys(o)) {
    if (k !== 'schemaVersion' && k !== 'discoveries') issues.push({ path: k.slice(0, 40), code: 'UNKNOWN_FIELD', message: 'Unknown field.' });
  }
  if (!('discoveries' in o)) issues.push({ path: 'discoveries', code: 'MISSING_FIELD', message: 'Missing required field "discoveries".' });
  const value =
    'discoveries' in o
      ? validateDiscoveries(
          o.discoveries,
          'discoveries',
          {
            entities: analysis.entities.map((e) => ({ slug: e.slug, label: e.label, kind: e.kind })),
            sentences: analysis.sentences.map((s) => ({ id: s.id, text: s.text })),
          },
          issues,
        )
      : undefined;
  return issues.length === 0 && value ? { ok: true, discoveries: value } : { ok: false, issues };
}

/**
 * Discovery mode: given the story text and its stored analysis, asks `storybook-analyst` for
 * discoveries only. The stored analysis is not changed; the caller stores `discoveries` on it.
 * Resolves for every specified failure.
 *
 * Facts are model-generated and not externally verified; validation screens form and phrasing only.
 */
export async function analyzeDiscoveries(
  source: string,
  analysis: StorybookAnalysis,
  options: AnalyzeDiscoveriesOptions = {},
): Promise<AnalyzeDiscoveriesResult> {
  const t0 = performance.now();
  const metrics: AnalysisMetrics = {
    durationMs: 0,
    inputChars: source.length,
    sentenceCount: analysis.sentences.length,
    entityCount: analysis.entities.length,
    vocabularyCount: analysis.vocabulary.length,
    attempts: 0,
  };
  const fail = (error: AnalysisError): AnalyzeDiscoveriesResult => ({
    ok: false,
    error,
    metrics: { ...metrics, durationMs: Math.max(0, performance.now() - t0) },
  });

  // The stored analysis must describe this text, so facts are checked against the right sentences.
  const segmented = segmentStory(source);
  const matches =
    segmented.length === analysis.sentences.length && segmented.every((s, i) => s.id === analysis.sentences[i]!.id && s.text === analysis.sentences[i]!.text);
  if (!matches) {
    return fail(makeError('SEGMENTATION_MISMATCH', 'The story text does not match the stored analysis.', { segmented: segmented.length, analysed: analysis.sentences.length }));
  }

  const ran = await runAgentForJson(buildDiscoveryPrompt(analysis, { ...(options.creativeDirection ? { creativeDirection: options.creativeDirection } : {}), ...(options.preferredEntities ? { preferredEntities: options.preferredEntities } : {}) }), 'storybook-analyst', options, metrics);
  if (!ran.ok) return fail(ran.error);
  const validated = validateDiscoveryOutput(ran.value, analysis);
  if (!validated.ok) return fail(issuesToError(validated.issues));
  return { ok: true, discoveries: validated.discoveries, metrics: { ...metrics, durationMs: Math.max(0, performance.now() - t0) } };
}
