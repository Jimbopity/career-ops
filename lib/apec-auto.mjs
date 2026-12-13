import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { importApecMailDrop } from './apec-mail-drop.mjs';

export const APEC_DROP_DIR = join('data', 'apec-alerts');

export async function pollApecInbox(root, { log = () => {} } = {}) {
  const dir = join(root, APEC_DROP_DIR);
  const report = {};
  if (existsSync(dir)) {
    try {
      report.drop = await importApecMailDrop({ root, dir });
      if (report.drop.skipped.length + report.drop.unreadable.length > 0) {
        log(`apec drop: ${report.drop.message}`);
      }
    } catch (err) {
      report.dropError = err instanceof Error ? err.message : String(err);
      log(`apec drop: ${report.dropError}`);
    }
  }
  return report;
}
