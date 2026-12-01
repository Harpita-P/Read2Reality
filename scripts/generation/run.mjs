// `npm run generation -- <command> ...`: builds the bundle when missing or older than its
// sources, then runs it with the forwarded arguments (stdio inherited, so MCP framing works).
import { spawn } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { buildGeneration, outfile, root } from './build.mjs';

function newestSource(dir) {
  let newest = 0;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name === 'node_modules' || e.name === '.tsc-out') continue;
      newest = Math.max(newest, newestSource(p));
    } else if (/\.tsx?$/.test(e.name)) newest = Math.max(newest, statSync(p).mtimeMs);
  }
  return newest;
}

const sources = ['services/backend/src', 'packages/shared/src', 'packages/generation-engine/src'].map((d) => join(root, d));
const stale = !existsSync(outfile) || Math.max(...sources.map(newestSource)) > statSync(outfile).mtimeMs;
if (stale) await buildGeneration();

const child = spawn(process.execPath, [outfile, ...process.argv.slice(2)], { stdio: 'inherit', cwd: process.cwd() });
child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
