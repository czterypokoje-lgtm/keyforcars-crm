import assert from 'node:assert/strict';
import { test } from 'node:test';
import { demandCheck, productCars, productStyle, workshopDemand } from '../../src/lib/workshopDemand.ts';
import { workshopHistory } from '../../src/lib/workshopHistory.ts';

/*
 * The workshop calendar against the stock list (src/lib/workshopDemand.ts).
 * Products, phone numbers and plates here are made up.
 */

const product = (sku, kind, fits, extra = {}) => ({ sku, name: `${sku} name`, kind, specs: [], fits, articles: [], ...extra });
const fit = (vehicle, from = null, to = null) => ({ vehicle, from, to });

const PRODUCTS = [
  product('GOLF-RK', 'Sleutel / afstandsbediening', [fit('Volkswagen Golf', 2009, 2012), fit('VW Golf', 2005, 2014), fit('Seat Leon', 2005, 2012)]),
  product('GOLF-SMART', '', [fit('Volkswagen Golf', 2013, 2019)], { specs: [['Remote Style', 'Smart'], ['Keyless Go', 'Yes']] }),
  product('GOLF-CASE', 'Behuizing', [fit('Volkswagen Golf', 2009, null)]),
  product('CORSA-RK', 'Sleutel / afstandsbediening', [fit('Opel Corsa', 2007, 2014)], { articles: ['KFC-1-1', 'KFC-1-2'] }),
  product('CORSA-TK', 'Transpondersleutel', [fit('Vauxhall Corsa', 2001, 2006)], { articles: ['KFC-1-3'] }),
  product('CABLE', '', [fit('Volkswagen Golf', 2009, 2012)]),
  product('GARAGE', 'Sleutel / afstandsbediening', [fit('Opel Corsa', 2007, 2014)], { specs: [['Remote Key Type', 'Alarm-Garage-Shutter Remotes']] }),
];

const LINES = [
  ...Array.from({ length: 20 }, (_, i) => ({ starts_at: `2026-${String((i % 11) + 1).padStart(2, '0')}-10T09:00:00Z`, title: 'VW Golf sleutel met ab 0612345678' })),
  { starts_at: '2026-03-02T09:00:00Z', title: 'VW Golf behuizing 0612345678' },
  { starts_at: '2026-04-02T09:00:00Z', title: 'Opel Corsa 12-AB-34 sleutel zonder ab' },
  { starts_at: '2026-04-03T09:00:00Z', title: 'Opel Corsa 12-AB-34 keyless' },
  { starts_at: '2026-04-04T09:00:00Z', title: 'Opel Corsa 12-AB-34 contactslot' },
  { starts_at: '2026-05-04T09:00:00Z', title: '0612345678 sleutel bijmaken' },
  { starts_at: '2027-01-08T09:00:00Z', title: 'Opel Corsa 12-AB-34 sleutel' },
  { starts_at: '2024-01-08T09:00:00Z', title: 'Toyota Yaris 0612345678 sleutel' },
];
const demand = () => workshopDemand(workshopHistory(LINES, '2026-12-23'), PRODUCTS);
const row = (make, model, part) => demand().rows.find((r) => r.make === make && r.model === model && r.part === part);

test('a product is a key, a shell, or nothing the workshop hands over', () => {
  assert.equal(productStyle(PRODUCTS[0]), 'remote');
  assert.equal(productStyle(PRODUCTS[1]), 'keyless');
  assert.equal(productStyle(PRODUCTS[2]), 'shell');
  assert.equal(productStyle(PRODUCTS[4]), 'transponder');
  assert.equal(productStyle(PRODUCTS[5]), null); // a cable
  assert.equal(productStyle(PRODUCTS[6]), null); // a garage remote
  assert.equal(productStyle({ kind: '', specs: [['Transponder Key Style', 'Motorbike TK']] }), null);
  assert.equal(productStyle({ kind: '', specs: [['Remote Style', 'Flip'], ['Keyless Go', 'No']] }), 'remote');
  assert.equal(productStyle({ name: 'Ford HU101 Key Blade', kind: 'Sleutel / afstandsbediening', specs: [] }), null);
});

test('products are filed under the cars they fit, read like the calendar reads a car', () => {
  const cars = productCars(PRODUCTS);
  const skus = (make, model) => (cars.get(`${make}\u0000${model}`) ?? []).map((c) => c.sku).sort();
  assert.deepEqual(skus('Volkswagen', 'Golf'), ['GOLF-CASE', 'GOLF-RK', 'GOLF-SMART']);
  assert.deepEqual(skus('Seat', 'Leon'), ['GOLF-RK']);
  // "Vauxhall Corsa" is the Opel Corsa.
  assert.deepEqual(skus('Opel', 'Corsa'), ['CORSA-RK', 'CORSA-TK']);
  // Two lines for one model give the widest range of years.
  const golf = cars.get('Volkswagen\u0000Golf').find((c) => c.sku === 'GOLF-RK');
  assert.deepEqual([golf.from, golf.to], [2005, 2014]);
});

test('demand is per car model and part, most jobs first, only key and shell jobs', () => {
  const result = demand();
  // 20 Golf keys, 1 Golf shell, 2 Corsa keys, 1 key without a car. The ignition lock and the 2024 job do not count.
  assert.equal(result.jobs, 24);
  assert.equal(result.named, 23);
  assert.deepEqual(result.rows.map((r) => [r.make, r.model, r.part, r.recent, r.planned]), [
    ['Volkswagen', 'Golf', 'key', 20, 0],
    ['Opel', 'Corsa', 'key', 2, 1],
    ['Volkswagen', 'Golf', 'shell', 1, 0],
  ]);
  assert.deepEqual(row('Opel', 'Corsa', 'key').kinds, { sleutel_zonder_ab: 1, keyless: 1 });
});

test('a row lists the stock articles that fit and the catalogue products that are not in the list', () => {
  const golf = row('Volkswagen', 'Golf', 'key');
  assert.deepEqual(golf.inStock, []);
  assert.deepEqual(golf.catalogue.map((c) => [c.sku, c.style]), [['GOLF-RK', 'remote'], ['GOLF-SMART', 'keyless']]);
  assert.equal(golf.catalogueCount, 2);
  assert.deepEqual(row('Volkswagen', 'Golf', 'shell').catalogue.map((c) => c.sku), ['GOLF-CASE']);
  const corsa = row('Opel', 'Corsa', 'key');
  assert.deepEqual(corsa.inStock.map((c) => [c.sku, c.articles]), [['CORSA-RK', ['KFC-1-1', 'KFC-1-2']], ['CORSA-TK', ['KFC-1-3']]]);
  assert.equal(corsa.catalogueCount, 0);
});

test('the catalogue list is cut to the limit, the count is not', () => {
  const many = Array.from({ length: 12 }, (_, i) => product(`G${i + 1}`, 'Transpondersleutel', [fit('Volkswagen Golf')]));
  const golf = workshopDemand(workshopHistory(LINES, '2026-12-23'), many, 5).rows[0];
  assert.deepEqual(golf.catalogue.map((c) => c.sku), ['G1', 'G2', 'G3', 'G4', 'G5']);
  assert.equal(golf.catalogueCount, 12);
});

test('against the count: missing, never counted, short or enough', () => {
  const golf = row('Volkswagen', 'Golf', 'key');
  const corsa = row('Opel', 'Corsa', 'key');
  // 20 jobs a year over 37 days is 2.03: three pieces.
  assert.deepEqual(demandCheck(golf, () => 5, 37), { status: 'missing', need: 3, have: null, counted: 0, articles: 0 });
  assert.deepEqual(demandCheck(corsa, () => null, 37), { status: 'uncounted', need: 1, have: null, counted: 0, articles: 3 });
  const stock = { 'KFC-1-1': 0, 'KFC-1-3': 0 };
  assert.deepEqual(demandCheck(corsa, (id) => stock[id] ?? null, 37), { status: 'short', need: 1, have: 0, counted: 2, articles: 3 });
  stock['KFC-1-3'] = 4;
  assert.deepEqual(demandCheck(corsa, (id) => stock[id] ?? null, 37), { status: 'ok', need: 1, have: 4, counted: 2, articles: 3 });
});

test('planned jobs raise the need when there are more of them than the pace gives', () => {
  const corsa = { ...row('Opel', 'Corsa', 'key'), planned: 3 };
  // Three articles with two pieces between them: two is less than the three planned jobs.
  const stock = { 'KFC-1-1': 1, 'KFC-1-2': 1, 'KFC-1-3': 0 };
  assert.deepEqual(demandCheck(corsa, (id) => stock[id], 37), { status: 'short', need: 3, have: 2, counted: 3, articles: 3 });
});

test('no calendar lines, no rows', () => {
  assert.deepEqual(workshopDemand(workshopHistory([], '2026-12-23'), PRODUCTS), { jobs: 0, named: 0, rows: [] });
});
