// Which price row answers a question (src/lib/workshopPriceRule.ts). Pure. Prices here are made up.
//   node --test tests/unit/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanPriceInput, euros, keyTypeFrom, makeKey, parseEuros, pickPrice, priceSentence } from '../../src/lib/workshopPriceRule.ts';

let n = 0;
const row = (over) => ({
  id: `r${++n}`, service_code: 'sleutel-bijmaken', key_type: null, make: null, model: null, from_year: null, to_year: null,
  price_cents: 10000, price_kind: 'vast', vat_included: true, status: 'bevestigd', note: null, evidence: null, ...over,
});
const ask = (over) => ({ serviceCode: 'sleutel-bijmaken', keyType: null, make: null, model: null, year: null, ...over });
const cents = (answer) => (answer.result === 'price' ? answer.row.price_cents : answer.result);

const LIST = [
  row({ key_type: 'met_afstandsbediening', price_cents: 13500 }),
  row({ key_type: 'zonder_afstandsbediening', price_cents: 9000 }),
  row({ key_type: 'keyless', price_cents: 22500 }),
  row({ key_type: 'met_afstandsbediening', make: 'BMW', price_cents: 16500 }),
  row({ key_type: 'keyless', make: 'BMW', model: '3 Serie', from_year: 2019, price_cents: 25000 }),
  row({ service_code: 'behuizing-vervangen', price_cents: 4500 }),
];

test('the most specific row that fits wins', () => {
  assert.equal(cents(pickPrice(LIST, ask({ keyType: 'met_afstandsbediening', make: 'Opel', model: 'Corsa', year: 2015 }))), 13500);
  assert.equal(cents(pickPrice(LIST, ask({ keyType: 'met_afstandsbediening', make: 'bmw', model: '1 serie', year: 2015 }))), 16500);
  assert.equal(cents(pickPrice(LIST, ask({ keyType: 'keyless', make: 'BMW', model: '3-serie', year: 2020 }))), 25000);
  assert.equal(cents(pickPrice(LIST, ask({ keyType: 'keyless', make: 'BMW', model: '3 serie', year: 2016 }))), 22500, 'before 2019 the BMW row does not apply');
});

test('what the question leaves open and a row could decide on is asked first, never guessed', () => {
  const noKey = pickPrice(LIST, ask({ make: 'Opel', model: 'Corsa', year: 2015 }));
  assert.equal(noKey.result, 'need_info');
  assert.deepEqual(noKey.missing, ['key_type']);
  assert.deepEqual(noKey.keyTypes, ['zonder_afstandsbediening', 'met_afstandsbediening', 'keyless']);

  assert.deepEqual(pickPrice(LIST, ask({ keyType: 'met_afstandsbediening' })).missing, ['make'], 'BMW has its own price');
  assert.deepEqual(pickPrice(LIST, ask({ keyType: 'keyless', make: 'BMW' })).missing, ['model', 'year']);
  assert.deepEqual(pickPrice(LIST, ask({ keyType: 'keyless', make: 'BMW', model: '3 serie' })).missing, ['year']);
  assert.equal(cents(pickPrice(LIST, ask({ keyType: 'keyless', make: 'Opel' }))), 22500, 'no Opel row with a model or year: nothing more to ask');
});

test('a service priced the same for every key and car needs no further question', () => {
  assert.equal(cents(pickPrice(LIST, ask({ serviceCode: 'behuizing-vervangen' }))), 4500);
});

test('no row, a retired row or another service: no price', () => {
  assert.equal(pickPrice(LIST, ask({ serviceCode: 'diagnose' })).result, 'no_price');
  assert.equal(pickPrice([row({ status: 'vervallen' })], ask({})).result, 'no_price');
  assert.equal(pickPrice([row({ make: 'Volvo', key_type: 'keyless' })], ask({ keyType: 'keyless', make: 'Saab' })).result, 'no_price');
});

test('makes and models are compared the way people write them', () => {
  assert.equal(makeKey('VW'), makeKey('Volkswagen'));
  assert.equal(makeKey('Mercedes-Benz'), makeKey('mercedes'));
  assert.equal(makeKey('Citroën'), makeKey('citroen'));
  const golf = [row({ make: 'Volkswagen', model: 'Golf', price_cents: 20000 }), row({ make: 'Mercedes', model: 'C', price_cents: 30000 }), row({ price_cents: 10000 })];
  assert.equal(cents(pickPrice(golf, ask({ make: 'vw', model: 'Golf 7' }))), 20000, 'a row for Golf covers Golf 7');
  assert.equal(cents(pickPrice(golf, ask({ make: 'Mercedes-Benz', model: 'CLA' }))), 10000, 'a row for C does not cover CLA');
  assert.equal(cents(pickPrice(golf, ask({ make: 'Mercedes-Benz', model: 'C klasse' }))), 30000);
});

test('years: the bounds count, and of two rows that fit the narrower one wins', () => {
  const rows = [row({ make: 'Ford', from_year: 2010, price_cents: 15000 }), row({ make: 'Ford', from_year: 2018, to_year: 2020, price_cents: 19000 }), row({ make: 'Ford', price_cents: 12000 })];
  assert.equal(cents(pickPrice(rows, ask({ make: 'Ford', year: 2005 }))), 12000);
  assert.equal(cents(pickPrice(rows, ask({ make: 'Ford', year: 2012 }))), 15000);
  assert.equal(cents(pickPrice(rows, ask({ make: 'Ford', year: 2019 }))), 19000);
});

test('the kind of key from a code or from plain words', () => {
  assert.equal(keyTypeFrom('keyless'), 'keyless');
  assert.equal(keyTypeFrom('met_afstandsbediening'), 'met_afstandsbediening');
  assert.equal(keyTypeFrom('Smart key met startknop'), 'keyless');
  assert.equal(keyTypeFrom('sleutel met knoppen'), 'met_afstandsbediening');
  assert.equal(keyTypeFrom('klapsleutel'), 'met_afstandsbediening');
  assert.equal(keyTypeFrom('zonder afstandsbediening'), 'zonder_afstandsbediening');
  assert.equal(keyTypeFrom('zonder'), 'zonder_afstandsbediening');
  assert.equal(keyTypeFrom('gewone sleutel'), 'zonder_afstandsbediening');
  assert.equal(keyTypeFrom('geen keyless, wel afstandsbediening'), 'met_afstandsbediening');
  assert.equal(keyTypeFrom('geen idee'), null, 'not knowing is not "without a remote"');
  assert.equal(keyTypeFrom('weet ik niet'), null);
  assert.equal(keyTypeFrom(''), null);
  assert.equal(keyTypeFrom(42), null);
});

test('a price as it is said, in Dutch and in English', () => {
  assert.equal(priceSentence({ price_cents: 13500, price_kind: 'vast', vat_included: true }), '€ 135 inclusief btw');
  assert.equal(priceSentence({ price_cents: 9450, price_kind: 'vast', vat_included: false }), '€ 94,50 exclusief btw');
  assert.equal(priceSentence({ price_cents: 25000, price_kind: 'vanaf', vat_included: true }, true), 'from € 250 including VAT');
  assert.equal(priceSentence({ price_cents: 9450, price_kind: 'vast', vat_included: null }, true), '€ 94.50');
  assert.equal(euros(100000), '1000');
});

test('amounts the office types', () => {
  assert.equal(parseEuros('135'), 13500);
  assert.equal(parseEuros('94,50'), 9450);
  assert.equal(parseEuros('94.5'), 9450);
  assert.equal(parseEuros('€ 135,-'), 13500);
  assert.equal(parseEuros('1.250,00'), 125000);
  assert.equal(parseEuros(165), 16500);
  for (const bad of ['', 'gratis', '12,345', '-5', '0', null]) assert.equal(parseEuros(bad), null, String(bad));
});

test('a row from the office form: cleaned, or the wrong fields named', () => {
  const codes = ['sleutel-bijmaken'];
  assert.deepEqual(cleanPriceInput({ service_code: 'sleutel-bijmaken', key_type: 'keyless', make: ' BMW ', model: '', from_year: '2019', to_year: '', price: '250', price_kind: 'vanaf', vat_included: true, status: 'bevestigd', note: '' }, codes), {
    ok: true,
    value: { service_code: 'sleutel-bijmaken', key_type: 'keyless', make: 'BMW', model: null, from_year: 2019, to_year: null, price_cents: 25000, price_kind: 'vanaf', vat_included: true, status: 'bevestigd', note: null },
  });
  const wrong = (body) => cleanPriceInput({ service_code: 'sleutel-bijmaken', price: '100', ...body }, codes).fields;
  assert.deepEqual(wrong({ service_code: 'onbekend' }), ['service_code']);
  assert.deepEqual(wrong({ key_type: 'kaart' }), ['key_type']);
  assert.deepEqual(wrong({ model: 'Golf' }), ['make'], 'a model needs its make');
  assert.deepEqual(wrong({ from_year: 2020, to_year: 2010 }), ['to_year']);
  assert.deepEqual(wrong({ price: 'veel' }), ['price']);
  assert.deepEqual(wrong({ status: 'bevestigd' }), ['vat_included'], 'a confirmed price must say whether VAT is in it');
  assert.equal(cleanPriceInput({ service_code: 'sleutel-bijmaken', price: '100' }, codes).value.status, 'voorstel');
});
