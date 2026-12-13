import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  apecJobsFromText,
  planApecImport,
  apecOffers,
} from '../lib/apec-import.mjs';

const ID = '179834549W';

function trackingLink(id, token = '15cc0e35') {
  const payload = Buffer.from(`p1=www.apec.fr&p2=${id}`).toString('base64url');
  const url = `https://neomarket.diffusion.apec.fr/r/?id=tracking,${token}&e=${payload}&s=signature`;
  return url.replace(/=/g, '=3D');
}

function anchor(href, title, text) {
  return `<a href="${href}" title="${title}">${text}</a>`;
}

function email(id = ID) {
  const title = 'Responsable Business Development F/H';
  return [
    'MIME-Version: 1.0',
    'Content-Type: text/html; charset="windows-1252"',
    'Content-Transfer-Encoding: quoted-printable',
    '',
    '<html><body>',
    'Voici une sélection qui pourrait vous intéresser :',
    anchor(trackingLink(id), title, title),
    anchor(trackingLink(id, '15cc0e36'), title, 'cadremploi'),
    anchor(trackingLink(id, '15cc0e37'), title, 'CDI'),
    anchor(trackingLink(id, '15cc0e38'), title, 'Paris 01 - 75'),
    anchor('https://www.apec.fr/agenda', 'Agenda', 'Agenda'),
    '</body></html>',
  ].join('\r\n');
}

test('extracts the job title and metadata, not the other APEC tracking links', () => {
  const jobs = apecJobsFromText(email());
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].id, ID);
  assert.equal(jobs[0].title, 'Responsable Business Development F/H');
  assert.equal(jobs[0].url, `https://www.apec.fr/candidat/recherche-emploi.html/emploi/detail-offre/${ID}`);
  assert.equal(jobs[0].contract, 'CDI');
  assert.equal(jobs[0].location, 'Paris 01 - 75');
  assert.equal(jobs[0].publisher, 'cadremploi');
  assert.equal(jobs[0].company, '');
});

test('decodes quoted-printable Windows-1252 French characters', () => {
  const raw = email().replaceAll('Responsable Business Development F/H', 'Responsable d=E9veloppement F/H');
  const jobs = apecJobsFromText(raw);
  assert.equal(jobs[0].title, 'Responsable développement F/H');
});

test('rejects non-APEC tracking destinations and unrelated links', () => {
  const badPayload = Buffer.from('p1=evil.example&p2=179834549W').toString('base64url');
  const html = [
    anchor(`https://neomarket.diffusion.apec.fr/r/?e=${badPayload}`, 'Role', 'Role'),
    anchor('https://example.com/job/123456', 'Other role', 'Other role'),
    anchor('https://www.apec.fr/agenda', 'Agenda', 'Agenda'),
  ].join('');
  assert.deepEqual(apecJobsFromText(html), []);
});

test('deduplicates repeated references and detects existing pipeline URLs', () => {
  const raw = `${email()}${anchor(trackingLink(ID), 'Responsable Business Development F/H', 'Responsable Business Development F/H')}`;
  const plan = planApecImport(raw, `- [ ] https://www.apec.fr/candidat/recherche-emploi.html/emploi/detail-offre/${ID}`);
  assert.equal(plan.found, 1);
  assert.equal(plan.added.length, 0);
  assert.equal(plan.already.length, 1);
});

test('maps vacancies to pipeline offers without inventing an employer', () => {
  const offers = apecOffers(apecJobsFromText(email()));
  assert.equal(offers.length, 1);
  assert.equal(offers[0].source, 'apec-email-import');
  assert.equal(offers[0].company, 'À identifier');
  assert.match(offers[0].note, /CDI/);
  assert.match(offers[0].note, /cadremploi/);
});
