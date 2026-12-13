#!/usr/bin/env node

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { flagValue, hasFlag, validateFlags } from './lib/cli-flags.mjs';
import { isMainModule } from './lib/is-main-module.mjs';
import { INDEED_DROP_DIR } from './lib/indeed-auto.mjs';
import { importIndeedMailDrop } from './lib/indeed-mail-drop.mjs';
import { getCareerOpsRoot } from './path-resolver.mjs';

const USAGE = `Import Indeed job-match emails saved to disk.

  node indeed-watch.mjs
  node indeed-watch.mjs --dir data/indeed-alerts
  node indeed-watch.mjs --dry-run
  node indeed-watch.mjs --json

Save Indeed job-match emails as .eml or .txt files in the folder.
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
  const dir = customDir || join(root, INDEED_DROP_DIR);
  const dryRun = hasFlag(args, '--dry-run');
  const json = hasFlag(args, '--json');

  if (!existsSync(dir)) {
    const message = `No alert folder at ${dir}. Create it and save Indeed alert emails there.`;
    if (json) console.log(JSON.stringify({ added: 0, message }));
    else console.log(message);
    process.exit(customDir ? 1 : 0);
  }

  const result = await importIndeedMailDrop({ root, dir, dryRun });
  if (json) console.log(JSON.stringify(result));
  else console.log(result.message);
}

if (isMainModule(import.meta.url)) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
