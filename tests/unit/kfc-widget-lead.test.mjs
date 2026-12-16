// The kenteken funnel on the shops (src/lib/kfcWidget): which price may be
// shown, what a valid request is, and what the endpoint answers.
// Pure: no network, no database. Every person and number here is fictional.
//   node --test tests/unit/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SERVICES, checkLead, cleanPostcode, leadDetails, leadRow, priceFor, validPhone } from '../../src/lib/kfcWidget/lead.ts';
import { createWidgetHandler } from '../../src/lib/kfcWidget/handler.ts';
import { insertLead } from '../../src/lib/kfcWidget/insert.ts';

const row = (over) => ({
  id: 'r', service_code: 'sleutel-bijmaken', key_type: null, make: null, model: null, from_year: null, to_year: null,
  price_cents: 13500, price_kind: 'vast', vat_included: true, status: 'bevestigd', note: null, evidence: null, ...over,
});
const GOLF = { make: 'VOLKSWAGEN', model: 'GOLF', year: 2016 };
const BODY = {
  id: '3f2c1a90-1111-4222-8333-444455556666', plate: '12-abc-3', make: 'VOLKSWAGEN', model: 'GOLF', year: 2016,
  service: 'extra-sleutel', keyType: 'met_afstandsbediening', shownCents: 13500, name: 'Test Persoon', phone: '06 12 34 56 78',
  email: '', street: 'Teststraat 1', postcode: '1234ab', city: 'Teststad', message: '', hp: '', page: '/product/test/?a=1',
};

test('only a confirmed price that fits is shown, always including btw', () => {
  const ask = (rows, service = 'extra-sleutel', key = 'met_afstandsbediening', car = GOLF) => priceFor(rows, service, key, car);
  assert.deepEqual(ask([row({ key_type: 'met_afstandsbediening' })]), { cents: 13500, kind: 'vast' });
  assert.deepEqual(ask([row({ vat_included: false, price_cents: 10000, price_kind: 'vanaf' })]), { cents: 12100, kind: 'vanaf' });
  assert.equal(ask([]), null);
  assert.equal(ask([row({ status: 'voorstel' })]), null, 'a proposal is never shown');
  assert.equal(ask([row({ vat_included: null })]), null);
  assert.equal(ask([row({ key_type: 'keyless' })], 'extra-sleutel', null), null, 'unknown kind of key: no guess');
  assert.equal(ask([row({ make: 'BMW' })]), null, 'another make');
  assert.equal(ask([row({})], 'anders'), null);
  assert.equal(ask([row({})], 'contactslot'), null, 'another service');
});

test('the general price is never shown where a price per make or model could apply', () => {
  const rows = [
    row({}), row({ make: 'BMW', price_cents: 16500 }), row({ make: 'BMW', model: '3 Serie', from_year: 2019, price_cents: 25000 }),
    row({ make: 'Mercedes-Benz', model: 'C-Klasse', price_cents: 29900 }), row({ make: 'Tesla', price_cents: 40000 }),
  ];
  const ask = (make, model, year = 2020, over = {}) => priceFor(rows, 'extra-sleutel', 'met_afstandsbediening', { make, model, year, ...over })?.cents ?? null;
  assert.equal(ask('BMW', '320I'), 25000, 'the RDW name of a 3 Serie');
  assert.equal(ask('BMW', '3ER REIHE'), 25000);
  assert.equal(ask('BMW', '320I', 2012), 16500, 'a known model outside the years of its row');
  assert.equal(ask('BMW', 'X5 XDRIVE40D'), 16500, 'a model we know, without its own row');
  assert.equal(ask('BMW', 'ONBEKEND'), null);
  assert.equal(ask('BMW', null), null);
  assert.equal(ask('BMW 3-serie', null), 25000, 'typed in the make field');
  assert.equal(ask('MERCEDES-BENZ', 'C 180'), 29900);
  assert.equal(ask('TESLA MOTORS', 'MODEL 3'), 40000);
  assert.equal(ask('Bmv', '320i'), null, 'a make we do not know');
  assert.equal(ask('VOLKSWAGEN', 'GOLF'), 13500, 'no price of its own: the general one');
  assert.equal(ask('BMW', '320I', 2020, { other: true }), null, 'a motorcycle or a truck');
});

test('phone numbers: Dutch ones complete, foreign ones with their country code', () => {
  for (const ok of ['0612345678', '06-12 34 56 78', '+31612345678', '+31 (0)6 12345678', '0031612345678', '072-5723101']) {
    assert.match(validPhone(ok) ?? '', /^\+31\d{9}$/, ok);
  }
  assert.equal(validPhone('+32 470 12 34 56'), '+32470123456');
  for (const bad of ['', '12345', '061234567', '06123456789', 'bel mij', '0612345678 of Jan', '0000000000', null, 612345678]) {
    assert.equal(validPhone(bad), null, String(bad));
  }
});

test('postcodes: Dutch, and bare digits from Belgium and Germany', () => {
  assert.equal(cleanPostcode('1704re'), '1704 RE');
  assert.equal(cleanPostcode(' 1704 RE '), '1704 RE');
  assert.equal(cleanPostcode('2000'), '2000');
  for (const bad of ['', 'ABCD12', '0123 AB', '170', '1704 R']) assert.equal(cleanPostcode(bad), null, bad);
});

test('a request names every field that is wrong', () => {
  assert.equal(checkLead(BODY).ok, true);
  assert.deepEqual(checkLead({}).fields, ['id', 'car', 'service', 'name', 'phone', 'street', 'postcode', 'city']);
  assert.deepEqual(checkLead({ ...BODY, phone: '06 123', email: 'geen adres' }).fields, ['phone', 'email']);
  assert.deepEqual(checkLead({ ...BODY, postcode: '2000', phone: '0470 12 34 56' }).fields, ['phone'], 'Belgian, without its country code');
  assert.equal(checkLead({ ...BODY, postcode: '2000', phone: '+32 470 12 34 56' }).ok, true);
  assert.equal(checkLead({ ...BODY, postcode: '2000' }).ok, true, 'a Dutch mobile number abroad');
  assert.deepEqual(checkLead({ ...BODY, street: 'Teststraat' }).fields, ['street'], 'house number missing');
  assert.deepEqual(checkLead({ ...BODY, service: 'toString' }).fields, ['service']);
  assert.equal(checkLead({ ...BODY, plate: '', make: 'Fiat' }).ok, true, 'no plate, car typed in');
  assert.equal(checkLead({ ...BODY, make: '', model: '' }).ok, true, 'plate the RDW did not know');
});

test('the row has plate, car, service, price, contact details and source site', () => {
  const { lead } = checkLead(BODY);
  const price = { cents: 13500, kind: 'vanaf' };
  assert.deepEqual(leadRow(lead, 'klapsleutels.nl', price), {
    id: BODY.id, brand: 'VOLKSWAGEN', model: 'GOLF', year: '2016', kenteken: '12ABC3',
    service: 'Extra sleutel laten maken (Sleutel met knoppen)', name: 'Test Persoon', phone: '06 12 34 56 78', phone_e164: '+31612345678',
    email: null, postcode: '1234AB', location: 'Teststraat 1, Teststad', quoted_price: 135, source: 'widget:klapsleutels.nl',
  });
  const details = leadDetails(lead, 'klapsleutels.nl', price);
  assert.equal(details.Kenteken, '12-ABC-3');
  assert.equal(details.Prijs, 'vanaf € 135,00 incl. btw');
  assert.equal(details.Website, 'klapsleutels.nl/product/test/');
});

test('a price from the browser is never stored as ours', () => {
  const { lead } = checkLead({ ...BODY, shownCents: 100 });
  assert.equal(leadRow(lead, 'klapsleutels.nl', { cents: 13500, kind: 'vast' }).quoted_price, null);
  assert.match(leadDetails(lead, 'klapsleutels.nl', { cents: 13500, kind: 'vast' }).Prijs, /klant zag € 1,00.*nu € 135,00/);
  const none = checkLead({ ...BODY, shownCents: null }).lead;
  assert.equal(leadRow(none, 'klapsleutels.nl', { cents: 13500, kind: 'vast' }).quoted_price, null, 'a price that was not on screen');
});

/* -- the endpoint ------------------------------------------------------- */

function setup(over = {}) {
  const saved = [];
  const handle = createWidgetHandler({
    hostFor: (r) => (r.headers.get('origin') === 'https://www.klapsleutels.nl' ? 'klapsleutels.nl' : null),
    allow: async () => true,
    lookupPlate: async (plate) => (plate === '12ABC3' ? { ok: true, make: 'VOLKSWAGEN', model: 'GOLF', year: 2016 } : { ok: false, reason: 'not_found' }),
    prices: async () => [row({})],
    save: async (lead, host, price) => {
      if (saved.some((x) => x.lead.id === lead.id)) return 'already_saved';
      saved.push({ lead, host, price });
      return 'saved';
    },
    ...over,
  });
  const call = async (action, body, origin = 'https://www.klapsleutels.nl') => {
    const response = await handle(action, new Request(`https://crm.test/api/widget/${action}`, {
      method: 'POST', headers: origin ? { origin } : {}, body: typeof body === 'string' ? body : JSON.stringify(body),
    }));
    return { status: response.status, body: await response.json() };
  };
  return { call, saved };
}

test('only the shops may call it, and only with sensible bodies', async () => {
  const { call, saved } = setup();
  assert.equal((await call('lead', BODY, 'https://evil.example')).status, 403);
  assert.equal((await call('lead', BODY, null)).status, 403);
  assert.equal((await call('delete', BODY)).status, 404);
  for (const bad of ['{', '[]', 'null', '"x"']) assert.equal((await call('lead', bad)).status, 400, bad);
  assert.equal((await call('lead', { ...BODY, message: 'x'.repeat(9000) })).status, 413);
  assert.equal(saved.length, 0);
});

test('vehicle: found, unknown, invalid, RDW down', async () => {
  const { call } = setup();
  assert.deepEqual(await call('vehicle', { plate: '12-ABC-3' }), { status: 200, body: { plate: '12ABC3', make: 'VOLKSWAGEN', model: 'GOLF', year: 2016 } });
  assert.equal((await call('vehicle', { plate: 'ZZ99ZZ' })).status, 404);
  assert.equal((await call('vehicle', { plate: '1' })).status, 400);
  const down = setup({ lookupPlate: async () => ({ ok: false, reason: 'unavailable' }) });
  assert.equal((await down.call('vehicle', { plate: '12ABC3' })).status, 502);
});

test('a lead is stored once, with the price of the list', async () => {
  const { call, saved } = setup();
  const first = await call('lead', BODY);
  assert.deepEqual(first, { status: 200, body: { ok: true, reference: '3F2C1A90' } });
  assert.deepEqual(await call('lead', BODY), first, 'double click or retry');
  assert.equal(saved.length, 1);
  assert.deepEqual([saved[0].host, saved[0].price], ['klapsleutels.nl', { cents: 13500, kind: 'vast' }]);
});

test('a bot gets an answer and leaves nothing; an autofilled trap does not cost a customer', async () => {
  const { call, saved } = setup();
  assert.equal((await call('lead', { ...BODY, hp: 'http://spam.example' })).status, 200);
  assert.equal(saved.length, 0);
  assert.equal((await call('lead', { ...BODY, hp: 'Testbedrijf BV' })).status, 200);
  assert.equal(saved.length, 1);
});

test('trouble on our side: no price costs no lead, no database says so', async () => {
  const quiet = console.error;
  console.error = () => {};
  try {
    const noPrices = setup({ prices: async () => { throw new Error('down'); } });
    assert.deepEqual(await noPrices.call('quote', { service: 'extra-sleutel', ...GOLF }), { status: 200, body: { price: null } });
    assert.equal((await noPrices.call('lead', BODY)).status, 200);
    const noDatabase = setup({ save: async () => { throw new Error('down'); } });
    assert.deepEqual(await noDatabase.call('lead', BODY), { status: 503, body: { error: 'unavailable' } });
  } finally {
    console.error = quiet;
  }
  const busy = setup({ allow: async () => false });
  assert.equal((await busy.call('lead', BODY)).status, 429);
  assert.equal((await busy.call('lead', { ...BODY, phone: '1' })).status, 400, 'a typing mistake uses up no try');
});

/** `leads` with its two unique rules: the id, and one phone_e164 per day (leads_dedupe_idx, 0001). */
function leadsTable({ insertError } = {}) {
  const rows = [];
  const query = () => {
    const q = { hit: () => true };
    q.select = q.gte = q.limit = q.retry = () => q;
    q.or = (f) => { const n = /phone_e164\.eq\.(\+\d+)/.exec(f)[1]; q.hit = (r) => r.phone_e164 === n || r.phone === n; return q; };
    q.eq = (k, v) => { q.hit = (r) => r[k] === v; return q; };
    q.maybeSingle = async () => ({ data: rows.find(q.hit) ?? null, error: null });
    q.then = (ok, no) => Promise.resolve({ data: rows.filter(q.hit), error: null }).then(ok, no);
    q.insert = async (r) => {
      if (insertError) return { error: insertError };
      if (rows.some((x) => x.id === r.id || (r.phone_e164 && x.phone_e164 === r.phone_e164))) return { error: { code: '23505', message: 'duplicate key' } };
      rows.push(r);
      return { error: null };
    };
    return q;
  };
  return { rows, from: query };
}

test('a second request from the same phone on one day is kept, not mistaken for a double click', async () => {
  const db = leadsTable();
  const put = (id, over = {}) => insertLead(db, leadRow(checkLead({ ...BODY, id, ...over }).lead, 'klapsleutels.nl', null));
  const id = (n) => `3f2c1a90-1111-4222-8333-44445555666${n}`;
  assert.deepEqual(await put(id(1)), { result: 'saved', status: 'new' });
  assert.equal((await put(id(1))).result, 'already_saved');
  assert.deepEqual(await put(id(2), { plate: 'KX696P' }), { result: 'saved', status: 'duplicate' });
  assert.equal((await put(id(2), { plate: 'KX696P' })).result, 'already_saved');
  assert.deepEqual([db.rows.length, db.rows[1].kenteken, db.rows[1].phone, db.rows[1].phone_e164], [2, 'KX696P', '+31612345678', null]);
  const more = (n) => `3f2c1a90-1111-4222-8333-4444555577${n}`;
  for (let n = 10; n < 28; n++) assert.equal((await put(more(n))).result, 'saved', 'a garage with many cars');
  assert.equal((await put(more(28))).result, 'too_many');
  await assert.rejects(insertLead(leadsTable({ insertError: { code: '42501', message: 'denied' } }), leadRow(checkLead(BODY).lead, 'klapsleutels.nl', null)), /denied/);
});

test('the page and the CRM offer the same services', () => {
  const widget = readFileSync(new URL('../../public/embed/kfc-funnel.js', import.meta.url), 'utf8');
  for (const [id, { label, keyType }] of Object.entries(SERVICES)) {
    assert.ok(widget.includes(`['${id}', '${label}', ${keyType}]`), id);
  }
});
