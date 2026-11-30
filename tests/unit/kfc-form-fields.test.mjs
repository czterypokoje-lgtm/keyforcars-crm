// A Contact Form 7 submission read as a person and a message (src/lib/kfcFormFields.ts).
// Pure: no database, no Next. The field names are those of the shops' own forms; the values are fictional.
//   node --test tests/unit/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formLeadUsable, mapFormFields, readFormMap } from '../../src/lib/kfcFormFields.ts';

const MESSAGE = 'Ik zoek een klapsleutel voor een Test Auto uit 2015. Heeft u die op voorraad?';
// keyforcars.nl, form 283: name, e-mail, company, subject, message (+ two hidden fields)
const KEYFORCARS = { 'text-572': 'Test Persoon', 'email-352': 'Test.Persoon@Example.TEST', 'text-bedrijf': 'Test Garage BV', 'text-573': 'Vraag over klapsleutel', 'textarea-213': MESSAGE, datum: '', tijd: '' };
// klapsleutels.nl, form 546: name, e-mail, subject, message
const KLAPSLEUTELS = { 'text-706': 'Test Koper', 'email-245': 'koper@example.test', 'text-703': 'Levertijd', 'textarea-607': MESSAGE, datum: '30-11-2026', tijd: '10:15' };

test('the two shop forms are read without any map', () => {
  assert.deepEqual(mapFormFields(KEYFORCARS), {
    name: 'Test Persoon', email: 'test.persoon@example.test', phone: null, company: 'Test Garage BV',
    subject: 'Vraag over klapsleutel', message: MESSAGE, kenteken: null, extra: {},
  });
  assert.deepEqual(mapFormFields(KLAPSLEUTELS), {
    name: 'Test Koper', email: 'koper@example.test', phone: null, company: null,
    subject: 'Levertijd', message: MESSAGE, kenteken: null, extra: { datum: '30-11-2026', tijd: '10:15' },
  });
});

test('a map on the webhook URL wins over every guess', () => {
  // the form was rebuilt: subject now comes first
  const fields = { 'text-1': 'Offerte', 'text-2': 'Test Persoon', 'email-1': 'p@example.test', 'textarea-1': 'Kort bericht' };
  assert.equal(mapFormFields(fields).name, 'Offerte');
  const map = readFormMap(new URLSearchParams('name=text-2&subject=text-1'));
  const lead = mapFormFields(fields, map);
  assert.deepEqual([lead.name, lead.subject, lead.email, lead.message], ['Test Persoon', 'Offerte', 'p@example.test', 'Kort bericht']);
});

test('the map only takes known roles and plausible field names', () => {
  const map = readFormMap(new URLSearchParams('name=text-572&email=email-352&rol=x&phone=a%20b&subject=<script>&message=' + 'x'.repeat(61)));
  assert.deepEqual(map, { name: 'text-572', email: 'email-352' });
  // a mapped field that the form did not send falls back to the guesses
  assert.equal(mapFormFields(KEYFORCARS, { name: 'bestaat-niet' }).name, 'Test Persoon');
});

test('default Contact Form 7 names, a phone number and a licence plate', () => {
  const lead = mapFormFields({ 'your-name': 'Test Beller', 'your-email': 'beller@example.test', 'tel-88': '06 1234 5678', kenteken: 'gz-803-j', 'your-subject': 'Reservesleutel', 'your-message': 'Graag terugbellen.' });
  assert.deepEqual(lead, {
    name: 'Test Beller', email: 'beller@example.test', phone: '06 1234 5678', company: null,
    subject: 'Reservesleutel', message: 'Graag terugbellen.', kenteken: 'GZ803J', extra: {},
  });
  // no tel-* field: a value that is a phone number is still found
  assert.equal(mapFormFields({ 'text-1': 'Test Beller', 'text-2': '+31 6 12345678' }).phone, '+31 6 12345678');
});

test('plugin internals, captcha tokens and empty fields never get in', () => {
  const lead = mapFormFields({
    _wpcf7: '283', _wpcf7_unit_tag: 'wpcf7-f283-o1', _wpnonce: 'abc', 'g-recaptcha-response': 'token', 'cf-turnstile-response': 'token',
    'text-572': '  ', 'email-352': 'p@example.test', 'checkbox-1': ['Bellen', 'Mailen'], 'bad key!': 'x', 'acceptance-1': 1,
  });
  assert.equal(lead.email, 'p@example.test');
  assert.equal(lead.name, null);
  assert.deepEqual(lead.extra, { 'checkbox-1': 'Bellen, Mailen', 'acceptance-1': '1' });
});

test('an address that is not an e-mail address is kept visible, not stored as the e-mail', () => {
  const lead = mapFormFields({ 'email-352': 'geen adres', 'textarea-213': 'Bericht' });
  assert.equal(lead.email, null);
  assert.equal(lead.extra['e-mail (ongeldig)'], 'geen adres');
});

test('long values are cut; nothing usable is reported as such', () => {
  const lead = mapFormFields({ 'text-1': 'N'.repeat(300), 'email-1': 'p@example.test', 'textarea-1': 'B'.repeat(9000) });
  assert.equal(lead.message.length, 4000);
  assert.equal(formLeadUsable(lead), true);
  for (const nothing of [null, undefined, 'tekst', [], {}, { _wpcf7: '1' }, { 'text-1': 'Alleen een naam' }]) {
    assert.equal(formLeadUsable(mapFormFields(nothing)), false, JSON.stringify(nothing));
  }
});
