// `npm run api`: builds the Api_Server (and the generation CLI its jobs run) when missing or stale,
// replaces a previous instance of this server that still holds the port, then starts it.
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { buildGeneration, outfile as genOut } from '../generation/build.mjs';
import { buildServer, outfile, root } from './build.mjs';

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
const sources = ['services/backend/src', 'packages/shared/src', 'packages/generation-engine/src', 'packages/xr-behaviors/src'].map((d) => join(root, d));
const newest = Math.max(...sources.map(newestSource));
const stale = (file) => !existsSync(file) || newest > statSync(file).mtimeMs;
if (stale(outfile)) await buildServer();
if (stale(genOut)) await buildGeneration();

// Replace our own previous instance (identified by the pid file AND its command line); never kill anything else.
const port = Number(process.env.API_PORT ?? 8787);
const pidFile = join(root, '.generation', '_api', 'server.pid');
if (existsSync(pidFile)) {
  const pid = Number(readFileSync(pidFile, 'utf8').trim());
  let cmd = '';
  try {
    cmd = execFileSync('ps', ['-p', String(pid), '-o', 'command='], { encoding: 'utf8' });
  } catch {
    /* not running */
  }
  if (cmd.includes('server.mjs')) {
    process.stderr.write(`Stopping the previous Read2Reality API (pid ${pid}) so the new build can bind port ${port}...\n`);
    process.kill(pid, 'SIGTERM');
    for (let i = 0; i < 50; i++) {
      try {
        process.kill(pid, 0);
      } catch {
        break;
      }
      await new Promise((r) => setTimeout(r, 100));
    }
  }
}

const child = spawn(process.execPath, [outfile], { stdio: 'inherit', cwd: root, env: { ...process.env, WONDERPAGES_ROOT: root } });
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => child.kill(sig));
child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
