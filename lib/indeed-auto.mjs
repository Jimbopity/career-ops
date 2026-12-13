import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { importIndeedMailDrop } from './indeed-mail-drop.mjs';

export const INDEED_DROP_DIR = join('data', 'indeed-alerts');

export async function pollIndeedInbox(root, { log = () => {} } = {}) {
  const dir = join(root, INDEED_DROP_DIR);
  const report = {};
  if (existsSync(dir)) {
    try {
      report.drop = await importIndeedMailDrop({ root, dir });
      if (report.drop.skipped.length + report.drop.unreadable.length > 0) {
        log(`indeed drop: ${report.drop.message}`);
      }
    } catch (err) {
      report.dropError = err instanceof Error ? err.message : String(err);
      log(`indeed drop: ${report.dropError}`);
    }
  }
  return report;
}
