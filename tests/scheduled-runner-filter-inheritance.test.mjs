import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as yaml from 'js-yaml';

import { executeJob } from '../web/scripts/scheduled-jobs-runner.mjs';

function runWithFilters(filters) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'career-ops-scheduled-test-'));

  const original = {
    title_filter: {
      positive: ['customer success', 'account manager'],
      negative: ['intern', 'SDR', 'BDR'],
    },
    title_filter_full: {
      positive: ['original full positive'],
      negative: ['original full negative'],
    },
    location_filter: {
      allow: ['France', 'Poitiers', 'Remote', 'EMEA'],
      block: ['USA', 'Canada'],
      block_hard: ['India'],
      always_allow: ['France'],
    },
  };

  fs.writeFileSync(
    path.join(root, 'portals.yml'),
    yaml.dump(original),
    'utf8',
  );

  let generated;

  try {
    const result = executeJob(
      root,
      {
        id: 'a1b2c3d4-e5f6-4789-8abc-1234567890ab',
        engine: 'full',
        filters,
      },
      {
        spawnFn: (_command, _args, options) => {
          generated = yaml.load(
            fs.readFileSync(options.env.CAREER_OPS_PORTALS, 'utf8'),
          );
          return {
            status: 0,
            stdout: '{"postingsKept":0}',
            stderr: '',
          };
        },
      },
    );

    assert.equal(result.state, 'success', result.message);
    assert.ok(generated, 'Scanner configuration was captured');
    return generated;
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test('empty scheduled filters inherit base exclusions and location rules', () => {
  const generated = runWithFilters({});

  assert.deepEqual(generated.title_filter.negative, [
    'intern', 'SDR', 'BDR',
  ]);

  assert.deepEqual(generated.title_filter_full.negative, [
    'intern', 'SDR', 'BDR',
  ]);

  assert.deepEqual(generated.location_filter.allow, [
    'France', 'Poitiers', 'Remote', 'EMEA',
  ]);

  assert.deepEqual(generated.location_filter.block, [
    'USA', 'Canada',
  ]);

  assert.deepEqual(generated.location_filter.block_hard, ['India']);
  assert.deepEqual(generated.location_filter.always_allow, ['France']);
});

test('explicit scheduled filters override the corresponding base rules', () => {
  const generated = runWithFilters({
    positive: ['implementation'],
    negative: ['intern'],
    allow: ['France'],
    block: ['USA'],
    blockHard: ['India'],
    alwaysAllow: ['Poitiers'],
  });

  assert.deepEqual(generated.title_filter.positive, ['implementation']);
  assert.deepEqual(generated.title_filter.negative, ['intern']);
  assert.deepEqual(generated.location_filter.allow, ['France']);
  assert.deepEqual(generated.location_filter.block, ['USA']);
  assert.deepEqual(generated.location_filter.block_hard, ['India']);
  assert.deepEqual(generated.location_filter.always_allow, ['Poitiers']);
});
