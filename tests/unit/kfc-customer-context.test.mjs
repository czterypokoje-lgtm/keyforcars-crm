// Recognising the customer behind a conversation (src/lib/kfcCustomerContext.ts).
// Pure: no database, no Next. Every address and number here is fictional.
//   node --test tests/unit/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  emailHash, emailMatchKey, orderNumbersIn, orderStatusReply, phoneMatchKey, statusLabel,
} from '../../src/lib/kfcCustomerContext.ts';

test('the e-mail hash is the one the order import wrote', () => {
  // kfcWoo.upsertOrder: sha256 of the trimmed, lower-cased billing address.
  const expected = createHash('sha256').update('koper@example.test').digest('hex');
  assert.equal(emailHash('  Koper@Example.TEST '), expected);
  assert.equal(emailMatchKey(' Koper@Example.TEST'), 'e:koper@example.test');
  // Not an address: never hashed into a lookup that would match the wrong buyer.
  for (const value of [null, '', 'geen adres', 'koper@example']) {
    assert.equal(emailHash(value), null);
    assert.equal(emailMatchKey(value), null);
  }
});

test('the phone key follows kfc_shop_customer_key() of migration 0151', () => {
  assert.equal(phoneMatchKey('06 11 75 12 31'), 'p:31611751231');
  assert.equal(phoneMatchKey('+31611751231'), 'p:31611751231');
  assert.equal(phoneMatchKey('0031 6 11751231'), 'p:31611751231');
  // "+31 (0)6 …", with the trunk zero typed as well.
  assert.equal(phoneMatchKey('+31 (0)6 11751231'), 'p:31611751231');
  // A national number takes the calling code of the billing country, not always +31.
  assert.equal(phoneMatchKey('0171 1234567', 'DE'), 'p:491711234567');
  assert.equal(phoneMatchKey('089 1234567', 'BE'), 'p:32891234567');
  // Too short to be anyone, and nothing at all.
  assert.equal(phoneMatchKey('1234'), null);
  assert.equal(phoneMatchKey(null), null);
});

test('order numbers are read from what the customer typed, years are not', () => {
  assert.deepEqual(orderNumbersIn('Mijn bestelnummer is 12345, wanneer komt het?'), ['12345']);
  assert.deepEqual(orderNumbersIn('order #98021'), ['98021']);
  // A flagged number comes before a loose one, so the likely order is looked up first.
  assert.deepEqual(orderNumbersIn('Ik woon op 4815 en mijn bestelling 77012 is weg'), ['77012', '4815']);
  // A build year is not an order number; a phone number is too long to be one.
  assert.deepEqual(orderNumbersIn('Golf uit 2015, bel me op 0611751231'), []);
  assert.deepEqual(orderNumbersIn(''), []);
  assert.deepEqual(orderNumbersIn(null), []);
  // Deduplicated and capped.
  assert.deepEqual(orderNumbersIn('1111 1111 2222 3333 4444 5555 6666 7777'), ['1111', '2222', '3333', '4444', '5555', '6666']);
});

const SHIPPED = {
  number: '12345', shop: 'keyforcars.nl', status: 'processing', fulfilment: 'shipped',
  createdAt: '2026-11-20T09:00:00Z', carrier: 'postnl', tracking: '3STEST1234567',
  trackUrl: 'https://jouw.postnl.nl/track-and-trace/3STEST1234567-NL-1234AB',
};

test('the status reply names the order, the status and the parcel', () => {
  const text = orderStatusReply(SHIPPED, { name: 'Test Koper', brand: 'KeyForCars' });
  assert.match(text, /^Goedendag Test,/);
  assert.match(text, /bestelling 12345 van 20 november 2026 \(keyforcars\.nl\)/);
  assert.match(text, /in behandeling · verzonden/);
  assert.match(text, /met postnl onder trackingcode 3STEST1234567/);
  assert.ok(text.includes(SHIPPED.trackUrl));
  assert.match(text, /KeyForCars$/);
  // No price, no promised date: the template may never invent either.
  assert.ok(!/€/.test(text));
});

test('a reply without a parcel promises a trackingcode instead of inventing one', () => {
  const open = { ...SHIPPED, fulfilment: 'open', carrier: null, tracking: null, trackUrl: null };
  const text = orderStatusReply(open, { name: null, brand: 'KeyForCars' });
  assert.match(text, /^Goedendag,/);
  assert.match(text, /Zodra het pakket verzonden is/);
  assert.ok(!/trackingcode \w/.test(text));
  assert.equal(statusLabel(open), 'in behandeling · nog niet verzonden');
  const cancelled = orderStatusReply({ ...open, status: 'cancelled', fulfilment: 'cancelled' }, { brand: 'KeyForCars' });
  assert.match(cancelled, /geannuleerd/);
});
