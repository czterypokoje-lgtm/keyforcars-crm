// The werkplaats price list (0148): what the table refuses, who may read it, and that rows read from it
// answer through the same rule the agent uses. Prices here are made up.
// Runs on the PGlite harness (migrations through 0135 + 0148).
//   node --test tests/pglite/workshop-price.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb } from './harness.mjs';
import { pickPrice, priceSentence } from '../../src/lib/workshopPriceRule.ts';

const setup = () => freshDb({ plus: ['0148_kfc_workshop_price.sql'] });
const COLUMNS = 'id, service_code, key_type, make, model, from_year, to_year, price_cents, price_kind, vat_included, status, note, evidence';
const add = (db, row) => {
  const r = { service_code: 'sleutel-bijmaken', key_type: null, make: null, model: null, from_year: null, to_year: null, price_cents: 13500, price_kind: 'vast', vat_included: null, status: 'voorstel', ...row };
  return db.sql(
    `insert into public.kfc_workshop_price (service_code, key_type, make, model, from_year, to_year, price_cents, price_kind, vat_included, status)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) returning id`,
    [r.service_code, r.key_type, r.make, r.model, r.from_year, r.to_year, r.price_cents, r.price_kind, r.vat_included, r.status]);
};

test('a confirmed price must say whether VAT is in it; a proposal may leave it open', async () => {
  const db = await setup();
  try {
    await add(db, { key_type: 'keyless' });
    await assert.rejects(add(db, { key_type: 'met_afstandsbediening', status: 'bevestigd' }), /check/);
    await add(db, { key_type: 'met_afstandsbediening', status: 'bevestigd', vat_included: true });
    await assert.rejects(db.sql(`update public.kfc_workshop_price set status = 'bevestigd' where key_type = 'keyless'`), /check/);
  } finally { await db.close(); }
});

test('one row per combination among the rows that count; retiring a row frees it', async () => {
  const db = await setup();
  try {
    const [first] = await add(db, { key_type: 'keyless', make: 'BMW' });
    await assert.rejects(add(db, { key_type: 'keyless', make: 'bmw', price_cents: 20000 }), /duplicate|unique/, 'the make is compared without case');
    await add(db, {});
    await assert.rejects(add(db, { price_cents: 9900 }), /duplicate|unique/, 'two rows that leave everything open are the same row');
    await db.sql(`update public.kfc_workshop_price set status = 'vervallen' where id = $1`, [first.id]);
    await add(db, { key_type: 'keyless', make: 'BMW', price_cents: 20000 });
  } finally { await db.close(); }
});

test('what the table refuses: an unknown service or key, a model without a make, years the wrong way round', async () => {
  const db = await setup();
  try {
    await assert.rejects(add(db, { service_code: 'bestaat-niet' }), /foreign key/);
    await assert.rejects(add(db, { key_type: 'kaart' }), /check/);
    await assert.rejects(add(db, { model: 'Golf' }), /check/);
    await assert.rejects(add(db, { from_year: 2020, to_year: 2010 }), /check/);
    await assert.rejects(add(db, { price_cents: 0 }), /check/);
    await assert.rejects(db.sql(`insert into public.kfc_workshop_price_miss (reason) values ('zomaar')`), /check/);
    await db.sql(`insert into public.kfc_workshop_price_miss (service_code, key_type, make, reason) values ('sleutel-bijmaken', 'keyless', 'Saab', 'no_price')`);
  } finally { await db.close(); }
});

test('only the service role reads prices and missed questions', async () => {
  const db = await setup();
  try {
    for (const role of ['anon', 'authenticated']) {
      await db.pg.exec(`set role ${role}`);
      for (const table of ['kfc_workshop_price', 'kfc_workshop_price_miss']) {
        await assert.rejects(db.pg.query(`select count(*) from public.${table}`), /permission denied/, `${role} ${table}`);
      }
      await db.pg.exec('set role service_role');
    }
    assert.equal((await db.sql('select count(*)::int as n from public.kfc_workshop_price'))[0].n, 0);
  } finally { await db.close(); }
});

test('rows read from the table answer through the rule: confirmed rows only, the specific one first', async () => {
  const db = await setup();
  try {
    await add(db, { key_type: 'met_afstandsbediening', status: 'bevestigd', vat_included: true });
    await add(db, { key_type: 'met_afstandsbediening', make: 'BMW', price_cents: 16500, price_kind: 'vanaf', status: 'bevestigd', vat_included: true });
    await add(db, { key_type: 'keyless', price_cents: 22500 }); // a proposal: not for the agent
    const confirmed = await db.sql(`select ${COLUMNS} from public.kfc_workshop_price where status = 'bevestigd'`);
    const ask = (over) => pickPrice(confirmed, { serviceCode: 'sleutel-bijmaken', keyType: 'met_afstandsbediening', make: null, model: null, year: null, ...over });

    assert.equal(priceSentence(ask({ make: 'Opel' }).row), '€ 135 inclusief btw');
    assert.equal(priceSentence(ask({ make: 'bmw' }).row), 'vanaf € 165 inclusief btw');
    assert.equal(ask({ keyType: 'keyless', make: 'Opel' }).result, 'no_price', 'the keyless proposal is not quoted');
  } finally { await db.close(); }
});
