import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { analyzeStory } from '../../src/analysis/service';
import { segmentStory } from '../../src/analysis/segmenter';
import { waitForNoChildHandles } from '../support/childHandles';

// Opt-in live smoke test: makes exactly ONE real `kiro-cli` inference (consumes credits).
// Run with: WONDERPAGES_LIVE_CLI=1 npx vitest run packages/generation-engine/test/live
const live = process.env.WONDERPAGES_LIVE_CLI === '1';
const WORKSPACE_ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const SOURCE =
  'Lily opens a bright red box. A small orange cat jumps out of the box. Lily smiles and touches the cat.';
const KEBAB = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

describe.skipIf(!live)('storybook-analyst (live CLI)', () => {
  it.skipIf(!live)(
    'analyzes a three-sentence story end to end',
    { retry: 0, timeout: 150_000 },
    async () => {
      const expected = segmentStory(SOURCE);
      const result = await analyzeStory(SOURCE, {
        cwd: WORKSPACE_ROOT,
        timeoutMs: 120_000,
        retryOnTimeout: false,
      });
      console.info('[LIVE] ' + JSON.stringify(result, null, 2));

      // Cleanup check: the runner exposes no pid, so inspect the worker's active resources.
      // Node lists the handle until the loop turns after 'close', so poll instead of reading once.
      const settle = await waitForNoChildHandles(1000);
      console.info('[LIVE] cleanup check: ' + JSON.stringify(settle));

      expect(result.ok).toBe(true);
      if (!result.ok) return;

      expect(result.analysis.sentences.map((s) => s.id)).toEqual(['s1', 's2', 's3']);
      expect(result.analysis.sentences.map((s) => s.text)).toEqual(expected.map((s) => s.text));
      expect(result.analysis.sentences[1]?.text).toContain('out of the box');
      for (const e of result.analysis.entities) expect(e.slug).toMatch(KEBAB);
      expect(result.metrics.attempts).toBe(1);
      expect(result.metrics.turnDurationMs).toBeGreaterThan(0);
      expect(result.metrics.credits).toBeGreaterThan(0);
      expect(settle.final).toBe(0);
    },
  );
});
