// A CRM pathname -> the record the staff assistant is looking at (src/app/admin/staffChatContext.ts). Pure.
//   node --test tests/unit/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { staffChatContext } from '../../src/app/admin/staffChatContext.ts';

const UUID = '7c9e6679-7425-40de-944b-e07fc1f90ae7';

test('order and invoice pages, but only when the segment really is an id', () => {
  assert.deepEqual(staffChatContext(`/admin/bestellingen/${UUID}`), { path: `/admin/bestellingen/${UUID}`, recordType: 'order', recordId: UUID });
  assert.deepEqual(staffChatContext(`/admin/facturen/${UUID}`), { path: `/admin/facturen/${UUID}`, recordType: 'invoice', recordId: UUID });
  assert.deepEqual(staffChatContext('/admin/bestellingen'), { path: '/admin/bestellingen' });
  assert.deepEqual(staffChatContext('/admin/bestellingen/picken'), { path: '/admin/bestellingen/picken' });
  assert.deepEqual(staffChatContext('/admin/facturen/nieuw'), { path: '/admin/facturen/nieuw' });
});

test('both article routes carry the product code, percent-decoded', () => {
  assert.deepEqual(staffChatContext('/admin/voorraad/artikel/ALRC02'), { path: '/admin/voorraad/artikel/ALRC02', recordType: 'article', recordId: 'ALRC02' });
  assert.equal(staffChatContext('/admin/voorraad/p/1012AB').recordType, 'article');
  assert.equal(staffChatContext('/admin/voorraad/p/KD%2F900').recordId, 'KD/900');
  assert.equal(staffChatContext('/admin/voorraad/p/100%').recordId, '100%', 'a broken escape stays as typed');
  assert.deepEqual(staffChatContext('/admin/voorraad'), { path: '/admin/voorraad' });
});

test('a customer is any segment that is not one of the real subpages', () => {
  assert.deepEqual(staffChatContext('/admin/klanten/0612345678'), { path: '/admin/klanten/0612345678', recordType: 'customer', recordId: '0612345678' });
  assert.deepEqual(staffChatContext('/admin/klanten/relaties'), { path: '/admin/klanten/relaties' });
  assert.deepEqual(staffChatContext('/admin/klanten/webshop'), { path: '/admin/klanten/webshop' });
  assert.deepEqual(staffChatContext('/admin/klanten'), { path: '/admin/klanten' });
});

test('purchasing has no record id; a conversation takes its id from the query string', () => {
  assert.deepEqual(staffChatContext('/admin/inkoop'), { path: '/admin/inkoop', recordType: 'purchasing' });
  assert.deepEqual(staffChatContext('/admin/inkoop/overzicht'), { path: '/admin/inkoop/overzicht', recordType: 'purchasing' });
  assert.deepEqual(staffChatContext('/admin/gesprekken', '?thread=abc-12'), { path: '/admin/gesprekken', recordType: 'conversation', recordId: 'abc-12' });
  assert.deepEqual(staffChatContext('/admin/gesprekken', 'thread=abc-12'), { path: '/admin/gesprekken', recordType: 'conversation', recordId: 'abc-12' });
  assert.deepEqual(staffChatContext('/admin/gesprekken'), { path: '/admin/gesprekken' }, 'no thread chosen: just the page');
});

test('anything else is only the path, with the trailing slash dropped', () => {
  assert.deepEqual(staffChatContext('/admin'), { path: '/admin' });
  assert.deepEqual(staffChatContext('/admin/agenda/'), { path: '/admin/agenda' });
  assert.deepEqual(staffChatContext('/'), { path: '/' });
  assert.deepEqual(staffChatContext('/voorraad/artikel/ALRC02'), { path: '/voorraad/artikel/ALRC02' }, 'outside /admin nothing is derived');
});
