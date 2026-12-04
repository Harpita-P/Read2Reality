// `npm run stack`: starts the Read2Reality API, the companion dev server (5174) and the xr-runtime dev
// server (5173) with prefixed, coloured logs and one startup summary. Ctrl-C stops all three.
// No dependencies. Never kills a process it did not start.
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createConnection } from 'node:net';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const API_PORT = Number(process.env.API_PORT ?? 8787);
const color = process.stdout.isTTY || process.env.FORCE_COLOR;
const paint = (code, s) => (color ? `\x1b[${code}m${s}\x1b[0m` : s);
const bold = (s) => paint('1', s);
const dim = (s) => paint('2', s);

const services = [
  { name: 'api', code: '36', port: API_PORT, cmd: process.execPath, args: [join(root, 'scripts/api/run.mjs')], isApi: true },
  { name: 'companion', code: '35', port: 5174, cmd: 'npm', args: ['--workspace=apps/companion', 'run', 'dev'] },
  { name: 'runtime', code: '33', port: 5173, cmd: 'npm', args: ['--workspace=apps/xr-runtime', 'run', 'dev'] },
];

// ---- port preflight ----
function holders(port) {
  try {
    const out = execFileSync('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-Fp'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    return [...new Set(out.split('\n').filter((l) => l.startsWith('p')).map((l) => Number(l.slice(1))))];
  } catch {
    return [];
  }
}
function describe(pid) {
  let command = '';
  let cwd = '';
  try {
    command = execFileSync('ps', ['-p', String(pid), '-o', 'command='], { encoding: 'utf8' }).trim();
    cwd = execFileSync('lsof', ['-a', '-p', String(pid), '-d', 'cwd', '-Fn'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
      .split('\n').find((l) => l.startsWith('n'))?.slice(1) ?? '';
  } catch { /* process gone or not inspectable */ }
  const ours = (cwd === root || cwd.startsWith(root + '/') || command.includes(root)) && /node|vite/.test(command);
  return { pid, command, cwd, ours };
}
let blocked = false;
for (const s of services) {
  for (const pid of holders(s.port)) {
    const d = describe(pid);
    blocked = true;
    process.stderr.write(
      `Port ${s.port} (${s.name}) is already in use by pid ${pid}${d.ours ? ' (a Read2Reality process, probably an earlier run)' : ' (NOT a Read2Reality process)'}:\n  ${d.command.slice(0, 160) || 'unknown command'}\n` +
        `  The stack will not stop it. ${d.ours ? `Stop it yourself (kill ${pid}) and run again.` : 'Free the port or stop that program, then run again.'}\n`,
    );
  }
}
if (blocked) process.exit(1);

// ---- start ----
const children = [];
let stopping = false;
let qrBlock = '';
const pad = Math.max(...services.map((s) => s.name.length));
const tag = (s) => paint(s.code, `[${s.name.padEnd(pad)}]`);
function pipeLines(s, stream, target) {
  let buf = '';
  stream.on('data', (d) => {
    buf += d.toString();
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).replace(/\r$/, '');
      buf = buf.slice(i + 1);
      if (s.isApi && s.swallow) {
        // The API banner (QR block, token, companion URL) is shown once in the summary, not line by line.
        if (/^Keep the token private/.test(line)) s.swallow = false;
        else if (s.capture) qrBlock += line + '\n';
        else if (/^Scan this QR/.test(line)) s.capture = true;
        continue;
      }
      if (s.isApi && /^Read2Reality API listening/.test(line)) {
        s.swallow = true;
        target.write(`${tag(s)} ${line}\n`);
        continue;
      }
      if (line.trim()) target.write(`${tag(s)} ${line}\n`);
    }
  });
}
for (const s of services) {
  const child = spawn(s.cmd, s.args, { cwd: root, detached: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...(color ? { FORCE_COLOR: '1' } : {}), WONDERPAGES_ROOT: root } });
  s.child = child;
  children.push(child);
  pipeLines(s, child.stdout, process.stdout);
  pipeLines(s, child.stderr, process.stderr);
  child.on('exit', (code, signal) => {
    s.exited = true;
    if (!stopping) {
      process.stderr.write(`${tag(s)} exited (${signal ?? code}). Stopping the rest.\n`);
      stop(1);
    }
  });
}

// ---- shutdown: each child leads its own process group, so one signal reaches npm, vite and node ----
function signalAll(sig) {
  for (const c of children) {
    if (!c.pid) continue;
    try { process.kill(-c.pid, sig); } catch { /* already gone */ }
  }
}
function stop(code) {
  if (stopping) return;
  stopping = true;
  process.stdout.write(`\n${dim('Stopping API, companion and runtime...')}\n`);
  signalAll('SIGTERM');
  const deadline = Date.now() + 5000;
  const timer = setInterval(() => {
    const alive = services.some((s) => !s.exited);
    if (!alive) { clearInterval(timer); process.exit(code); }
    if (Date.now() > deadline) { signalAll('SIGKILL'); clearInterval(timer); process.exit(code); }
  }, 100);
}
process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));

// ---- summary ----
const tcpUp = (port) => new Promise((ok) => { const c = createConnection({ port, host: '127.0.0.1' }, () => { c.destroy(); ok(true); }); c.on('error', () => ok(false)); });
async function waitFor(fn, ms = 90000) {
  const end = Date.now() + ms;
  while (Date.now() < end && !stopping) {
    try { const v = await fn(); if (v) return v; } catch { /* retry */ }
    await new Promise((r) => setTimeout(r, 400));
  }
  return undefined;
}
const getJson = async (path) => { const r = await fetch(`http://127.0.0.1:${API_PORT}${path}`); if (!r.ok) throw new Error(String(r.status)); return r.json(); };

/** Compares the rendered overlay with the installed conductor. Read-only; returns a message or undefined when current. */
function conductorStatus() {
  const file = join(homedir(), '.kiro', 'agents', 'wonderpages-conductor.json');
  if (!existsSync(file)) return 'The conductor agent is not installed.';
  try {
    const installed = JSON.parse(readFileSync(file, 'utf8'));
    const overlay = JSON.parse(
      readFileSync(join(root, 'services/backend/crew-agents/wonderpages-conductor.overlay.json'), 'utf8')
        .replaceAll('${NODE}', process.execPath).replaceAll('${ROOT}', root).replaceAll('${GENERATION_BIN}', join(root, '.generation/bin/generation.mjs')),
    );
    const missing = [
      ...overlay.tools.filter((t) => !installed.tools?.includes(t)).map((t) => `tool ${t}`),
      ...overlay.allowedTools.filter((t) => !installed.allowedTools?.includes(t)).map((t) => `allowed ${t}`),
      ...overlay.permissions.rules.filter((r) => !installed.permissions?.rules?.some((x) => JSON.stringify(x) === JSON.stringify(r))).map((r) => `permission ${r.effect} ${r.match[0]}...`),
      ...Object.entries(overlay.mcpServers).filter(([k, v]) => JSON.stringify(installed.mcpServers?.[k]) !== JSON.stringify(v)).map(([k]) => `mcp ${k}`),
    ];
    return missing.length ? `The installed conductor is stale (${missing.length} difference${missing.length > 1 ? 's' : ''}, e.g. ${missing[0]}).` : undefined;
  } catch (e) {
    return `Could not compare the installed conductor (${e instanceof Error ? e.message : e}).`;
  }
}

(async () => {
  const pairing = await waitFor(() => {
    const f = join(root, '.generation/_api/pairing.json');
    return existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : undefined;
  });
  const health = pairing ? await waitFor(() => getJson('/api/health'), 10000) : undefined;
  const info = health ? await getJson('/api/quest/info').catch(() => undefined) : undefined;
  const up = await Promise.all([5174, 5173].map((p) => waitFor(() => tcpUp(p), 60000)));
  if (stopping) return;
  const stale = conductorStatus();
  const keyNames = { gemini: 'GEMINI_API_KEY', meshy: 'MESHY', elevenlabs: 'ELEVENLABS' };
  const providers = health?.providers ?? {};
  const keyLine = Object.keys(providers).length
    ? Object.entries(providers).map(([k, v]) => `${keyNames[k] ?? k.toUpperCase()}: ${v ? 'configured' : 'missing'}`).join('   ')
    : 'unavailable (API did not answer /api/health)';
  const lines = [
    '',
    bold('Read2Reality dev stack'),
    `${bold('Phone')}    ${pairing ? pairing.pairUrl : 'API not ready'}`,
    pairing ? `         ${dim('(QR below; the token is private)')}` : '',
    `${bold('Quest')}    adb reverse tcp:5173 tcp:5173`,
    `         ${info?.lobbyUrlViaAdb ?? 'https://localhost:5173/?lobby=1'}`,
    `${bold('Keys')}     ${keyLine}`,
    `${bold('Servers')}  api ${health ? 'up' : 'NOT UP'} · companion ${up[0] ? 'up' : 'NOT UP'} · runtime ${up[1] ? 'up' : 'NOT UP'}`,
    stale ? `${bold('Reminder')} ${stale}\n         Run once: npm run generation -- install-agents` : `${bold('Conductor')} installed agent is current (install-agents not needed).`,
    '',
    dim('Ctrl-C stops everything.'),
    '',
  ].filter((l) => l !== '');
  process.stdout.write(lines.join('\n') + '\n');
  if (qrBlock) process.stdout.write(`${bold('Pairing QR')}\n${qrBlock}\n`);
})();
