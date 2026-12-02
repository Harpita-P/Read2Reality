// The person-owned run configuration: budgets and explicit paid-call approvals.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { GenerationRunConfig } from '@wonderpages/shared';
import { GenerationError, type Paths } from './paths';

export function defaultRunConfig(bookId: string): GenerationRunConfig {
  return {
    bookId,
    budget: { maxMeshyCredits: 0, maxSounds: 0, maxAttemptsPerRequirement: 2, maxConcurrency: 2 },
    approvals: { meshy: false, elevenlabs: false },
    meshy: { aiModel: 'meshy-6', estimatedPreviewCredits: 20, estimatedRefineCredits: 10 },
  };
}

export function readRunConfig(paths: Paths, bookId: string): GenerationRunConfig {
  if (!existsSync(paths.runConfig)) return defaultRunConfig(bookId);
  const c = JSON.parse(readFileSync(paths.runConfig, 'utf8')) as GenerationRunConfig;
  if (c.bookId !== bookId) throw new GenerationError('RUN_CONFIG_INVALID', 'run.json belongs to another book.');
  const b = c.budget;
  const finite = (n: unknown) => typeof n === 'number' && Number.isFinite(n) && n >= 0;
  if (!finite(b.maxMeshyCredits) || !finite(b.maxSounds) || !(b.maxAttemptsPerRequirement >= 1) || ![1, 2].includes(b.maxConcurrency)) {
    throw new GenerationError('RUN_CONFIG_INVALID', 'run.json has an invalid budget.');
  }
  if (b.maxNarrationCharacters !== undefined && !finite(b.maxNarrationCharacters)) {
    throw new GenerationError('RUN_CONFIG_INVALID', 'run.json maxNarrationCharacters must be a non-negative number.');
  }
  if (b.maxKiroCredits !== undefined && !(finite(b.maxKiroCredits) && b.maxKiroCredits > 0)) {
    throw new GenerationError('RUN_CONFIG_INVALID', 'run.json maxKiroCredits must be a positive number.');
  }
  return c;
}

export function writeRunConfig(paths: Paths, config: GenerationRunConfig): void {
  mkdirSync(dirname(paths.runConfig), { recursive: true });
  writeFileSync(paths.runConfig, JSON.stringify(config, null, 2) + '\n');
}
