import assert from 'node:assert/strict';
import { test } from 'node:test';
import { articleStyle, jobCar, linePlates, workshopUsage } from '../../src/lib/workshopUsage.ts';
import { lookupPlatesRdw, plateBatches, rdwBatchUrl, rdwCars } from '../../src/lib/workshopPlates.ts';

/*
 * The agenda's parts suggestion run over past calendar lines
 * (src/lib/workshopUsage.ts) and the RDW lookup for many plates at once
 * (src/lib/workshopPlates.ts). Plates, phone numbers and articles are made up.
 */

const ARTICLES = [
  { code: 'A-FLIP', name: 'Corsa D 2 knoppen klapsleutel', category: 'Opel', style: 'remote' },
  { code: 'A-SMART', name: 'Corsa E keyless sleutel', category: 'Opel', style: 'keyless' },
  { code: 'A-TK', name: 'Opel transponder sleutel', category: 'Opel', style: 'transponder' },
  { code: 'A-CASE', name: 'Corsa D behuizing', category: 'Opel', style: 'shell' },
  { code: 'A-SOFT', name: 'Opel software', category: 'Opel', style: null },
  { code: 'A-LOCK', name: 'Opel contactslot', category: 'Automerken', style: 'ignition' },
  { code: 'B-LOCK', name: 'Contactslot universeel', category: 'Ford', style: 'ignition' },
];
const FITMENTS = [
  { article_code: 'A-FLIP', make: 'Opel', model: 'Corsa', year_from: 2007, year_to: 2014 },
  { article_code: 'A-SMART', make: 'Opel', model: 'Corsa', year_from: 2015, year_to: 2019 },
  { article_code: 'A-TK', make: 'Opel', model: 'Corsa', year_from: 2001, year_to: 2014 },
  { article_code: 'A-CASE', make: 'Opel', model: 'Corsa', year_from: 2007, year_to: 2014 },
  { article_code: 'A-SOFT', make: 'Opel', model: 'Corsa', year_from: 2007, year_to: 2014 },
];
const PLATES = new Map([['12ABC3', { make: 'OPEL', model: 'CORSA', year: 2010 }], ['99ZZZ9', { make: 'TESLA', model: '', year: 2020 }]]);
const run = (lines) => workshopUsage(lines.map(([starts_at, title]) => ({ starts_at, title })), '2026-12-23', PLATES, FITMENTS, ARTICLES);

test('what kind of part an article is: its profile first, else its name', () => {
  assert.equal(articleStyle({ name: 'Opel contactslot' }, { kind: 'Behuizing', specs: [] }), 'ignition');
  assert.equal(articleStyle({ name: 'x' }, { kind: 'Behuizing', specs: [] }), 'shell');
  assert.equal(articleStyle({ name: 'Corsa klapsleutel' }, { kind: '', specs: [] }), null); // the profile says it is no key
  assert.equal(articleStyle({ name: 'Corsa D behuizing 2 knoppen' }), 'shell');
  assert.equal(articleStyle({ name: 'Clio keyless kaart' }), 'keyless');
  assert.equal(articleStyle({ name: 'Fiat SIP22 transponder sleutel' }), 'transponder');
  assert.equal(articleStyle({ name: 'Ford 3 knoppen klapsleutel' }), 'remote');
  assert.equal(articleStyle({ name: 'AVDI kabel' }), null);
  // A loose key blade is no key, whatever the catalogue files it under.
  assert.equal(articleStyle({ name: 'Kia smart nood sleutelbaard' }, { kind: 'Sleutel / afstandsbediening', specs: [] }), null);
});

test('the car of a line: the kenteken when the RDW knows it, else the words of the line', () => {
  assert.deepEqual(linePlates('Opel Corsa 12-ABC-3 sleutel 0612345678'), ['12ABC3']);
  assert.deepEqual(jobCar('Opel Corsa 12-ABC-3 sleutel', PLATES), { make: 'OPEL', model: 'CORSA', year: 2010, source: 'plate' });
  // The plate is not at the RDW: the line's own make, model and year.
  assert.deepEqual(jobCar('Opel Corsa 2012 34-DEF-5 sleutel', PLATES), { make: 'Opel', model: 'Corsa', year: 2012, source: 'text' });
  assert.deepEqual(jobCar('Opel Corsa 0612345678 sleutel', PLATES), { make: 'Opel', model: 'Corsa', year: 0, source: 'text' });
  // A plate whose answer has no model is no car to match on; neither is a line without a car.
  assert.equal(jobCar('99-ZZZ-9 sleutel bijmaken', PLATES), null);
  assert.equal(jobCar('0612345678 sleutel bijmaken', PLATES), null);
});

test('a key job with a known year gets the keys listed for that car, by the kind of key', () => {
  const usage = run([
    ['2026-05-01T09:00:00Z', 'Opel Corsa 12-ABC-3 sleutel met ab'],
    ['2026-05-02T09:00:00Z', 'Opel Corsa 12-ABC-3 sleutel zonder ab'],
    ['2026-05-03T09:00:00Z', 'Opel Corsa 12-ABC-3 sleutel bijmaken'],
    ['2026-05-04T09:00:00Z', 'Opel Corsa 12-ABC-3 behuizing'],
  ]);
  assert.deepEqual([usage.jobs, usage.byPlate, usage.suggested], [4, 4, 4]);
  const articles = (kinds) => usage.groups.find((g) => Object.keys(g.kinds).join() === kinds).articles;
  assert.deepEqual(articles('sleutel_ab'), ['A-FLIP']); // no keyless (2015+), no shell, no software
  assert.deepEqual(articles('sleutel_zonder_ab'), ['A-TK']);
  assert.deepEqual(articles('sleutel'), ['A-FLIP', 'A-TK']);
  assert.deepEqual(articles('behuizing'), ['A-CASE']);
  assert.ok(usage.groups.every((g) => g.verdict === 'fits' && g.yearFrom === 2010 && g.yearTo === 2010 && g.make === 'Opel' && g.model === 'Corsa'));
});

test('without a build year the articles are to check, never "fits"; a car nothing is listed for says so', () => {
  const usage = run([
    ['2026-05-01T09:00:00Z', 'Opel Corsa 0612345678 sleutel met ab'],
    ['2026-05-02T09:00:00Z', 'Opel Corsa 1995 0612345678 sleutel met ab'],
    ['2026-05-03T09:00:00Z', 'VW Golf 2012 0612345678 sleutel met ab'],
    ['2026-05-04T09:00:00Z', '0612345678 sleutel bijmaken'],
  ]);
  assert.deepEqual([usage.jobs, usage.byText, usage.noCar, usage.suggested, usage.toCheck, usage.nothing], [4, 3, 1, 0, 1, 2]);
  const check = usage.groups.find((g) => g.verdict === 'check');
  assert.deepEqual([check.articles, check.yearFrom], [['A-FLIP', 'A-SMART'], null]);
  assert.deepEqual(usage.groups.filter((g) => g.verdict === 'none').map((g) => [g.make, g.model, g.articles]), [['Opel', 'Corsa', []], ['Volkswagen', 'Golf', []]]);
});

test('an ignition job gets the ignition locks of the make, to check', () => {
  const usage = run([['2026-05-01T09:00:00Z', 'Opel Corsa 12-ABC-3 contactslot vervangen']]);
  assert.deepEqual(usage.groups.map((g) => [g.part, g.verdict, g.articles]), [['ignition', 'check', ['A-LOCK']]]);
});

test('jobs that take no part, planned work and notes are left out', () => {
  const usage = run([
    ['2026-05-01T09:00:00Z', 'Opel Corsa 12-ABC-3 sleutel werkt niet'],
    ['2026-05-02T09:00:00Z', 'Vrij'],
    ['2027-02-02T09:00:00Z', 'Opel Corsa 12-ABC-3 sleutel met ab'],
    ['not a date', 'Opel Corsa 12-ABC-3 sleutel met ab'],
  ]);
  assert.deepEqual([usage.jobs, usage.groups.length, usage.articles.length], [0, 0, 0]);
});

test('per article: the jobs it fits, shared when more than one fits, and the cars', () => {
  const usage = run([
    ['2026-05-01T09:00:00Z', 'Opel Corsa 12-ABC-3 sleutel bijmaken'], // A-FLIP and A-TK fit: half each
    ['2026-05-02T09:00:00Z', 'Opel Corsa 12-ABC-3 sleutel met ab'], // A-FLIP alone
    ['2024-05-02T09:00:00Z', 'Opel Corsa 12-ABC-3 sleutel met ab'], // older than a year
    ['2026-05-03T09:00:00Z', 'Opel Corsa 0612345678 sleutel met ab'], // no year: to check
  ]);
  const flip = usage.articles.find((a) => a.code === 'A-FLIP');
  assert.deepEqual([flip.fits, flip.recentFits, flip.share, flip.recentShare, flip.check, flip.recentCheck], [3, 2, 2.5, 1.5, 1, 1]);
  assert.deepEqual(flip.cars, [{ make: 'Opel', model: 'Corsa', jobs: 4 }]);
  const tk = usage.articles.find((a) => a.code === 'A-TK');
  assert.deepEqual([tk.fits, tk.share], [1, 0.5]);
  assert.equal(usage.articles[0].code, 'A-FLIP'); // most recent share first
  assert.deepEqual(usage.groups.map((g) => g.jobs), [2, 1, 1]);
  assert.deepEqual([usage.groups[0].recent, usage.groupCount], [1, 3]);
});

test('plates go to the RDW in fixed groups, letters and digits only', () => {
  assert.deepEqual(plateBatches(['B2', '12ABC3', 'AB12CD', '12ABC3', "X'); drop", 'AA11BB'], 2), [['12ABC3'], ['AA11BB', 'AB12CD']]);
  const url = new URL(rdwBatchUrl(['AA11BB', 'AB12CD']));
  assert.equal(url.hostname, 'opendata.rdw.nl');
  assert.equal(url.searchParams.get('$where'), "kenteken in('AA11BB','AB12CD')");
  assert.equal(url.searchParams.get('$select'), 'kenteken,merk,handelsbenaming,datum_eerste_toelating');
});

test('the RDW answer becomes a car per plate; rows without a make are skipped', () => {
  const cars = rdwCars([
    { kenteken: '12ABC3', merk: 'OPEL ', handelsbenaming: ' CORSA', datum_eerste_toelating: '20100315' },
    { kenteken: 'AA11BB', merk: 'FORD' },
    { kenteken: 'AB12CD', merk: '' },
    { merk: 'BMW' },
  ]);
  assert.deepEqual([...cars], [['12ABC3', { make: 'OPEL', model: 'CORSA', year: 2010 }], ['AA11BB', { make: 'FORD', model: '', year: 0 }]]);
  assert.equal(rdwCars({ error: true }).size, 0);
});

test('a group the RDW does not answer for leaves its plates unknown and does not stop the others', async () => {
  const asked = [];
  const fetcher = async (url, init) => {
    asked.push({ url, token: init.headers?.['X-App-Token'] });
    if (url.includes('ZZ99ZZ')) throw new Error('timeout');
    if (url.includes('KK11KK')) return { ok: false, json: async () => ({}) };
    return { ok: true, json: async () => [{ kenteken: '12ABC3', merk: 'OPEL', handelsbenaming: 'CORSA', datum_eerste_toelating: '20100315' }] };
  };
  const result = await lookupPlatesRdw(['12ABC3', 'ZZ99ZZ', 'KK11KK', '13ABC4'], 'token', fetcher, 2);
  assert.deepEqual([result.asked, result.unanswered, [...result.cars.keys()]], [4, 2, ['12ABC3']]);
  assert.equal(asked.length, 3);
  assert.ok(asked.every((call) => call.token === 'token'));
});
