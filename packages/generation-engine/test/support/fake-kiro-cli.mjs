#!/usr/bin/env node
// Credit-free stand-in for kiro-cli: ignores its arguments and replays a captured stream.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const file = fileURLToPath(new URL('../fixtures/storybook-intelligence/captured-real-run.jsonl', import.meta.url));
process.stdout.write(readFileSync(file));
