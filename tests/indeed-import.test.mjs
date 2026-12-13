import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import {
  indeedJobsFromText,
  planIndeedImport,
  indeedOffers,
} from '../lib/indeed-import.mjs';

const JOB_ID = 'a7bd04eafb8dc3d2';

function trackingLink(id = JOB_ID) {
  const payload = JSON.stringify({
    u: `https://fr.indeed.com/rc/clk?jk=${id}`,
  });
  const token = gzipSync(Buffer.from(payload)).toString('base64url');
  return `https://cts.indeed.com/v3/${token}/suffix`;
}

function alertEmail(id = JOB_ID) {
  return [
    'Bonjour,',
    '',
    'Votre parcours pourrait correspondre à ce poste.',
    'Customer Success Manager',
    'Deepki',
    '75011 Paris',
    'Type de poste: CDI',
    'Environnement de travail: Bureau, Télétravail partiel',
    'Avantages:',
    'Prise en charge du transport quotidien',
    'Titre restaurant',
    'Aperçu de la description du poste',
    'Une description synthétique du poste chez Deepki.',
    "Voir l'emploi: " + trackingLink(id),
  ].join('\n');
}

test('parses Indeed job alerts and preserves their details', () => {
  const jobs = indeedJobsFromText(alertEmail());

  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].id, JOB_ID);
  assert.equal(jobs[0].url, `https://fr.indeed.com/viewjob?jk=${JOB_ID}`);
  assert.equal(jobs[0].title, 'Customer Success Manager');
  assert.equal(jobs[0].company, 'Deepki');
  assert.equal(jobs[0].location, '75011 Paris');
  assert.equal(jobs[0].contract, 'CDI');
  assert.equal(jobs[0].workplace, 'Bureau, Télétravail partiel');
  assert.match(jobs[0].description, /description synthétique/i);
  assert.deepEqual(jobs[0].benefits, [
    'Prise en charge du transport quotidien',
    'Titre restaurant',
  ]);
});

test('ignores untrusted links and links not labelled as the job listing', () => {
  const text = [
    `Feedback: ${trackingLink()}`,
    "Voir l'emploi: https://example.com/job",
    "Voir l'emploi: https://cts.indeed.com/v3/not-a-valid-token/suffix",
  ].join('\n');

  assert.deepEqual(indeedJobsFromText(text), []);
});

test('deduplicates repeated job links and detects jobs already in the pipeline', () => {
  const text = `${alertEmail()}\n${"Voir l'emploi: " + trackingLink()}`;
  const jobs = indeedJobsFromText(text);

  assert.equal(jobs.length, 1);

  const plan = planIndeedImport(text, `- [ ] https://fr.indeed.com/viewjob?jk=${JOB_ID}`);
  assert.equal(plan.found, 1);
  assert.equal(plan.added.length, 0);
  assert.equal(plan.already.length, 1);
});

test('converts parsed jobs into pipeline offers without claiming hybrid work is fully remote', () => {
  const jobs = indeedJobsFromText(alertEmail());
  const offers = indeedOffers(jobs);

  assert.equal(offers.length, 1);
  assert.equal(offers[0].source, 'indeed-email-import');
  assert.equal(offers[0].company, 'Deepki');
  assert.equal(offers[0].title, 'Customer Success Manager');
  assert.match(offers[0].note, /Télétravail partiel/);
  assert.doesNotMatch(offers[0].note, /full remote/i);
});
