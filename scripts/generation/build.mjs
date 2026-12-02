// Bundles the generation CLI (services/backend/src/generation/cli.ts) into the gitignored
// .generation/bin/generation.mjs, so Crew agents can launch the stdio MCP server with plain `node`.
import { build } from 'esbuild';
import { mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const entry = join(root, 'services/backend/src/generation/cli.ts');
export const outfile = join(root, '.generation/bin/generation.mjs');

export async function buildGeneration() {
  mkdirSync(dirname(outfile), { recursive: true });
  await build({
    entryPoints: [entry],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node20',
    logLevel: 'warning',
    // sharp is native (prebuilt platform binaries); it must load from node_modules, not the bundle.
    external: ['sharp'],
    // Some bundled dependencies still call require().
    banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
    tsconfig: join(root, 'tsconfig.json'),
  });
  return outfile;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  buildGeneration().then(
    (f) => process.stderr.write(`built ${f}\n`),
    (e) => {
      process.stderr.write(`build failed: ${e?.message ?? e}\n`);
      process.exit(1);
    },
  );
}
