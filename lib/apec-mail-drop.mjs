import {
  existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync,
} from 'node:fs';
import { basename, dirname, extname, join } from 'node:path';
import { apecOffers, planApecImport, APEC_IMPORT_MAX_CHARS } from './apec-import.mjs';
import { resolveTrackerPath } from '../path-resolver.mjs';
import { withPipelineLock } from '../pipeline-lock.mjs';

const MAIL_EXT = new Set(['.eml', '.txt']);
const MAX_FILE_BYTES = APEC_IMPORT_MAX_CHARS * 4;

function readIf(path) {
  try {
    return readFileSync(path, 'utf8');
  } catch (err) {
    if (err?.code === 'ENOENT') return '';
    throw err;
  }
}

function park(file) {
  const dir = join(dirname(file), 'imported');
  mkdirSync(dir, { recursive: true });
  const base = basename(file);
  let dest = join(dir, base);
  let n = 1;
  while (existsSync(dest)) dest = join(dir, `${base}.${n++}`);
  renameSync(file, dest);
}

function listMailFiles(dir) {
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && MAIL_EXT.has(extname(entry.name).toLowerCase()))
    .map((entry) => join(dir, entry.name))
    .sort();
}

export function importApecMailDrop({ root, dir, dryRun = false }) {
  const run = () => importUnlocked({ root, dir, dryRun });
  return dryRun ? run() : withPipelineLock(join(dir, '.import'), run);
}

async function importUnlocked({ root, dir, dryRun }) {
  const pipelinePath = process.env.CAREER_OPS_PIPELINE || join(root, 'data', 'pipeline.md');
  const historyPath = process.env.CAREER_OPS_SCAN_HISTORY || join(root, 'data', 'scan-history.tsv');
  const trackerPath = resolveTrackerPath(root);
  let seen = [readIf(pipelinePath), readIf(trackerPath), readIf(historyPath)].join('\n');

  const added = [];
  const historyOffers = [];
  const parked = [];
  const skipped = [];
  const unreadable = [];
  let found = 0;
  let already = 0;

  for (const file of listMailFiles(dir)) {
    let raw;
    try {
      if (statSync(file).size > MAX_FILE_BYTES) {
        skipped.push(basename(file));
        continue;
      }
      raw = readFileSync(file, 'utf8');
    } catch {
      unreadable.push(basename(file));
      continue;
    }

    const plan = planApecImport(raw, seen);
    found += plan.found;
    already += plan.already.length;
    const allJobs = [...plan.added, ...plan.already];
    if (allJobs.length) {
      historyOffers.push(...apecOffers(allJobs));
      for (const job of plan.added) {
        added.push(job);
        seen += `\n${job.url}`;
      }
      parked.push(file);
    }
  }

  let historyError = null;
  if (!dryRun && (added.length || historyOffers.length)) {
    const { appendToPipeline, appendToScanHistory } = await import('../scan.mjs');
    const { localToday } = await import('./local-today.mjs');

    if (added.length) {
      mkdirSync(dirname(pipelinePath), { recursive: true });
      await appendToPipeline(apecOffers(added), {
        pipelinePath,
        scanHistoryPath: historyPath,
      });
    }
    try {
      await appendToScanHistory(historyOffers, localToday(), 'added', { historyPath });
    } catch (err) {
      historyError = err instanceof Error ? err.message : String(err);
    }
  }

  if (!dryRun && !historyError) {
    for (const file of parked) park(file);
  }

  let message = added.length
    ? dryRun
      ? `${added.length} APEC job${added.length === 1 ? '' : 's'} found. Nothing was saved.`
      : `${added.length} APEC job${added.length === 1 ? '' : 's'} added.`
    : found === 0
      ? 'No APEC jobs found in the alert folder.'
      : `${already} APEC job${already === 1 ? ' was' : 's were'} already in your list.`;

  if (skipped.length) message += ` Skipped oversized files: ${skipped.join(', ')}.`;
  if (unreadable.length) message += ` Could not read: ${unreadable.join(', ')}. These files remain for retry.`;
  if (historyError) message += ' Scan history could not be updated; the email files remain for retry.';

  return { added: added.length, already, found, skipped, unreadable, message };
}
