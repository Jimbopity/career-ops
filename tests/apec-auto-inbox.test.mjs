import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync,
  rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { importApecMailDrop } from '../lib/apec-mail-drop.mjs';

const JOB_ID = '179834549W';
const JOB_URL = `https://www.apec.fr/candidat/recherche-emploi.html/emploi/detail-offre/${JOB_ID}`;

function email(id = JOB_ID) {
  const title = 'Responsable Business Development F/H';
  const payload = Buffer.from(`p1=www.apec.fr&p2=${id}`).toString('base64url');
  const tracking = `https://neomarket.diffusion.apec.fr/r/?id=tracking,15cc0e35&e=${payload}&s=signature`.replace(/=/g, '=3D');
  const anchor = (href, label, text) =>
    `<a href="${href}" title="${label}">${text}</a>`;

  return [
    'MIME-Version: 1.0',
    'Content-Type: text/html; charset="windows-1252"',
    'Content-Transfer-Encoding: quoted-printable',
    '',
    '<html><body>',
    'Voici une sélection qui pourrait vous intéresser :',
    anchor(tracking, title, title),
    anchor(tracking.replace('15cc0e35', '15cc0e36'), title, 'cadremploi'),
    anchor(tracking.replace('15cc0e35', '15cc0e37'), title, 'CDI'),
    anchor(tracking.replace('15cc0e35', '15cc0e38'), title, 'Paris 01 - 75'),
    '</body></html>',
  ].join('\r\n');
}

function dropRoot(prefix) {
  const root = mkdtempSync(join(tmpdir(), prefix));
  const dir = join(root, 'data', 'apec-alerts');
  mkdirSync(dir, { recursive: true });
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
    'CAREER_OPS_PIPELINE_LOCK_TIMEOUT_MS',
    'CAREER_OPS_PIPELINE_LOCK_RETRY_MS',
    'CAREER_OPS_PIPELINE_LOCK_MAX_WAIT_MS',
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

test('dry run reports APEC jobs without changing or parking the email', async () => {
  const { root, dir } = dropRoot('apec-drop-dry-');
  writeFileSync(join(dir, 'alert.eml'), email());

  try {
    await withDataEnv(root, async () => {
      const result = await importApecMailDrop({ root, dir, dryRun: true });

      assert.equal(result.added, 1);
      assert.equal(result.found, 1);
      assert.match(result.message, /Nothing was saved/);
      assert.deepEqual(readdirSync(dir), ['alert.eml']);
      assert.doesNotMatch(
        readFileSync(join(root, 'data', 'pipeline.md'), 'utf8'),
        new RegExp(JOB_ID),
      );
      assert.equal(
        existsSync(join(root, 'data', 'scan-history.tsv')),
        false,
      );
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('imports an APEC alert into the pipeline and scan history once', async () => {
  const { root, dir } = dropRoot('apec-drop-import-');
  writeFileSync(join(dir, 'alert.eml'), email());

  try {
    await withDataEnv(root, async () => {
      const first = await importApecMailDrop({ root, dir });

      assert.equal(first.added, 1);
      const pipeline = readFileSync(join(root, 'data', 'pipeline.md'), 'utf8');
      assert.ok(pipeline.includes(JOB_URL));
      assert.match(pipeline, /Responsable Business Development F\/H/);
      assert.match(pipeline, /À identifier/);

      const history = readFileSync(join(root, 'data', 'scan-history.tsv'), 'utf8');
      assert.ok(history.includes(JOB_ID));
      assert.equal(existsSync(join(dir, 'imported', 'alert.eml')), true);

      const second = await importApecMailDrop({ root, dir });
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

test('a failed history write leaves the APEC email for retry and records the job once', async () => {
  const { root, dir } = dropRoot('apec-drop-history-retry-');
  writeFileSync(join(dir, 'alert.eml'), email());

  const history = join(root, 'data', 'scan-history.tsv');
  const lockDir = `${history}.lock`;

  try {
    await withDataEnv(root, async () => {
      process.env.CAREER_OPS_SCAN_HISTORY = history;
      process.env.CAREER_OPS_PIPELINE_LOCK_TIMEOUT_MS = '100';
      process.env.CAREER_OPS_PIPELINE_LOCK_RETRY_MS = '10';
      process.env.CAREER_OPS_PIPELINE_LOCK_MAX_WAIT_MS = '300';

      mkdirSync(lockDir, { recursive: true });
      writeFileSync(join(lockDir, 'owner.json'), JSON.stringify({
        pid: process.pid,
        token: 'simulated-peer-lock',
        started_at: new Date().toISOString(),
      }));

      const first = await importApecMailDrop({ root, dir });

      assert.equal(first.added, 1);
      assert.match(first.message, /scan history could not be updated/i);
      assert.equal(existsSync(join(dir, 'alert.eml')), true);

      const pipeline = readFileSync(join(root, 'data', 'pipeline.md'), 'utf8');
      assert.ok(pipeline.includes(JOB_URL));

      rmSync(lockDir, { recursive: true, force: true });

      const second = await importApecMailDrop({ root, dir });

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
