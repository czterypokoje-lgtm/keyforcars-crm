// The price list as a grid per make (src/lib/workshopPriceGrid.ts). Pure. Prices here are made up.
//   node --test tests/unit/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cellOf, gridMakes, gridModels, makeCounts, yearSpans } from '../../src/lib/workshopPriceGrid.ts';
import { pickPrice } from '../../src/lib/workshopPriceRule.ts';
import { VEHICLE_MAKES } from '../../src/lib/workshopVehicles.ts';

let n = 0;
const row = (over) => ({
  id: `g${++n}`, service_code: 'sleutel-bijmaken', key_type: 'met_afstandsbediening', make: null, model: null, from_year: null, to_year: null,
  price_cents: 13500, price_kind: 'vast', vat_included: true, status: 'bevestigd', note: null, evidence: null, ...over,
});
const spot = (over) => ({ serviceCode: 'sleutel-bijmaken', keyType: 'met_afstandsbediening', make: null, model: null, fromYear: null, toYear: null, ...over });
const ROWS = [
  row({}),
  row({ make: 'Volkswagen', price_cents: 16500 }),
  row({ make: 'VW', model: 'Golf', price_cents: 20000 }),
  row({ make: 'Volkswagen', model: 'Golf', from_year: 2013, to_year: 2019, price_cents: 25000 }),
  row({ make: 'Volkswagen', model: 'Golf Plus', price_cents: 18000 }),
  row({ make: 'Volkswagen', model: 'Polo', price_cents: 9900, status: 'vervallen' }),
  row({ make: 'Lada', model: 'Niva', key_type: 'zonder_afstandsbediening', price_cents: 9000 }),
  row({ service_code: 'behuizing-vervangen', key_type: null, price_cents: 4500 }),
];
const cents = (cell) => [cell.own?.price_cents ?? null, cell.inherited?.price_cents ?? null];

test('a cell holds its own row, however the make is written; otherwise the price it falls back to', () => {
  assert.deepEqual(cents(cellOf(ROWS, spot({ make: 'Volkswagen', model: 'golf' }))), [20000, null]);
  assert.deepEqual(cents(cellOf(ROWS, spot({ make: 'Volkswagen', model: 'Passat' }))), [null, 16500], 'from the make');
  assert.deepEqual(cents(cellOf(ROWS, spot({ make: 'Opel', model: 'Corsa' }))), [null, 13500], 'from the general row');
  assert.deepEqual(cents(cellOf(ROWS, spot({ make: 'Volkswagen', model: 'Polo' }))), [null, 16500], 'a retired row is no row');
  assert.deepEqual(cents(cellOf(ROWS, spot({ keyType: 'keyless', make: 'Opel' }))), [null, null], 'another kind of key has no price');
});

test('the general row and the make row never borrow from something more specific', () => {
  assert.deepEqual(cents(cellOf(ROWS, spot({}))), [13500, null]);
  assert.deepEqual(cents(cellOf(ROWS.slice(1), spot({}))), [null, null]);
  assert.deepEqual(cents(cellOf(ROWS, spot({ make: 'Volkswagen' }))), [16500, null]);
  assert.deepEqual(cents(cellOf(ROWS, spot({ make: 'Lada' }))), [null, 13500]);
});

test('years: a row for a range of years is its own cell; a new range falls back to the model', () => {
  assert.deepEqual(cents(cellOf(ROWS, spot({ make: 'Volkswagen', model: 'Golf', fromYear: 2013, toYear: 2019 }))), [25000, null]);
  assert.deepEqual(cents(cellOf(ROWS, spot({ make: 'Volkswagen', model: 'Golf', fromYear: 2020 }))), [null, 20000]);
  assert.deepEqual(yearSpans(ROWS, 'sleutel-bijmaken', 'vw', 'Golf'), [[2013, 2019]]);
  assert.deepEqual(yearSpans(ROWS, 'sleutel-bijmaken', 'Volkswagen', 'Passat'), []);
});

test('of two model rows that fit, the longer name wins: Golf Plus is not a Golf', () => {
  const ask = (model) => pickPrice(ROWS, { serviceCode: 'sleutel-bijmaken', keyType: 'met_afstandsbediening', make: 'Volkswagen', model, year: 2010 });
  assert.equal(ask('Golf Plus').row.price_cents, 18000);
  assert.equal(ask('Golf').row.price_cents, 20000);
  assert.deepEqual(cents(cellOf(ROWS, spot({ make: 'Volkswagen', model: 'Golf Sportsvan' }))), [null, 20000], 'a Golf Sportsvan without its own row is priced as a Golf');
});

test('the template lists every make and model, and adds what only the price list knows', () => {
  const makes = gridMakes(ROWS, VEHICLE_MAKES);
  for (const make of ['BMW', 'Citroën', 'Mercedes-Benz', 'Volkswagen', 'Land Rover', 'Lada']) assert.ok(makes.includes(make), make);
  assert.equal(makes.filter((m) => /^(vw|volkswagen)$/i.test(m)).length, 1, 'VW is not a second make');
  assert.deepEqual(makes, [...makes].sort((a, b) => a.localeCompare(b, 'nl')));
  const vw = gridModels(ROWS, 'sleutel-bijmaken', 'Volkswagen', VEHICLE_MAKES);
  assert.ok(vw.includes('Golf') && vw.includes('Polo') && vw.includes('ID.4'));
  assert.equal(vw.filter((m) => m.toLowerCase() === 'golf').length, 1);
  assert.deepEqual(gridModels(ROWS, 'sleutel-bijmaken', 'Lada', VEHICLE_MAKES), ['Niva']);
  assert.deepEqual(gridModels(ROWS, 'behuizing-vervangen', 'Lada', VEHICLE_MAKES), []);
  assert.ok(VEHICLE_MAKES.length >= 45 && VEHICLE_MAKES.every((m) => m.models.length >= 3 && new Set(m.models).size === m.models.length));
});

test('rows per make for a service', () => {
  const counts = makeCounts(ROWS, 'sleutel-bijmaken');
  assert.equal(counts.get('volkswagen'), 4);
  assert.equal(counts.get(''), 1);
  assert.equal(counts.get('lada'), 1);
  assert.equal(makeCounts(ROWS, 'behuizing-vervangen').get(''), 1);
});

/* ── Build years per generation (src/lib/workshopVehicleYears.ts) ── */
const { LISTED_YEARS, generationYears, readRanges } = await import('../../src/lib/workshopVehicleYears.ts');

test('the years notation: an open year runs until the next one, a closed range ends where it says', () => {
  assert.deepEqual(readRanges('1998 2004-2008 2013'), [[1998, 2003], [2004, 2008], [2013, null]]);
  assert.deepEqual(readRanges('2005-2014'), [[2005, 2014]]);
  assert.deepEqual(readRanges('2019'), [[2019, null]]);
});

test('build years are found however the car is written, and a model that is not listed has none', () => {
  assert.deepEqual(generationYears('VW', 'golf').at(-1), [2020, null]);
  assert.equal(generationYears('mercedes', 'c klasse').length, 5);
  assert.deepEqual(generationYears('Volkswagen', 'Golf GTI'), []);
  assert.deepEqual(generationYears('Lada', 'Niva'), []);
});

test('every listed range belongs to a model in the template, in order and without overlap', () => {
  const thisYear = new Date().getFullYear();
  for (const { make, model, ranges } of LISTED_YEARS) {
    const known = VEHICLE_MAKES.find((m) => m.make === make);
    assert.ok(known?.models.includes(model), `${make} ${model} is not in the template`);
    assert.ok(ranges.length > 0, `${make} ${model}`);
    ranges.forEach(([from, to], i) => {
      const where = `${make} ${model} ${JSON.stringify(ranges)}`;
      assert.ok(Number.isInteger(from) && from >= 1970 && from <= thisYear, where);
      assert.ok(to == null || (Number.isInteger(to) && to >= from && to <= thisYear), where);
      if (i) assert.ok(ranges[i - 1][1] != null && ranges[i - 1][1] < from, `overlap: ${where}`);
    });
  }
  assert.ok(LISTED_YEARS.length > 700);
});
