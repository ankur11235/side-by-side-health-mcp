// cases.mjs: finds the made-up cases, wherever the command is run from.

import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const HERE = dirname(dirname(fileURLToPath(import.meta.url)));

export const readCases = () =>
  readdirSync(join(HERE, 'cases')).filter((f) => f.endsWith('.json')).sort()
    .map((f) => ({ id: f.replace('.json', ''), ...JSON.parse(readFileSync(join(HERE, 'cases', f), 'utf8')) }));
