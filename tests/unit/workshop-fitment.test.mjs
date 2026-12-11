// Agenda part suggestions (src/lib/workshopFitment.ts): an RDW answer against kfc_article_fitments rows.
//   node --test tests/unit/workshop-fitment.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matchFitments, modelAliases } from '../../src/lib/workshopFitment.ts';

const row = (article_code, make, model, year_from, year_to) => ({ article_code, make, model, year_from, year_to });
const rows = [
  row('ASTRA-J', 'Opel', 'Astra J', 2010, 2016),
  row('ASTRA-H', 'Opel', 'Astra H', 2004, 2009),
  row('ASTRA-OPEN', 'Opel', 'Astra', null, null),
  row('CORSA', 'Opel', 'Corsa D', 2006, 2014),
  row('C4', 'Citroën', 'C4', 2004, 2010),
];

test('an RDW Opel Astra of 2012 gets the Astra J as fitting and the open-years Astra to check', () => {
  const got = matchFitments({ make: 'OPEL', year: 2012 }, modelAliases(['ASTRA SPORTS TOURER']), rows);
  assert.deepEqual(Object.fromEntries(got), { 'ASTRA-J': 'fits', 'ASTRA-OPEN': 'check' });
});

test('no year: every listed Astra is a check, never a fit', () => {
  const got = matchFitments({ make: 'opel', year: 0 }, ['Astra'], rows);
  assert.deepEqual(Object.fromEntries(got), { 'ASTRA-J': 'check', 'ASTRA-H': 'check', 'ASTRA-OPEN': 'check' });
});

test('the RDW spelling without accents finds the accented make', () => {
  assert.deepEqual(Object.fromEntries(matchFitments({ make: 'CITROEN', year: 2008 }, ['C4'], rows)), { C4: 'fits' });
});

test('short first words are not used as an alias', () => {
  assert.deepEqual(modelAliases(['A 180']), ['A 180']);
  assert.deepEqual(modelAliases(['ASTRA']), ['ASTRA']);
});
