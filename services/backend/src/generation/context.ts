import type { MeshyProvider } from './providers';
import { elevenLabsNarrationProvider, elevenLabsProvider } from './elevenLabs';
import { Ledger } from './ledger';
import { connectMeshy } from './meshyMcp';
import { bookPaths } from './paths';
import { readRunConfig } from './runConfig';
import type { StepContext } from './steps';

/** A step context with real providers, connected lazily (no provider process unless needed). */
export function createContext(root: string, bookId: string): StepContext & { close(): Promise<void> } {
  const paths = bookPaths(root, bookId);
  let meshy: Promise<MeshyProvider> | undefined;
  return {
    paths,
    ledger: new Ledger(paths.ledger, paths.lock, bookId),
    config: readRunConfig(paths, bookId),
    meshy: () => (meshy ??= connectMeshy(paths.root)),
    sound: () => elevenLabsProvider(paths.root),
    narration: () => elevenLabsNarrationProvider(paths.root),
    async close() {
      if (meshy) await (await meshy).close().catch(() => undefined);
    },
  };
}
