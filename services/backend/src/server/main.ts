// Api_Server entry, bundled to .generation/bin/server.mjs by scripts/api/build.mjs and started by `npm run api`.
import { chmodSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import qrcode from 'qrcode-terminal';
import { createApiServer } from './app';
import { COMPANION_PORT, lanAddresses, newToken } from './security';

const root = resolve(process.env.WONDERPAGES_ROOT ?? resolve(dirname(fileURLToPath(import.meta.url)), '..', '..'));
const port = Number(process.env.API_PORT ?? 8787);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  process.stderr.write('API_PORT must be a port number.\n');
  process.exit(2);
}

const token = newToken(32); // 256 bits, kept in memory; pairing.json is a convenience copy for the dev servers
const api = createApiServer({ root, port, token });
const stateDir = join(root, '.generation', '_api');
const pairingFile = join(stateDir, 'pairing.json');
const pidFile = join(stateDir, 'server.pid');

let owning = false; // only the instance that bound the port may remove the shared state files
function cleanup(): void {
  if (!owning) return;
  rmSync(pairingFile, { force: true });
  rmSync(pidFile, { force: true });
}

api.server.on('error', (err: NodeJS.ErrnoException) => {
  if (err.code === 'EADDRINUSE') {
    process.stderr.write(`Port ${port} on 127.0.0.1 is already in use by another process. Stop it or set API_PORT to a free port.\n`);
    process.exit(1);
  }
  throw err;
});

api.server.listen(port, '127.0.0.1', () => {
  owning = true;
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  const lan = lanAddresses()[0] ?? '127.0.0.1';
  const companionUrl = `https://${lan}:${COMPANION_PORT}/`;
  const pairUrl = `${companionUrl}?pair=${token}`;
  writeFileSync(pairingFile, JSON.stringify({ token, companionUrl, pairUrl, port, createdAt: new Date().toISOString() }, null, 2), { mode: 0o600 });
  chmodSync(pairingFile, 0o600);
  writeFileSync(pidFile, String(process.pid), { mode: 0o600 });
  const re = api.deps.jobs.reattach();
  api.deps.hub.resume();
  qrcode.generate(pairUrl, { small: true }, (ascii) => {
    process.stdout.write(
      [
        '',
        `Read2Reality API listening on http://127.0.0.1:${port}`,
        `Companion:      ${companionUrl}`,
        `Pairing token:  ${token}`,
        'Scan this QR code with your phone (it opens the companion and pairs):',
        ascii,
        re.running.length + re.settled.length > 0 ? `Jobs: reattached ${re.running.length}, settled ${re.settled.length}` : '',
        'Keep the token private: it lets a device start generation jobs.',
        '',
      ].join('\n'),
    );
  });
});

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => {
    cleanup();
    void api.close().finally(() => process.exit(0));
    setTimeout(() => process.exit(0), 2000).unref();
  });
}
process.on('exit', cleanup);
