// Reads one secret from the environment or the workspace `.env` without logging it.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { GenerationError } from './paths';

export function readEnvValue(file: string, key: string): string | undefined {
  if (!existsSync(file)) return undefined;
  for (const raw of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = raw.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!m || m[1] !== key) continue;
    let v = m[2]!.trim();
    const q = v[0];
    if ((q === '"' || q === "'") && v.lastIndexOf(q) > 0) v = v.slice(1, v.lastIndexOf(q));
    else v = v.replace(/\s+#.*$/, '').trim();
    return v || undefined;
  }
  return undefined;
}

/** The secret's value; the error names only the variable, never a value. */
export function requireSecret(root: string, key: string): string {
  const v = process.env[key] || readEnvValue(join(root, '.env'), key);
  if (!v) throw new GenerationError('MISSING_CREDENTIAL', `${key} is not set in the environment or the workspace .env.`, { variable: key });
  return v;
}

/** Removes a secret value from any text before it is stored or shown. */
export function scrub(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const s of secrets) if (s && s.length >= 4) out = out.split(s).join('[REDACTED]');
  return out;
}
