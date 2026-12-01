#!/usr/bin/env node
// Launches the official Meshy MCP server (@meshy-ai/meshy-mcp-server, pinned in
// the root package.json) over stdio for Kiro (.kiro/settings/mcp.json).
//
// Why a launcher: Kiro only expands ${VAR} from its own process environment, and
// the key lives in the workspace's gitignored .env. This script reads ONLY
// MESHY_API_KEY from that file and passes it to the server.
//
// Rules: never write to stdout (it carries MCP JSON-RPC); never print the key.
// The server runs with cwd .meshy/ (gitignored) so its own dotenv.config() finds
// no .env and downloads land in .meshy/meshy_output/, not in the repo tree.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const fail = (msg) => {
  process.stderr.write(`[meshy-mcp launcher] ${msg}\n`);
  process.exit(1);
};

/** Value of one key from a dotenv-style file, or undefined. Supports `export`, quotes and inline comments. */
function readEnvValue(file, key) {
  if (!existsSync(file)) return undefined;
  for (const raw of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = raw.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!m || m[1] !== key) continue;
    let v = m[2].trim();
    const q = v[0];
    if ((q === '"' || q === "'") && v.lastIndexOf(q) > 0) v = v.slice(1, v.lastIndexOf(q));
    else v = v.replace(/\s+#.*$/, '').trim();
    return v;
  }
  return undefined;
}

// An already-exported MESHY_API_KEY wins (e.g. CI); otherwise read the workspace .env.
const apiKey = process.env.MESHY_API_KEY || readEnvValue(join(root, '.env'), 'MESHY_API_KEY');
if (!apiKey) fail(`MESHY_API_KEY is not set and was not found in ${join(root, '.env')}`);

let entry;
try {
  const require = createRequire(join(root, 'package.json'));
  const pkgDir = dirname(require.resolve('@meshy-ai/meshy-mcp-server/package.json'));
  const pkg = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8'));
  entry = join(pkgDir, typeof pkg.bin === 'string' ? pkg.bin : pkg.bin['meshy-mcp-server']);
} catch {
  fail('@meshy-ai/meshy-mcp-server is not installed. Run `npm install` in the workspace root.');
}

const workDir = join(root, '.meshy');
mkdirSync(workDir, { recursive: true });

// Minimal environment: what Node and the OS need, plus the key and stdio mode.
const env = { MESHY_API_KEY: apiKey, TRANSPORT: 'stdio' };
for (const k of ['PATH', 'HOME', 'USERPROFILE', 'SystemRoot', 'TMPDIR', 'TEMP', 'TMP', 'LANG', 'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY']) {
  if (process.env[k] !== undefined) env[k] = process.env[k];
}

const child = spawn(process.execPath, [entry], { cwd: workDir, env, stdio: 'inherit', shell: false });
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(sig, () => {
    if (!child.killed) child.kill(sig);
  });
}
child.on('error', (err) => fail(`could not start the Meshy MCP server: ${err.code ?? 'error'}`));
child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
