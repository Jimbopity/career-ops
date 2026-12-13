import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync,
  rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { importIndeedMailDrop } from '../lib/indeed-mail-drop.mjs';

const JOB_ID = 'a7bd04eafb8dc3d2';

function trackingLink(id = JOB_ID) {
  const payload = JSON.stringify({
    u: `https://fr.indeed.com/rc/clk?jk=${id}`,
  });
  const token = gzipSync(Buffer.from(payload)).toString('base64url');
  return `https://cts.indeed.com/v3/${token}/suffix`;
}

function email(id = JOB_ID) {
  return [
    'Bonjour,',
    'Customer Success Manager',
    'Deepki',
    '75011 Paris',
    'Type de poste: CDI',
    'Environnement de travail: Bureau, Télétravail partiel',
    "Voir l'emploi: " + trackingLink(id),
  ].join('\n');
}

import { gzipSync } from 'node:zlib';

function dropRoot(prefix) {
  const root = mkdtempSync(join(tmpdir(), prefix));
  const dir = join(root, 'data', 'indeed-alerts');
  mkdirSync(dir, { recursive: true });
  mkdirSync(join(root, 'data'), { recursive: true });
  writeFileSync(
    join(root, 'data', 'pipeline.md'),
    '# Pipeline\n\n## Pending\n\n## Processed\n',
  );
  writeFileSync(
    join(root, 'data', 'applications.md'),
    '# Applications\n\n| # | Date | Company | Role | Score | Status | PDF | Report | Notes |\n|---|---|---|---|---|---|---|---|---|\n',
  );
  return { root, dir };
}

async function withDataEnv(root, fn) {
  const keys = [
    'CAREER_OPS_SCAN_HISTORY',
    'CAREER_OPS_PIPELINE',
    'CAREER_OPS_TRACKER',
  ];
  const saved = Object.fromEntries(keys.map((key) => [key, process.env[key]]));

  process.env.CAREER_OPS_SCAN_HISTORY = join(root, 'data', 'scan-history.tsv');
  process.env.CAREER_OPS_PIPELINE = '';
  process.env.CAREER_OPS_TRACKER = '';

  try {
    return await fn();
  } finally {
    for (const key of keys) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  }
}

test('dry run reports Indeed jobs without changing or parking the email', async () => {
  const { root, dir } = dropRoot('indeed-drop-dry-');
  writeFileSync(join(dir, 'alert.eml'), email());

  try {
    await withDataEnv(root, async () => {
      const result = await importIndeedMailDrop({ root, dir, dryRun: true });

      assert.equal(result.added, 1);
      assert.equal(result.found, 1);
      assert.match(result.message, /Nothing was saved/);
      assert.deepEqual(readdirSync(dir), ['alert.eml']);
      assert.doesNotMatch(
        readFileSync(join(root, 'data', 'pipeline.md'), 'utf8'),
        new RegExp(JOB_ID),
      );
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('imports an Indeed alert into the pipeline and scan history once', async () => {
  const { root, dir } = dropRoot('indeed-drop-import-');
  writeFileSync(join(dir, 'alert.eml'), email());

  try {
    await withDataEnv(root, async () => {
      const first = await importIndeedMailDrop({ root, dir });

      assert.equal(first.added, 1);
      const pipeline = readFileSync(join(root, 'data', 'pipeline.md'), 'utf8');
      assert.ok(pipeline.includes(`https://fr.indeed.com/viewjob?jk=${JOB_ID}`));
      assert.match(pipeline, /Deepki/);
      assert.match(pipeline, /Customer Success Manager/);

      const history = readFileSync(join(root, 'data', 'scan-history.tsv'), 'utf8');
      assert.match(history, new RegExp(JOB_ID));
      assert.equal(existsSync(join(dir, 'imported', 'alert.eml')), true);

      const second = await importIndeedMailDrop({ root, dir });
      assert.equal(second.added, 0);
      assert.equal(
        readFileSync(join(root, 'data', 'pipeline.md'), 'utf8'),
        pipeline,
      );
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a failed history write leaves the email for retry and records the job once', async () => {
  const { root, dir } = dropRoot('indeed-drop-history-retry-');
  writeFileSync(join(dir, 'alert.eml'), email());

  const history = join(root, 'data', 'scan-history.tsv');
  const lockDir = `${history}.lock`;

  try {
    await withDataEnv(root, async () => {
      process.env.CAREER_OPS_SCAN_HISTORY = history;
      process.env.CAREER_OPS_PIPELINE_LOCK_TIMEOUT_MS = '100';
      process.env.CAREER_OPS_PIPELINE_LOCK_RETRY_MS = '10';
      process.env.CAREER_OPS_PIPELINE_LOCK_MAX_WAIT_MS = '300';

      // Simulate another live process holding the history lock.
      mkdirSync(lockDir, { recursive: true });
      writeFileSync(join(lockDir, 'owner.json'), JSON.stringify({
        pid: process.pid,
        token: 'simulated-peer-lock',
        started_at: new Date().toISOString(),
      }));

      const first = await importIndeedMailDrop({ root, dir });

      assert.equal(first.added, 1);
      assert.match(first.message, /scan history could not be updated/i);
      assert.equal(existsSync(join(dir, 'alert.eml')), true);

      const pipeline = readFileSync(join(root, 'data', 'pipeline.md'), 'utf8');
      assert.match(pipeline, new RegExp(JOB_ID));

      // Release the simulated lock and retry the same email.
      rmSync(lockDir, { recursive: true, force: true });

      const second = await importIndeedMailDrop({ root, dir });

      assert.equal(second.added, 0);
      assert.equal(
        readFileSync(join(root, 'data', 'pipeline.md'), 'utf8'),
        pipeline,
      );

      const rows = readFileSync(history, 'utf8')
        .split('\n')
        .filter((line) => line.includes(JOB_ID));

      assert.equal(rows.length, 1);
      assert.equal(existsSync(join(dir, 'imported', 'alert.eml')), true);
      assert.equal(existsSync(join(dir, 'alert.eml')), false);
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
