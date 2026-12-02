// Bundles the Api_Server (services/backend/src/server/main.ts) into the gitignored .generation/bin/server.mjs.
import { build } from 'esbuild';
import { mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const entry = join(root, 'services/backend/src/server/main.ts');
export const outfile = join(root, '.generation/bin/server.mjs');

export async function buildServer() {
  mkdirSync(dirname(outfile), { recursive: true });
  await build({
    entryPoints: [entry],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node20',
    logLevel: 'warning',
    // Legacy octal escapes in this CJS package fail under esbuild's strict handling; load it from node_modules.
    external: ['qrcode-terminal', 'sharp'], // sharp is native: it must load from node_modules
    banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
    tsconfig: join(root, 'tsconfig.json'),
  });
  return outfile;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  buildServer().then(
    (f) => process.stderr.write(`built ${f}\n`),
    (e) => {
      process.stderr.write(`build failed: ${e?.message ?? e}\n`);
      process.exit(1);
    },
  );
}
