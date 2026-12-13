#!/usr/bin/env node

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { flagValue, hasFlag, validateFlags } from './lib/cli-flags.mjs';
import { isMainModule } from './lib/is-main-module.mjs';
import { APEC_DROP_DIR } from './lib/apec-auto.mjs';
import { importApecMailDrop } from './lib/apec-mail-drop.mjs';
import { getCareerOpsRoot } from './path-resolver.mjs';

const USAGE = `Import APEC job recommendation emails saved to disk.

  node apec-watch.mjs
  node apec-watch.mjs --dir data/apec-alerts
  node apec-watch.mjs --dry-run
  node apec-watch.mjs --json

Save APEC recommendation emails as .eml or .txt files in the folder.
The 15-minute scan schedule reads that folder automatically.
`;

async function main() {
  const args = process.argv.slice(2);
  validateFlags(args, ['--dir', '--dry-run', '--json', '--help', '-h'], USAGE, {
    valueFlags: ['--dir'],
    requireOperand: true,
  });

  const root = getCareerOpsRoot();
  const customDir = flagValue(args, '--dir');
  const dir = customDir || join(root, APEC_DROP_DIR);
  const dryRun = hasFlag(args, '--dry-run');
  const json = hasFlag(args, '--json');

  if (!existsSync(dir)) {
    const message = `No alert folder at ${dir}. Create it and save APEC alert emails there.`;
    if (json) console.log(JSON.stringify({ added: 0, message }));
    else console.log(message);
    process.exit(customDir ? 1 : 0);
  }

  const result = await importApecMailDrop({ root, dir, dryRun });
  if (json) console.log(JSON.stringify(result));
  else console.log(result.message);
}

if (isMainModule(import.meta.url)) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
